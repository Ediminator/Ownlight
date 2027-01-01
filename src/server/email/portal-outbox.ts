import 'server-only';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Transporter } from 'nodemailer';
import type { DbClient } from '@/server/db/client';
import { logger } from '@/server/log';
import { getStudioSettings } from '@/server/settings/repo';
import { sendEmail, validateRecipientAddress } from '@/server/auth/email';
import {
  calculateNextAttemptDate,
  isTerminalRetry,
  type BackoffOptions,
} from '@/server/jobs/backoff';
import {
  deleteEmailOutboxItem,
  updateEmailOutboxRetry,
  sanitizeOutboxError,
} from '@/server/email/outbox';
import { type EmailOutboxItem } from '@/server/db/schema/email-outbox';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalMessages,
  type PortalLink,
} from '@/server/db/schema/portal';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { user } from '@/server/db/schema/auth';
import {
  PORTAL_MAGIC_LINK_PURPOSE,
  PORTAL_TOKEN_PURPOSE,
  decryptPortalToken,
  type PortalTokenPurpose,
} from '@/server/portal/token';
import {
  getPortalEmailHeaders,
  renderPortalInviteEmail,
  renderPortalMagicLinkEmail,
  renderPortalMessageClientEmail,
  renderPortalMessageOwnerEmail,
  resolvePortalBaseUrl,
} from '@/server/portal/email-templates';

export type PortalOutboxKind =
  'portal_invite' | 'portal_magic_link' | 'portal_message_client' | 'portal_message_owner';

export interface ProcessPortalOutboxOptions {
  transporter?: Transporter;
  backoffOptions?: BackoffOptions;
  now?: Date;
}

export interface ProcessPortalOutboxResult {
  outcome: 'sent' | 'suppressed' | 'failed';
  suppressionReason?: string;
  isTerminal?: boolean;
}

interface ParsedPortalOutboxPayload {
  projectId?: string;
  clientId?: string;
  contactId?: string;
  magicLinkTokenId?: string;
  messageId?: string;
  locale?: 'en' | 'de';
}

function readStringProp(obj: Record<string, unknown>, key: string): string | undefined {
  if (!Object.hasOwn(obj, key)) {
    return undefined;
  }
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  const val: unknown = desc?.value;
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function parsePortalOutboxPayload(
  payload: Record<string, unknown> | null,
): ParsedPortalOutboxPayload {
  if (!payload || typeof payload !== 'object') {
    return {};
  }
  const rawLocale = readStringProp(payload, 'locale');
  return {
    projectId: readStringProp(payload, 'projectId'),
    clientId: readStringProp(payload, 'clientId'),
    contactId: readStringProp(payload, 'contactId'),
    magicLinkTokenId: readStringProp(payload, 'magicLinkTokenId'),
    messageId: readStringProp(payload, 'messageId'),
    locale: rawLocale === 'de' ? 'de' : rawLocale === 'en' ? 'en' : undefined,
  };
}

function isLinkActiveAndUnexpired(link: PortalLink, now: Date): boolean {
  if (!link.isEnabled || link.revokedAt !== null) {
    return false;
  }
  if (link.expiresAt !== null && link.expiresAt.getTime() <= now.getTime()) {
    return false;
  }
  return true;
}

function isValidSendableEmail(email: string | null | undefined): email is string {
  if (!email) {
    return false;
  }
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.endsWith('@redacted.local')) {
    return false;
  }
  try {
    validateRecipientAddress(email);
    return true;
  } catch {
    return false;
  }
}

async function suppressPortalOutboxItem(
  db: DbClient,
  item: EmailOutboxItem,
  suppressionReason: string,
  portalLinkId: string | null,
): Promise<ProcessPortalOutboxResult> {
  await deleteEmailOutboxItem(item.id, db);
  logger.info(
    {
      outboxId: item.id,
      portalLinkId,
      kind: item.kind,
      status: 'suppressed',
      suppressionReason,
    },
    'Portal email suppressed during JIT check',
  );
  return {
    outcome: 'suppressed',
    suppressionReason,
  };
}

