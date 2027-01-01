import 'server-only';
import { eq, and, asc, desc, isNull, or, sql } from 'drizzle-orm';
import type { Transporter } from 'nodemailer';
import type { DbClient } from '@/server/db/client';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import { recordTimelineEvent } from '@/server/timeline/service';
import { getStudioSettings } from '@/server/settings/repo';
import { sendEmail, validateHeaderValue, validateRecipientAddress } from '@/server/auth/email';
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
  automationRuns,
  emailMessages,
  emailTemplates,
  workflowAutomations,
  type EmailMessageRecipientRole,
  type EmailTemplateCategory,
} from '@/server/db/schema/automations';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { projects, pipelineStages, shoots } from '@/server/db/schema/projects';
import { portalLinks } from '@/server/db/schema/portal';
import { user } from '@/server/db/schema/auth';
import {
  buildMarketingOptOutFooter,
  buildProjectMergeData,
  isRedactedEmail,
  resolveLatestMarketingConsent,
} from '@/server/automations/engine';
import { PORTAL_TOKEN_PURPOSE, decryptPortalToken } from '@/server/portal/token';
import { resolvePortalBaseUrl } from '@/server/portal/email-templates';
import { getOrCreateUnsubscribeToken } from '@/server/portal/unsubscribe';
import { renderEmailTemplate, type RenderEmailTemplateResult } from '@/lib/email/template-renderer';
import type { ContractMergeData } from '@/lib/contracts/merge-tokens';

export interface ProcessAutomationOutboxOptions {
  transporter?: Transporter;
  backoffOptions?: BackoffOptions;
  now?: Date;
}

export interface ProcessAutomationOutboxResult {
  outcome: 'sent' | 'suppressed' | 'failed';
  emailMessageId?: string;
  suppressionReason?: string;
  isTerminal?: boolean;
}

export interface RenderAutomationEmailContentParams {
  subjectTemplate: string;
  bodyTemplate: string;
  data?: ContractMergeData | Record<string, unknown> | null;
  category: EmailTemplateCategory;
  locale: 'en' | 'de';
  studioName: string;
  includeHtmlPart: boolean;
  unsubscribeUrl?: string | null;
}

/**
 * Returns RFC 3834 headers for automated CRM emails, optionally attaching
 * RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post` headers for marketing sends.
 */
export function getAutomationEmailHeaders(options?: {
  oneClickUnsubscribeUrl?: string | null;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Auto-Submitted': 'auto-generated',
    Precedence: 'bulk',
    'X-Auto-Response-Suppress': 'All',
  };

  const rawUrl = options?.oneClickUnsubscribeUrl?.trim();
  if (rawUrl) {
    if (/[\r\n\x00<>]/.test(rawUrl)) {
      throw new Error('Invalid email List-Unsubscribe URL: contains prohibited characters');
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('Invalid email List-Unsubscribe URL format');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Invalid email List-Unsubscribe URL protocol');
    }
    headers['List-Unsubscribe'] = validateHeaderValue(`<${rawUrl}>`, 'List-Unsubscribe');
    headers['List-Unsubscribe-Post'] = validateHeaderValue(
      'List-Unsubscribe=One-Click',
      'List-Unsubscribe-Post',
    );
  }

  return headers;
}

/**
 * Renders dual-mode automation email content (unescaped Subject/Text + optional tracking-free HTML),
 * appending the localized EN/DE opt-out footer (and `/u/[token]` URL when provided) on marketing templates (A4 / D6(a)).
 */
export function renderAutomationEmailContent(
  params: RenderAutomationEmailContentParams,
): RenderEmailTemplateResult {
  const optOutFooter =
    params.category === 'marketing'
      ? buildMarketingOptOutFooter(params.locale, params.unsubscribeUrl)
      : undefined;

  const rendered = renderEmailTemplate({
    subjectTemplate: params.subjectTemplate,
    bodyTemplate: params.bodyTemplate,
    data: params.data,
    includeHtmlPart: params.includeHtmlPart,
    locale: params.locale,
    studioName: params.studioName,
    footer: optOutFooter,
    keepUnmappedTokens: false,
  });

  const text = optOutFooter ? `${rendered.text}\n\n---\n${optOutFooter}` : rendered.text;

  return {
    ...rendered,
    text,
  };
}