async function resolveClientRecipient(
  db: DbClient,
  presetRecipient: string | null,
  clientId: string,
  preferredContactId?: string,
): Promise<{ contactId: string | null; email: string | null }> {
  if (presetRecipient) {
    return { contactId: preferredContactId ?? null, email: presetRecipient };
  }

  if (preferredContactId) {
    const [row] = await db
      .select({ id: clientContacts.id, email: clientContacts.email })
      .from(clientContacts)
      .where(and(eq(clientContacts.id, preferredContactId), eq(clientContacts.clientId, clientId)))
      .limit(1);
    return {
      contactId: row?.id ?? null,
      email: row?.email ?? null,
    };
  }

  const [primary] = await db
    .select({ id: clientContacts.id, email: clientContacts.email })
    .from(clientContacts)
    .where(eq(clientContacts.clientId, clientId))
    .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
    .limit(1);

  return {
    contactId: primary?.id ?? null,
    email: primary?.email ?? null,
  };
}

async function tryDecryptToken(
  ciphertext: string,
  purpose: PortalTokenPurpose,
): Promise<string | null> {
  try {
    return await decryptPortalToken(ciphertext, purpose);
  } catch {
    return null;
  }
}

async function portalMessageExists(
  db: DbClient,
  projectId: string,
  messageId?: string,
): Promise<boolean> {
  if (!messageId) {
    return true;
  }
  const [row] = await db
    .select({ id: portalMessages.id })
    .from(portalMessages)
    .where(and(eq(portalMessages.id, messageId), eq(portalMessages.projectId, projectId)))
    .limit(1);
  return Boolean(row);
}

/**
 * Delegated processor for `'portal_*'` rows in `email_outbox` (TASK-0110 / AC-1).
 * Resolves recipient email, locale, studio name, and project title at send time from PostgreSQL,
 * enforces JIT active/unrevoked/unexpired portal link checks, omits raw message body text,
 * clears `portal_magic_link_tokens.token_encrypted = null` immediately upon successful magic-link send,
 * and sends tracking-free EN/DE emails with RFC 3834 headers.
 */