function parseAutomationOutboxPayload(payload: Record<string, unknown> | null): {
  recipientMode?: 'primary_contact' | 'all_contacts' | 'owner';
  contactId?: string | null;
  emailMessageId?: string;
} {
  if (!payload || typeof payload !== 'object') {
    return {};
  }

  const rawMode = Object.hasOwn(payload, 'recipientMode') ? payload.recipientMode : undefined;
  const recipientMode =
    rawMode === 'primary_contact' || rawMode === 'all_contacts' || rawMode === 'owner'
      ? rawMode
      : undefined;

  const rawContactId = Object.hasOwn(payload, 'contactId') ? payload.contactId : undefined;
  const contactId = typeof rawContactId === 'string' && rawContactId ? rawContactId : null;

  const rawMessageId = Object.hasOwn(payload, 'emailMessageId')
    ? payload.emailMessageId
    : undefined;
  const emailMessageId =
    typeof rawMessageId === 'string' && rawMessageId ? rawMessageId : undefined;

  return { recipientMode, contactId, emailMessageId };
}

function isValidSendableEmail(email: string | null | undefined): email is string {
  if (!email || isRedactedEmail(email)) {
    return false;
  }
  try {
    validateRecipientAddress(email);
    return true;
  } catch {
    return false;
  }
}

async function suppressAutomationOutboxItem(
  db: DbClient,
  item: EmailOutboxItem,
  suppressionReason: string,
  context: {
    emailMessage?: {
      id: string;
      emailTemplateId: string | null;
      automationRunId: string | null;
      projectId: string | null;
      clientId: string;
      recipientRole: EmailMessageRecipientRole;
      category: EmailTemplateCategory;
    } | null;
  },
): Promise<ProcessAutomationOutboxResult> {
  const msg = context.emailMessage ?? null;

  await db.transaction(async (tx) => {
    if (msg) {
      await tx
        .update(emailMessages)
        .set({
          status: 'suppressed',
          suppressionReason,
        })
        .where(eq(emailMessages.id, msg.id));

      await audit(
        {
          actorType: 'system',
          actorId: null,
          action: 'email.suppressed',
          targetType: 'email_message',
          targetId: msg.id,
          outcome: 'success',
          metadata: {
            email_message_id: msg.id,
            email_template_id: msg.emailTemplateId,
            automation_run_id: msg.automationRunId ?? item.automationRunId ?? null,
            project_id: msg.projectId,
            client_id: msg.clientId,
            recipient_role: msg.recipientRole,
            category: msg.category,
            suppression_reason: suppressionReason,
          },
        },
        tx,
      );
    }

    await deleteEmailOutboxItem(item.id, tx);
  });

  logger.info(
    {
      outboxId: item.id,
      emailMessageId: msg?.id ?? null,
      automationRunId: item.automationRunId ?? null,
      status: 'suppressed',
      suppressionReason,
    },
    'Automation email suppressed during JIT check',
  );

  return {
    outcome: 'suppressed',
    ...(msg?.id ? { emailMessageId: msg.id } : {}),
    suppressionReason,
  };
}

/**
 * Delegated processor for `kind === 'automation_email'` rows in `email_outbox` (TASK-0100 / AC-1, AC-2).
 * Resolves recipient address, preferred locale, template, and merge values from PostgreSQL at send time,
 * enforces strict just-in-time (JIT) re-checks, sends tracking-free RFC 3834 emails, and records metadata-only logs.
 */
export async function processAutomationEmailOutboxItem(
  db: DbClient,
  item: EmailOutboxItem,
  options: ProcessAutomationOutboxOptions = {},
): Promise<ProcessAutomationOutboxResult> {
  const now = options.now ?? new Date();
  const payload = parseAutomationOutboxPayload(item.payload);

  // 1. Resolve email_messages row if linked
  let emailMessage = null;
  if (payload.emailMessageId) {
    const [found] = await db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, payload.emailMessageId))
      .limit(1);
    emailMessage = found ?? null;
  }

  if (!item.automationRunId) {
    return suppressAutomationOutboxItem(db, item, 'automation_run_missing', { emailMessage });
  }

  // 2. Load automation_run, automation rule, template, and project/client context
  const [run] = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.id, item.automationRunId))
    .limit(1);

  if (!run) {
    return suppressAutomationOutboxItem(db, item, 'automation_run_missing', { emailMessage });
  }

  if (run.status === 'cancelled') {
    return suppressAutomationOutboxItem(db, item, 'run_cancelled', { emailMessage });
  }

  const [automation] = await db
    .select()
    .from(workflowAutomations)
    .where(eq(workflowAutomations.id, run.automationId))
    .limit(1);

  if (!automation?.isEnabled) {
    return suppressAutomationOutboxItem(db, item, 'automation_paused', { emailMessage });
  }

  const [projectRow] = await db
    .select({
      id: projects.id,
      clientId: projects.clientId,
      stageCategory: pipelineStages.category,
      clientPreferredLocale: clients.preferredLocale,
    })
    .from(projects)
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .where(eq(projects.id, run.projectId))
    .limit(1);

  if (!projectRow || projectRow.stageCategory === 'archived') {
    return suppressAutomationOutboxItem(db, item, 'project_archived', { emailMessage });
  }

  // 3. Shoot reschedule JIT check for date-based triggers
  if (run.triggerType === 'days_before_shoot' || run.triggerType === 'days_after_shoot') {
    if (!run.shootId || !run.shootStartsAtSnapshot) {
      return suppressAutomationOutboxItem(db, item, 'shoot_rescheduled', { emailMessage });
    }
    const [shoot] = await db
      .select({ id: shoots.id, startsAt: shoots.startsAt })
      .from(shoots)
      .where(eq(shoots.id, run.shootId))
      .limit(1);

    if (shoot?.startsAt.getTime() !== run.shootStartsAtSnapshot.getTime()) {
      return suppressAutomationOutboxItem(db, item, 'shoot_rescheduled', { emailMessage });
    }
  }

  // 4. Template JIT check
  const templateId = item.emailTemplateId ?? emailMessage?.emailTemplateId ?? null;
  if (!templateId) {
    return suppressAutomationOutboxItem(db, item, 'template_inactive', { emailMessage });
  }

  const [template] = await db
    .select()
    .from(emailTemplates)
    .where(eq(emailTemplates.id, templateId))
    .limit(1);

  if (!template?.isActive) {
    return suppressAutomationOutboxItem(db, item, 'template_inactive', { emailMessage });
  }

  // 5. Resolve studio settings + recipient address + locale from PostgreSQL
  let studioName = 'Photo Studio';
  let studioDefaultLocale = 'en';
  try {
    const studio = await getStudioSettings(db);
    studioName = studio.studio_name || 'Photo Studio';
    studioDefaultLocale = studio.default_locale;
  } catch {
    studioName = 'Photo Studio';
  }

  const recipientRole: EmailMessageRecipientRole =
    emailMessage?.recipientRole ??
    (payload.recipientMode === 'owner' ? 'owner' : 'primary_contact');
  const resolvedContactId = payload.contactId ?? emailMessage?.contactId ?? null;

  let recipientEmail: string | null = null;
  let activeContactId: string | null = resolvedContactId;
  let locale: 'en' | 'de' = projectRow.clientPreferredLocale === 'de' ? 'de' : 'en';

  if (recipientRole === 'owner' || payload.recipientMode === 'owner') {
    locale = studioDefaultLocale === 'de' ? 'de' : 'en';
    const [ownerRow] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.role, 'owner'))
      .orderBy(asc(user.createdAt))
      .limit(1);
    recipientEmail = ownerRow?.email ?? null;
    activeContactId = null;
  } else if (resolvedContactId) {
    const [contactRow] = await db
      .select({ id: clientContacts.id, email: clientContacts.email })
      .from(clientContacts)
      .where(
        and(
          eq(clientContacts.id, resolvedContactId),
          eq(clientContacts.clientId, projectRow.clientId),
        ),
      )
      .limit(1);
    recipientEmail = contactRow?.email ?? null;
    activeContactId = contactRow?.id ?? null;
  } else {
    const [primaryContact] = await db
      .select({ id: clientContacts.id, email: clientContacts.email })
      .from(clientContacts)
      .where(eq(clientContacts.clientId, projectRow.clientId))
      .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
      .limit(1);
    recipientEmail = primaryContact?.email ?? null;
    activeContactId = primaryContact?.id ?? null;
  }

  if (!isValidSendableEmail(recipientEmail)) {
    return suppressAutomationOutboxItem(db, item, 'no_recipient_email', { emailMessage });
  }

  // 6. Strict JIT marketing consent check (GDPR Art. 6(1)(a), Art. 7, UWG § 7)
  if (template.category === 'marketing' && recipientRole !== 'owner') {
    const consentStatus = activeContactId
      ? await resolveLatestMarketingConsent(activeContactId, db)
      : 'missing';

    if (consentStatus !== 'granted') {
      return suppressAutomationOutboxItem(db, item, 'missing_marketing_consent', { emailMessage });
    }
  }

  // 7. Build fresh merge data & resolve active {{portal.url}} + marketing unsubscribe token
  const baseUrl = resolvePortalBaseUrl(process.env.NEXT_PUBLIC_APP_URL);
  const mergeData = await buildProjectMergeData(db, projectRow.id, locale, now, {
    shootId: run.shootId,
    triggerType: run.triggerType,
    triggerEntityId: run.triggerEntityId,
  });

  const nowIso = now.toISOString();
  const [activePortalLink] = await db
    .select({ tokenEncrypted: portalLinks.tokenEncrypted })
    .from(portalLinks)
    .where(
      and(
        eq(portalLinks.projectId, projectRow.id),
        eq(portalLinks.isEnabled, true),
        isNull(portalLinks.revokedAt),
        or(isNull(portalLinks.expiresAt), sql`${portalLinks.expiresAt} > ${nowIso}::timestamptz`),
      ),
    )
    .limit(1);

  if (activePortalLink?.tokenEncrypted) {
    try {
      const rawPortalToken = await decryptPortalToken(
        activePortalLink.tokenEncrypted,
        PORTAL_TOKEN_PURPOSE,
      );
      mergeData.portal = {
        url: `${baseUrl}/${locale}/portal/${encodeURIComponent(rawPortalToken)}`,
      };
    } catch (err) {
      logger.warn(
        {
          projectId: projectRow.id,
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        },
        'Failed to decrypt portal token for automation {{portal.url}} merge',
      );
    }
  }

  let unsubscribePageUrl: string | undefined;
  let oneClickUnsubscribeUrl: string | undefined;
  if (template.category === 'marketing' && recipientRole !== 'owner' && activeContactId) {
    const unsubToken = await getOrCreateUnsubscribeToken(db, activeContactId, projectRow.clientId);
    const encodedUnsub = encodeURIComponent(unsubToken.rawToken);
    unsubscribePageUrl = `${baseUrl}/${locale}/u/${encodedUnsub}`;
    oneClickUnsubscribeUrl = `${baseUrl}/api/public/unsubscribe/${encodedUnsub}`;
  }

  const rendered = renderAutomationEmailContent({
    subjectTemplate: locale === 'de' ? template.subjectDe : template.subjectEn,
    bodyTemplate: locale === 'de' ? template.bodyDe : template.bodyEn,
    data: mergeData,
    category: template.category,
    locale,
    studioName,
    includeHtmlPart: template.includeHtmlPart,
    unsubscribeUrl: unsubscribePageUrl,
  });

  // 8. Send via SMTP with RFC 3834 (+ RFC 8058 List-Unsubscribe) headers
  try {
    const sendResult = await sendEmail({
      to: { address: recipientEmail },
      subject: rendered.subject,
      text: rendered.text,
      ...(rendered.html !== undefined ? { html: rendered.html } : {}),
      headers: getAutomationEmailHeaders({ oneClickUnsubscribeUrl }),
      transporter: options.transporter,
      dbClient: db,
    });

    const providerMessageId = sendResult.messageId ?? null;
    const subjectPreview = rendered.subject.slice(0, 200) || null;

    await db.transaction(async (tx) => {
      let persistedEmailMessageId = emailMessage?.id ?? null;

      if (persistedEmailMessageId) {
        await tx
          .update(emailMessages)
          .set({
            status: 'sent',
            locale,
            subjectPreview,
            providerMessageId,
            sentAt: now,
            errorClass: null,
            suppressionReason: null,
          })
          .where(eq(emailMessages.id, persistedEmailMessageId));
      } else {
        const [createdMsg] = await tx
          .insert(emailMessages)
          .values({
            clientId: projectRow.clientId,
            contactId: activeContactId,
            projectId: projectRow.id,
            emailTemplateId: template.id,
            templateVersion: template.version,
            automationRunId: run.id,
            recipientRole,
            category: template.category,
            locale,
            subjectPreview,
            status: 'sent',
            providerMessageId,
            sentAt: now,
            createdAt: now,
          })
          .returning({ id: emailMessages.id });
        persistedEmailMessageId = createdMsg?.id ?? null;
      }

      if (persistedEmailMessageId) {
        await recordTimelineEvent(tx, {
          clientId: projectRow.clientId,
          type: 'email.sent',
          occurredAt: now,
          actorType: 'system',
          actorId: null,
          subjectType: 'email_message',
          subjectId: persistedEmailMessageId,
          data: {
            email_message_id: persistedEmailMessageId,
            template_id: template.id,
            category: template.category,
          },
        });

        await audit(
          {
            actorType: 'system',
            actorId: null,
            action: 'email.sent',
            targetType: 'email_message',
            targetId: persistedEmailMessageId,
            outcome: 'success',
            metadata: {
              email_message_id: persistedEmailMessageId,
              email_template_id: template.id,
              template_version: template.version,
              automation_run_id: run.id,
              project_id: projectRow.id,
              client_id: projectRow.clientId,
              recipient_role: recipientRole,
              category: template.category,
              locale,
            },
          },
          tx,
        );
      }

      await deleteEmailOutboxItem(item.id, tx);
    });

    logger.info(
      {
        outboxId: item.id,
        emailMessageId: emailMessage?.id ?? null,
        automationRunId: run.id,
        status: 'sent',
      },
      'Automation email delivered',
    );

    return {
      outcome: 'sent',
      ...(emailMessage?.id ? { emailMessageId: emailMessage.id } : {}),
    };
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
        emailMessageId: emailMessage?.id ?? null,
        automationRunId: run.id,
        attempts: newAttempts,
        isTerminal,
        errorClass,
      },
      'Automation email SMTP delivery failed',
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

      if (isTerminal && emailMessage) {
        await tx
          .update(emailMessages)
          .set({
            status: 'failed',
            errorClass,
          })
          .where(eq(emailMessages.id, emailMessage.id));

        await audit(
          {
            actorType: 'system',
            actorId: null,
            action: 'email.failed',
            targetType: 'email_message',
            targetId: emailMessage.id,
            outcome: 'failure',
            metadata: {
              email_message_id: emailMessage.id,
              email_template_id: template.id,
              automation_run_id: run.id,
              project_id: projectRow.id,
              client_id: projectRow.clientId,
              recipient_role: recipientRole,
              category: template.category,
              error_class: errorClass,
              attempts: newAttempts,
            },
          },
          tx,
        );
      }
    });

    return {
      outcome: 'failed',
      ...(emailMessage?.id ? { emailMessageId: emailMessage.id } : {}),
      isTerminal,
    };
  }
}