export async function processPortalEmailOutboxItem(
  db: DbClient,
  item: EmailOutboxItem,
  options: ProcessPortalOutboxOptions = {},
): Promise<ProcessPortalOutboxResult> {
  const now = options.now ?? new Date();
  const payload = parsePortalOutboxPayload(item.payload);
  const kind = item.kind as PortalOutboxKind;

  // 1. Resolve parent portal_links row
  let link: PortalLink | null = null;
  if (item.portalLinkId) {
    const [found] = await db
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.id, item.portalLinkId))
      .limit(1);
    link = found ?? null;
  } else if (kind === 'portal_message_client' && payload.projectId) {
    const [found] = await db
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.projectId, payload.projectId))
      .limit(1);
    link = found ?? null;
  }

  if (kind !== 'portal_message_owner') {
    if (!link || !isLinkActiveAndUnexpired(link, now) || !link.tokenEncrypted) {
      return suppressPortalOutboxItem(db, item, 'portal_link_inactive', item.portalLinkId ?? null);
    }
  } else if (item.portalLinkId && (!link || !isLinkActiveAndUnexpired(link, now))) {
    return suppressPortalOutboxItem(db, item, 'portal_link_inactive', item.portalLinkId);
  }

  // 2. Resolve project & client state
  const targetProjectId = link?.projectId ?? payload.projectId;
  if (!targetProjectId) {
    return suppressPortalOutboxItem(db, item, 'project_missing', link?.id ?? null);
  }

  const [projectRow] = await db
    .select({
      id: projects.id,
      clientId: projects.clientId,
      title: projects.title,
      stageCategory: pipelineStages.category,
      clientDisplayName: clients.displayName,
      clientPreferredLocale: clients.preferredLocale,
    })
    .from(projects)
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .where(eq(projects.id, targetProjectId))
    .limit(1);

  if (!projectRow || projectRow.stageCategory === 'archived') {
    return suppressPortalOutboxItem(db, item, 'project_unavailable', link?.id ?? null);
  }

  // 3. Studio settings & baseUrl
  let studioName = 'Photo Studio';
  let studioDefaultLocale: 'en' | 'de' = 'en';
  try {
    const settings = await getStudioSettings(db);
    studioName = settings.studio_name || 'Photo Studio';
    studioDefaultLocale = settings.default_locale === 'de' ? 'de' : 'en';
  } catch {
    studioName = 'Photo Studio';
  }
  const baseUrl = resolvePortalBaseUrl(process.env.NEXT_PUBLIC_APP_URL);
  const clientLocale = payload.locale ?? (projectRow.clientPreferredLocale === 'de' ? 'de' : 'en');

  // 4. Kind-specific verification, decryption & rendering
  let recipientEmail: string | null = item.recipient ?? null;
  let activeContactId: string | null = null;
  let magicLinkRowId: string | null = null;
  let rendered;

  if (kind === 'portal_message_owner') {
    if (!(await portalMessageExists(db, projectRow.id, payload.messageId))) {
      return suppressPortalOutboxItem(db, item, 'message_missing', link?.id ?? null);
    }

    if (!recipientEmail) {
      const [ownerRow] = await db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.role, 'owner'))
        .orderBy(asc(user.createdAt))
        .limit(1);
      recipientEmail = ownerRow?.email ?? process.env.SMTP_FROM ?? 'owner@example.org';
    }

    if (!isValidSendableEmail(recipientEmail)) {
      return suppressPortalOutboxItem(db, item, 'no_recipient_email', link?.id ?? null);
    }

    rendered = renderPortalMessageOwnerEmail({
      projectId: projectRow.id,
      projectTitle: projectRow.title,
      clientName: projectRow.clientDisplayName,
      studioName,
      locale: studioDefaultLocale,
      baseUrl,
    });
  } else if (kind === 'portal_magic_link') {
    if (!link?.magicLinkEnabled || !payload.magicLinkTokenId) {
      return suppressPortalOutboxItem(db, item, 'magic_link_unavailable', link?.id ?? null);
    }

    const [magicRow] = await db
      .select({
        id: portalMagicLinkTokens.id,
        contactId: portalMagicLinkTokens.contactId,
        tokenEncrypted: portalMagicLinkTokens.tokenEncrypted,
        expiresAt: portalMagicLinkTokens.expiresAt,
        consumedAt: portalMagicLinkTokens.consumedAt,
      })
      .from(portalMagicLinkTokens)
      .where(
        and(
          eq(portalMagicLinkTokens.id, payload.magicLinkTokenId),
          eq(portalMagicLinkTokens.portalLinkId, link.id),
        ),
      )
      .limit(1);

    if (
      !magicRow?.tokenEncrypted ||
      magicRow.consumedAt !== null ||
      magicRow.expiresAt.getTime() <= now.getTime()
    ) {
      return suppressPortalOutboxItem(db, item, 'magic_link_expired_or_consumed', link.id);
    }

    const rawMagicToken = await tryDecryptToken(magicRow.tokenEncrypted, PORTAL_MAGIC_LINK_PURPOSE);
    if (!rawMagicToken) {
      return suppressPortalOutboxItem(db, item, 'magic_link_decrypt_failed', link.id);
    }

    magicLinkRowId = magicRow.id;
    const contact = await resolveClientRecipient(
      db,
      recipientEmail,
      projectRow.clientId,
      magicRow.contactId,
    );
    recipientEmail = contact.email;
    activeContactId = contact.contactId;

    if (!isValidSendableEmail(recipientEmail)) {
      return suppressPortalOutboxItem(db, item, 'no_recipient_email', link.id);
    }

    rendered = renderPortalMagicLinkEmail({
      magicToken: rawMagicToken,
      projectTitle: projectRow.title,
      clientName: projectRow.clientDisplayName,
      studioName,
      locale: clientLocale,
      baseUrl,
    });
  } else {
    if (!link?.tokenEncrypted) {
      return suppressPortalOutboxItem(db, item, 'portal_token_unavailable', link?.id ?? null);
    }
    if (
      kind === 'portal_message_client' &&
      !(await portalMessageExists(db, projectRow.id, payload.messageId))
    ) {
      return suppressPortalOutboxItem(db, item, 'message_missing', link.id);
    }

    const rawPortalToken = await tryDecryptToken(link.tokenEncrypted, PORTAL_TOKEN_PURPOSE);
    if (!rawPortalToken) {
      return suppressPortalOutboxItem(db, item, 'portal_token_decrypt_failed', link.id);
    }

    const contact = await resolveClientRecipient(
      db,
      recipientEmail,
      projectRow.clientId,
      payload.contactId,
    );
    recipientEmail = contact.email;
    activeContactId = contact.contactId;

    if (!isValidSendableEmail(recipientEmail)) {
      return suppressPortalOutboxItem(db, item, 'no_recipient_email', link.id);
    }

    rendered =
      kind === 'portal_invite'
        ? renderPortalInviteEmail({
            portalToken: rawPortalToken,
            projectTitle: projectRow.title,
            clientName: projectRow.clientDisplayName,
            studioName,
            locale: clientLocale,
            baseUrl,
          })
        : renderPortalMessageClientEmail({
            portalToken: rawPortalToken,
            projectId: projectRow.id,
            projectTitle: projectRow.title,
            clientName: projectRow.clientDisplayName,
            studioName,
            locale: clientLocale,
            baseUrl,
          });
  }

  // 5. Send via SMTP with RFC 3834 headers
  try {
    await sendEmail({
      to: { address: recipientEmail },
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      headers: getPortalEmailHeaders(),
      transporter: options.transporter,
      dbClient: db,
    });

    if (kind === 'portal_magic_link' && magicLinkRowId) {
      await db.transaction(async (tx) => {
        await tx
          .update(portalMagicLinkTokens)
          .set({ tokenEncrypted: null })
          .where(eq(portalMagicLinkTokens.id, magicLinkRowId));
        await deleteEmailOutboxItem(item.id, tx);
      });
    } else {
      await deleteEmailOutboxItem(item.id, db);
    }

    logger.info(
      {
        outboxId: item.id,
        portalLinkId: link?.id ?? null,
        contactId: activeContactId,
        kind,
        status: 'sent',
      },
      'Portal email delivered',
    );

    return { outcome: 'sent' };
  } catch (err) {
    const newAttempts = item.attempts + 1;
    const isTerminal = isTerminalRetry(newAttempts);
    const nextAttemptAt = calculateNextAttemptDate(newAttempts, {
      ...options.backoffOptions,
      now,
    });

    const rawMsg = err instanceof Error ? err.message : String(err);
    const errorClass = (err instanceof Error ? err.constructor.name : 'SmtpError').slice(0, 64);
    const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

    logger.warn(
      {
        outboxId: item.id,
        portalLinkId: link?.id ?? null,
        kind,
        attempts: newAttempts,
        isTerminal,
        errorClass,
      },
      'Portal email SMTP delivery failed',
    );

    await db.transaction(async (tx) => {
      await updateEmailOutboxRetry(
        item.id,
        newAttempts,
        nextAttemptAt,
        sanitizedError,
        isTerminal,
        tx,
      );

      if (isTerminal && kind === 'portal_magic_link' && magicLinkRowId) {
        await tx
          .update(portalMagicLinkTokens)
          .set({ tokenEncrypted: null })
          .where(eq(portalMagicLinkTokens.id, magicLinkRowId));
      }
    });

    return {
      outcome: 'failed',
      isTerminal,
    };
  }
}
