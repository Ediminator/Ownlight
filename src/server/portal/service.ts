import 'server-only';
import { cookies } from 'next/headers';
import { and, asc, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { logger } from '@/server/log';
import { audit } from '@/server/audit';
import { recordTimelineEvent } from '@/server/timeline/service';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { getStudioSettings } from '@/server/settings/repo';
import { projects } from '@/server/db/schema/projects';
import { clients, clientContacts, type ClientLocale } from '@/server/db/schema/clients';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalMessages,
  portalSessions,
  type PortalLink,
} from '@/server/db/schema/portal';
import {
  anonymizeIp,
  consumePortalMagicLinkExchangeRateLimit,
  consumePortalMagicLinkRateLimit,
  consumePortalMessageIpRateLimit,
  consumePortalMessageLinkRateLimit,
  consumePortalViewRateLimit,
  RateLimitUnavailableError,
} from '@/server/auth/rate-limiter';
import {
  PORTAL_MAGIC_LINK_PURPOSE,
  PORTAL_TOKEN_PURPOSE,
  decryptPortalToken,
  encryptPortalToken,
  generatePortalToken,
  hashPortalToken,
} from './token';
import {
  PORTAL_SESSION_MAX_AGE_SECONDS,
  PORTAL_SESSION_SLIDING_MS,
  PortalExpiredError,
  PortalUnauthorizedError,
  clearPortalSessionCookie,
  getPortalCookieName,
  resolvePortalSessionByCookie,
  resolvePortalSessionByToken,
  setPortalSessionCookie,
  type PortalSessionContext,
} from './service-auth';
import { getPortalExtensionSummaries, type PortalSectionSummary } from './section-registry';
import {
  exchangePortalMagicLinkSchema,
  markPortalMessagesReadByClientSchema,
  projectPortalIdSchema,
  requestMagicLinkSchema,
  rotatePortalLinkSchema,
  sendOwnerPortalMessageSchema,
  sendPortalMessageSchema,
  updatePortalLinkSettingsSchema,
} from './schema';

export const PORTAL_MAGIC_LINK_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_MAGIC_LINK_PROJECTS_PER_REQUEST = 5;

export class PortalNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Portal resource not found') {
    super(message);
    this.name = 'PortalNotFoundError';
  }
}

export class PortalValidationError extends Error {
  public readonly code = 'VALIDATION_FAILED';
  public readonly statusCode = 400;

  constructor(message = 'Invalid portal input') {
    super(message);
    this.name = 'PortalValidationError';
  }
}

export class PortalInvalidStateError extends Error {
  public readonly code = 'INVALID_STATUS';
  public readonly statusCode = 400;

  constructor(message = 'Portal link is not in an active state') {
    super(message);
    this.name = 'PortalInvalidStateError';
  }
}

export interface PortalLinkOwnerView {
  id: string;
  projectId: string;
  clientId: string;
  isEnabled: boolean;
  magicLinkEnabled: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastAccessedAt: Date | null;
  lastInvitedAt: Date | null;
  rawToken: string | null;
  portalUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PortalMessageView {
  id: string;
  projectId: string;
  clientId: string;
  authorRole: 'owner' | 'client';
  contactId: string | null;
  body: string;
  readByOwnerAt: Date | null;
  readByClientAt: Date | null;
  createdAt: Date;
}

export interface ProjectPortalOverview {
  projectId: string;
  clientId: string;
  link: PortalLinkOwnerView | null;
  messages: PortalMessageView[];
  unreadClientMessagesCount: number;
  activeSessionsCount: number;
  extensions: PortalSectionSummary[];
}

export type PublicPortalActionOutcome<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function isLinkActiveAndUnexpired(link: PortalLink, now: Date = new Date()): boolean {
  if (!link.isEnabled || link.revokedAt !== null) {
    return false;
  }
  if (link.expiresAt !== null && link.expiresAt.getTime() <= now.getTime()) {
    return false;
  }
  return true;
}

async function buildOwnerLinkView(link: PortalLink): Promise<PortalLinkOwnerView> {
  let rawToken: string | null = null;
  if (isLinkActiveAndUnexpired(link) && link.tokenEncrypted) {
    try {
      rawToken = await decryptPortalToken(link.tokenEncrypted, PORTAL_TOKEN_PURPOSE);
    } catch (err) {
      logger.warn(
        {
          portalLinkId: link.id,
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        },
        'Failed to decrypt active portal token for owner view',
      );
      rawToken = null;
    }
  }

  return {
    id: link.id,
    projectId: link.projectId,
    clientId: link.clientId,
    isEnabled: link.isEnabled,
    magicLinkEnabled: link.magicLinkEnabled,
    expiresAt: link.expiresAt,
    revokedAt: link.revokedAt,
    lastAccessedAt: link.lastAccessedAt,
    lastInvitedAt: link.lastInvitedAt,
    rawToken,
    portalUrl: rawToken ? `/portal/${rawToken}` : null,
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  };
}

/**
 * Returns the active portal link for a project, or creates one using studio defaults
 * (`portal_magic_link_enabled_default`, `portal_default_expiry_days`).
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function getOrCreatePortalLink(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalLinkOwnerView> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = projectPortalIdSchema.parse({ projectId: rawProjectId });

  const [project] = await client
    .select({
      id: projects.id,
      clientId: projects.clientId,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new PortalNotFoundError(`Project not found: ${projectId}`);
  }

  const [existing] = await client
    .select()
    .from(portalLinks)
    .where(eq(portalLinks.projectId, projectId))
    .limit(1);

  if (existing) {
    return await buildOwnerLinkView(existing);
  }

  const settings = await getStudioSettings(client);
  const now = new Date();
  const rawToken = generatePortalToken();
  const tokenHash = hashPortalToken(rawToken);
  const tokenEncrypted = await encryptPortalToken(rawToken, PORTAL_TOKEN_PURPOSE);
  const expiresAt =
    settings.portal_default_expiry_days && settings.portal_default_expiry_days > 0
      ? new Date(now.getTime() + settings.portal_default_expiry_days * 24 * 60 * 60 * 1000)
      : null;

  const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';

  const created = await client.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(portalLinks)
      .values({
        id: generateUuidV7(),
        projectId: project.id,
        clientId: project.clientId,
        isEnabled: true,
        magicLinkEnabled: settings.portal_magic_link_enabled_default,
        tokenHash,
        tokenEncrypted,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to create portal link');
    }

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'portal.link_created',
        targetType: 'portal_link',
        targetId: inserted.id,
        outcome: 'success',
        metadata: {
          portal_link_id: inserted.id,
          project_id: inserted.projectId,
          client_id: inserted.clientId,
          is_enabled: inserted.isEnabled,
          magic_link_enabled: inserted.magicLinkEnabled,
          has_expiry: inserted.expiresAt !== null,
        },
      },
      tx,
    );

    return inserted;
  });

  return {
    id: created.id,
    projectId: created.projectId,
    clientId: created.clientId,
    isEnabled: created.isEnabled,
    magicLinkEnabled: created.magicLinkEnabled,
    expiresAt: created.expiresAt,
    revokedAt: created.revokedAt,
    lastAccessedAt: created.lastAccessedAt,
    lastInvitedAt: created.lastInvitedAt,
    rawToken,
    portalUrl: `/portal/${rawToken}`,
    createdAt: created.createdAt,
    updatedAt: created.updatedAt,
  };
}

/**
 * Loads project portal overview for studio owner: active link view, plain-text messages,
 * unread count, active sessions count, and registered extension summaries (AC-1).
 */
export async function getProjectPortalOverview(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<ProjectPortalOverview> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = projectPortalIdSchema.parse({ projectId: rawProjectId });

  const [projectRow] = await client
    .select({
      id: projects.id,
      clientId: projects.clientId,
      preferredLocale: clients.preferredLocale,
    })
    .from(projects)
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!projectRow) {
    throw new PortalNotFoundError(`Project not found: ${projectId}`);
  }

  const [linkRow] = await client
    .select()
    .from(portalLinks)
    .where(eq(portalLinks.projectId, projectId))
    .limit(1);

  const linkView = linkRow ? await buildOwnerLinkView(linkRow) : null;

  const messageRows = await client
    .select({
      id: portalMessages.id,
      projectId: portalMessages.projectId,
      clientId: portalMessages.clientId,
      authorRole: portalMessages.authorRole,
      contactId: portalMessages.contactId,
      body: portalMessages.body,
      readByOwnerAt: portalMessages.readByOwnerAt,
      readByClientAt: portalMessages.readByClientAt,
      createdAt: portalMessages.createdAt,
    })
    .from(portalMessages)
    .where(eq(portalMessages.projectId, projectId))
    .orderBy(asc(portalMessages.createdAt), asc(portalMessages.id));

  const unreadClientMessagesCount = messageRows.filter(
    (m) => m.authorRole === 'client' && m.readByOwnerAt === null,
  ).length;

  let activeSessionsCount = 0;
  if (linkRow) {
    const now = new Date();
    const activeRows = await client
      .select({ id: portalSessions.id })
      .from(portalSessions)
      .where(
        and(
          eq(portalSessions.portalLinkId, linkRow.id),
          isNull(portalSessions.revokedAt),
          gt(portalSessions.expiresAt, now),
          gt(portalSessions.maxExpiresAt, now),
        ),
      );
    activeSessionsCount = activeRows.length;
  }

  const extensions = linkRow
    ? await getPortalExtensionSummaries(
        {
          projectId: projectRow.id,
          clientId: projectRow.clientId,
          portalLinkId: linkRow.id,
          locale: projectRow.preferredLocale,
          accessMode: 'token',
          assetBasePath: linkView?.rawToken
            ? `/api/public/portal/${linkView.rawToken}`
            : '/api/portal',
        },
        client,
      )
    : [];

  return {
    projectId: projectRow.id,
    clientId: projectRow.clientId,
    link: linkView,
    messages: messageRows,
    unreadClientMessagesCount,
    activeSessionsCount,
    extensions,
  };
}

/**
 * Rotates a project's portal link token (256-bit), overwrites `token_hash` and `token_encrypted`,
 * revokes all active `portal_sessions` for that link, and emits `portal.link_rotated` audit (AC-1).
 */
export async function rotatePortalLink(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalLinkOwnerView> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = rotatePortalLinkSchema.parse({ projectId: rawProjectId });

  const now = new Date();
  const newRawToken = generatePortalToken();
  const newTokenHash = hashPortalToken(newRawToken);
  const newTokenEncrypted = await encryptPortalToken(newRawToken, PORTAL_TOKEN_PURPOSE);
  const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';

  const updated = await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.projectId, projectId))
      .limit(1);

    if (!existing) {
      throw new PortalNotFoundError(`Portal link not found for project: ${projectId}`);
    }

    const [rotated] = await tx
      .update(portalLinks)
      .set({
        isEnabled: true,
        revokedAt: null,
        tokenHash: newTokenHash,
        tokenEncrypted: newTokenEncrypted,
        updatedAt: now,
      })
      .where(eq(portalLinks.id, existing.id))
      .returning();

    if (!rotated) {
      throw new PortalNotFoundError(`Portal link not found for project: ${projectId}`);
    }

    await tx
      .update(portalSessions)
      .set({ revokedAt: now })
      .where(and(eq(portalSessions.portalLinkId, rotated.id), isNull(portalSessions.revokedAt)));

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'portal.link_rotated',
        targetType: 'portal_link',
        targetId: rotated.id,
        outcome: 'success',
        metadata: {
          portal_link_id: rotated.id,
          project_id: rotated.projectId,
          client_id: rotated.clientId,
        },
      },
      tx,
    );

    return rotated;
  });

  return {
    id: updated.id,
    projectId: updated.projectId,
    clientId: updated.clientId,
    isEnabled: updated.isEnabled,
    magicLinkEnabled: updated.magicLinkEnabled,
    expiresAt: updated.expiresAt,
    revokedAt: updated.revokedAt,
    lastAccessedAt: updated.lastAccessedAt,
    lastInvitedAt: updated.lastInvitedAt,
    rawToken: isLinkActiveAndUnexpired(updated, now) ? newRawToken : null,
    portalUrl: isLinkActiveAndUnexpired(updated, now) ? `/portal/${newRawToken}` : null,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
  };
}

/**
 * Revokes a project's portal link (`is_enabled = false`, `revoked_at = now()`, clears `token_encrypted = null`),
 * revokes all active `portal_sessions`, and emits `portal.link_revoked` audit + timeline events (AC-1).
 */
export async function revokePortalLink(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalLinkOwnerView> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = projectPortalIdSchema.parse({ projectId: rawProjectId });

  const now = new Date();
  const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';

  const revoked = await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.projectId, projectId))
      .limit(1);

    if (!existing) {
      throw new PortalNotFoundError(`Portal link not found for project: ${projectId}`);
    }

    const [updated] = await tx
      .update(portalLinks)
      .set({
        isEnabled: false,
        revokedAt: now,
        tokenEncrypted: null,
        updatedAt: now,
      })
      .where(eq(portalLinks.id, existing.id))
      .returning();

    if (!updated) {
      throw new PortalNotFoundError(`Portal link not found for project: ${projectId}`);
    }

    const revokedSessions = await tx
      .update(portalSessions)
      .set({ revokedAt: now })
      .where(and(eq(portalSessions.portalLinkId, updated.id), isNull(portalSessions.revokedAt)))
      .returning({ id: portalSessions.id });

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'portal.link_revoked',
        targetType: 'portal_link',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          portal_link_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          revoked_sessions_count: revokedSessions.length,
        },
      },
      tx,
    );

    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'portal.link_revoked',
      occurredAt: now,
      actorType,
      actorId: auth.user.id,
      subjectType: 'portal_link',
      subjectId: updated.id,
      data: {
        portal_link_id: updated.id,
      },
    });

    return updated;
  });

  return await buildOwnerLinkView(revoked);
}

/**
 * Updates portal link settings (`isEnabled`, `magicLinkEnabled`, `expiresAt`).
 * Owner-only (AC-1).
 */
export async function updatePortalLinkSettings(
  rawInput: unknown,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalLinkOwnerView> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = updatePortalLinkSettingsSchema.parse(rawInput);

  const [existing] = await client
    .select()
    .from(portalLinks)
    .where(eq(portalLinks.projectId, parsed.projectId))
    .limit(1);

  if (!existing) {
    throw new PortalNotFoundError(`Portal link not found for project: ${parsed.projectId}`);
  }

  const now = new Date();
  const nextIsEnabled = parsed.isEnabled ?? existing.isEnabled;
  const nextMagicLinkEnabled = parsed.magicLinkEnabled ?? existing.magicLinkEnabled;
  const nextExpiresAt = parsed.expiresAt !== undefined ? parsed.expiresAt : existing.expiresAt;
  const nextTokenEncrypted = nextIsEnabled ? existing.tokenEncrypted : null;

  const updated = await client.transaction(async (tx) => {
    const [row] = await tx
      .update(portalLinks)
      .set({
        isEnabled: nextIsEnabled,
        magicLinkEnabled: nextMagicLinkEnabled,
        expiresAt: nextExpiresAt,
        tokenEncrypted: nextTokenEncrypted,
        updatedAt: now,
      })
      .where(eq(portalLinks.id, existing.id))
      .returning();

    if (!row) {
      throw new PortalNotFoundError(`Portal link not found for project: ${parsed.projectId}`);
    }

    if (!nextIsEnabled) {
      await tx
        .update(portalSessions)
        .set({ revokedAt: now })
        .where(and(eq(portalSessions.portalLinkId, row.id), isNull(portalSessions.revokedAt)));
    }

    return row;
  });

  return await buildOwnerLinkView(updated);
}

/**
 * Ensures an active portal link exists for the project, enqueues a zero-PII `'portal_invite'`
 * row in `email_outbox`, updates `last_invited_at`, and emits `portal.link_invited` audit +
 * `portal.access_sent` timeline events (AC-1).
 */
export async function sendPortalInvite(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<{ portalLinkId: string; invitedAt: Date }> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = projectPortalIdSchema.parse({ projectId: rawProjectId });

  const linkView = await getOrCreatePortalLink(projectId, { auth, client }, client);
  const now = new Date();

  const [linkRow] = await client
    .select()
    .from(portalLinks)
    .where(eq(portalLinks.id, linkView.id))
    .limit(1);

  if (!linkRow || !isLinkActiveAndUnexpired(linkRow, now) || !linkRow.tokenEncrypted) {
    throw new PortalInvalidStateError(
      'Cannot send invite for a revoked, disabled, or expired portal link',
    );
  }

  const contacts = await client
    .select({
      id: clientContacts.id,
      email: clientContacts.email,
      isPrimary: clientContacts.isPrimary,
    })
    .from(clientContacts)
    .where(eq(clientContacts.clientId, linkRow.clientId))
    .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt));

  const targetContact = contacts.find((c) => c.email && c.email.trim().length > 0);
  if (!targetContact) {
    throw new PortalValidationError('Client has no contact email address for portal invite');
  }

  const [clientRow] = await client
    .select({ preferredLocale: clients.preferredLocale })
    .from(clients)
    .where(eq(clients.id, linkRow.clientId))
    .limit(1);
  const locale: ClientLocale = clientRow?.preferredLocale ?? 'en';
  const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';

  await client.transaction(async (tx) => {
    await tx
      .update(portalLinks)
      .set({
        lastInvitedAt: now,
        updatedAt: now,
      })
      .where(eq(portalLinks.id, linkRow.id));

    await tx.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_invite',
      portalLinkId: linkRow.id,
      recipient: null,
      payload: {
        projectId: linkRow.projectId,
        clientId: linkRow.clientId,
        contactId: targetContact.id,
        locale,
      },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'portal.link_invited',
        targetType: 'portal_link',
        targetId: linkRow.id,
        outcome: 'success',
        metadata: {
          portal_link_id: linkRow.id,
          project_id: linkRow.projectId,
          client_id: linkRow.clientId,
          contact_id: targetContact.id,
          locale,
        },
      },
      tx,
    );

    await recordTimelineEvent(tx, {
      clientId: linkRow.clientId,
      type: 'portal.access_sent',
      occurredAt: now,
      actorType,
      actorId: auth.user.id,
      subjectType: 'portal_link',
      subjectId: linkRow.id,
      data: {
        portal_link_id: linkRow.id,
      },
    });
  });

  logger.info(
    {
      portalLinkId: linkRow.id,
      projectId: linkRow.projectId,
    },
    'Portal invite enqueued',
  );

  return {
    portalLinkId: linkRow.id,
    invitedAt: now,
  };
}

/**
 * Sends a plain-text owner portal message (`1..4000` chars, control chars stripped),
 * updates `projects.last_activity_at` & `clients.last_activity_at`, emits `portal.message_sent`
 * audit & timeline events, and enqueues zero-body `'portal_message_client'` outbox row (AC-1).
 */
export async function sendOwnerPortalMessage(
  rawInput: unknown,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalMessageView> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = sendOwnerPortalMessageSchema.parse(rawInput);

  const [project] = await client
    .select({
      id: projects.id,
      clientId: projects.clientId,
    })
    .from(projects)
    .where(eq(projects.id, parsed.projectId))
    .limit(1);

  if (!project) {
    throw new PortalNotFoundError(`Project not found: ${parsed.projectId}`);
  }

  const [linkRow] = await client
    .select({ id: portalLinks.id })
    .from(portalLinks)
    .where(eq(portalLinks.projectId, project.id))
    .limit(1);

  const now = new Date();
  const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';

  const inserted = await client.transaction(async (tx) => {
    const [message] = await tx
      .insert(portalMessages)
      .values({
        id: generateUuidV7(),
        projectId: project.id,
        clientId: project.clientId,
        authorRole: 'owner',
        contactId: null,
        body: parsed.body,
        readByOwnerAt: now,
        readByClientAt: null,
        senderIpAnonymized: null,
        createdAt: now,
      })
      .returning({
        id: portalMessages.id,
        projectId: portalMessages.projectId,
        clientId: portalMessages.clientId,
        authorRole: portalMessages.authorRole,
        contactId: portalMessages.contactId,
        body: portalMessages.body,
        readByOwnerAt: portalMessages.readByOwnerAt,
        readByClientAt: portalMessages.readByClientAt,
        createdAt: portalMessages.createdAt,
      });

    if (!message) {
      throw new Error('Failed to insert owner portal message');
    }

    await tx
      .update(projects)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(projects.id, project.id));

    await tx
      .update(clients)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(clients.id, project.clientId));

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'portal.message_sent',
        targetType: 'portal_message',
        targetId: message.id,
        outcome: 'success',
        metadata: {
          portal_message_id: message.id,
          project_id: project.id,
          client_id: project.clientId,
          author_role: 'owner',
          body_length: parsed.body.length,
        },
      },
      tx,
    );

    await recordTimelineEvent(tx, {
      clientId: project.clientId,
      type: 'portal.message_sent',
      occurredAt: now,
      actorType,
      actorId: auth.user.id,
      subjectType: 'portal_message',
      subjectId: message.id,
      data: {
        portal_message_id: message.id,
        project_id: project.id,
      },
    });

    await tx.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_message_client',
      portalLinkId: linkRow?.id ?? null,
      recipient: null,
      payload: {
        messageId: message.id,
        projectId: project.id,
        clientId: project.clientId,
      },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return message;
  });

  logger.info(
    {
      portalLinkId: linkRow?.id ?? null,
      messageId: inserted.id,
      bodyLength: parsed.body.length,
    },
    'Owner portal message sent',
  );

  return inserted;
}

/**
 * Marks unread client-authored portal messages as read by the owner for a project.
 */
export async function markPortalMessagesReadByOwner(
  rawProjectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<{ updatedCount: number }> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { projectId } = projectPortalIdSchema.parse({ projectId: rawProjectId });

  const [project] = await client
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new PortalNotFoundError(`Project not found: ${projectId}`);
  }

  const now = new Date();
  const updated = await client
    .update(portalMessages)
    .set({ readByOwnerAt: now })
    .where(
      and(
        eq(portalMessages.projectId, projectId),
        eq(portalMessages.authorRole, 'client'),
        isNull(portalMessages.readByOwnerAt),
      ),
    )
    .returning({ id: portalMessages.id });

  return { updatedCount: updated.length };
}

/**
 * Public anti-enumeration magic-link request service (AC-2 / ADR-0022 §2).
 * Always returns `{ success: true, data: { requested: true } }` for valid-format non-throttled
 * requests regardless of whether the email exists or has `magic_link_enabled = true`.
 */
export async function requestPortalMagicLink(
  rawInput: unknown,
  context: { clientIp: string },
  explicitClient: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ requested: true }>> {
  const parsed = requestMagicLinkSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }
  const data = parsed.data;

  if (
    (data.honeypot && data.honeypot.trim().length > 0) ||
    (data.website && data.website.trim().length > 0)
  ) {
    return { success: true, data: { requested: true } };
  }

  const normalizedEmail = data.email.trim().toLowerCase();

  try {
    const rateCheck = await consumePortalMagicLinkRateLimit(
      normalizedEmail,
      context.clientIp,
      explicitClient,
    );
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many sign-in requests. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { errorClass: err.name },
        'Portal magic-link rate limiter unavailable; failing closed',
      );
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    throw err;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const predicates = [
    eq(clientContacts.emailNormalized, normalizedEmail),
    eq(portalLinks.isEnabled, true),
    eq(portalLinks.magicLinkEnabled, true),
    isNull(portalLinks.revokedAt),
    or(isNull(portalLinks.expiresAt), sql`${portalLinks.expiresAt} > ${nowIso}::timestamptz`),
  ];

  if (data.portalLinkId) {
    predicates.push(eq(portalLinks.id, data.portalLinkId));
  }

  const matchedLinks = await explicitClient
    .select({
      portalLinkId: portalLinks.id,
      projectId: portalLinks.projectId,
      clientId: portalLinks.clientId,
      contactId: clientContacts.id,
      preferredLocale: clients.preferredLocale,
    })
    .from(portalLinks)
    .innerJoin(projects, eq(portalLinks.projectId, projects.id))
    .innerJoin(clients, eq(portalLinks.clientId, clients.id))
    .innerJoin(clientContacts, eq(clientContacts.clientId, clients.id))
    .where(and(...predicates))
    .orderBy(desc(projects.lastActivityAt), desc(portalLinks.updatedAt))
    .limit(MAX_MAGIC_LINK_PROJECTS_PER_REQUEST);

  if (matchedLinks.length === 0) {
    // Timing equalization dummy crypto call; zero DB rows inserted
    await encryptPortalToken(generatePortalToken(), PORTAL_MAGIC_LINK_PURPOSE).catch(
      () => undefined,
    );
    return { success: true, data: { requested: true } };
  }

  const expiresAt = new Date(now.getTime() + PORTAL_MAGIC_LINK_TTL_MS);
  const requestIpAnonymized = anonymizeIp(context.clientIp);

  const preparedTokens = await Promise.all(
    matchedLinks.map(async (match) => {
      const rawToken = generatePortalToken();
      const tokenHash = hashPortalToken(rawToken);
      const tokenEncrypted = await encryptPortalToken(rawToken, PORTAL_MAGIC_LINK_PURPOSE);
      return {
        ...match,
        magicLinkTokenId: generateUuidV7(),
        tokenHash,
        tokenEncrypted,
        locale: data.locale ?? match.preferredLocale,
      };
    }),
  );

  await explicitClient.transaction(async (tx) => {
    for (const item of preparedTokens) {
      await tx.insert(portalMagicLinkTokens).values({
        id: item.magicLinkTokenId,
        portalLinkId: item.portalLinkId,
        clientId: item.clientId,
        contactId: item.contactId,
        tokenHash: item.tokenHash,
        tokenEncrypted: item.tokenEncrypted,
        expiresAt,
        consumedAt: null,
        requestIpAnonymized,
        createdAt: now,
      });

      await tx.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'portal_magic_link',
        portalLinkId: item.portalLinkId,
        recipient: null,
        payload: {
          magicLinkTokenId: item.magicLinkTokenId,
          projectId: item.projectId,
          clientId: item.clientId,
          contactId: item.contactId,
          locale: item.locale,
        },
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    const primary = preparedTokens[0];
    if (primary) {
      await audit(
        {
          actorType: 'token',
          actorId: primary.contactId,
          action: 'portal.magic_link_requested',
          targetType: 'portal_link',
          targetId: primary.portalLinkId,
          outcome: 'success',
          metadata: {
            portal_link_id: primary.portalLinkId,
            project_id: primary.projectId,
            client_id: primary.clientId,
            matched_links_count: preparedTokens.length,
            rate_limited: false,
          },
        },
        tx,
      );
    }
  });

  logger.info(
    {
      matchedLinksCount: preparedTokens.length,
    },
    'Portal magic-link tokens minted',
  );

  return { success: true, data: { requested: true } };
}

export type PortalMagicLinkInspectionStatus =
  'valid' | 'invalid' | 'consumed' | 'expired' | 'revoked';

export interface PortalMagicLinkInspectionResult {
  status: PortalMagicLinkInspectionStatus;
  expiresAt?: Date;
}

/**
 * Strictly read-only inspection of a magic-link token for `GET /portal/access/[token]`.
 * Never consumes the token (`consumed_at` remains null) and returns zero client/project PII.
 */
export async function inspectPortalMagicLink(
  rawToken: string,
  explicitClient: DbClient = defaultDb,
): Promise<PortalMagicLinkInspectionResult> {
  if (typeof rawToken !== 'string') {
    return { status: 'invalid' };
  }
  const trimmed = rawToken.trim();
  if (trimmed.length === 0 || trimmed.length > 256) {
    return { status: 'invalid' };
  }

  const tokenHash = hashPortalToken(trimmed);
  const now = new Date();

  const [row] = await explicitClient
    .select({
      expiresAt: portalMagicLinkTokens.expiresAt,
      consumedAt: portalMagicLinkTokens.consumedAt,
      linkIsEnabled: portalLinks.isEnabled,
      linkMagicLinkEnabled: portalLinks.magicLinkEnabled,
      linkRevokedAt: portalLinks.revokedAt,
      linkExpiresAt: portalLinks.expiresAt,
    })
    .from(portalMagicLinkTokens)
    .innerJoin(portalLinks, eq(portalMagicLinkTokens.portalLinkId, portalLinks.id))
    .innerJoin(projects, eq(portalLinks.projectId, projects.id))
    .innerJoin(clients, eq(portalLinks.clientId, clients.id))
    .where(eq(portalMagicLinkTokens.tokenHash, tokenHash))
    .limit(1);

  if (!row) {
    return { status: 'invalid' };
  }

  if (row.consumedAt !== null) {
    return { status: 'consumed' };
  }

  if (
    !row.linkIsEnabled ||
    !row.linkMagicLinkEnabled ||
    row.linkRevokedAt !== null ||
    (row.linkExpiresAt !== null && row.linkExpiresAt.getTime() <= now.getTime())
  ) {
    return { status: 'revoked' };
  }

  if (row.expiresAt.getTime() <= now.getTime()) {
    return { status: 'expired' };
  }

  return {
    status: 'valid',
    expiresAt: row.expiresAt,
  };
}

/**
 * Prefetch-safe single-use magic-link exchange (`POST` action) (AC-2 / ADR-0022 §2).
 * Atomically marks `consumed_at = now()`, clears `token_encrypted = null`, creates a `portal_sessions`
 * row (7d sliding / 30d max), sets the `HttpOnly` portal session cookie, and returns `/portal/session`.
 */
export async function exchangePortalMagicLink(
  rawTokenOrInput: string | { token: string },
  context: { clientIp: string } = { clientIp: 'unknown' },
  explicitClient: DbClient = defaultDb,
): Promise<
  PublicPortalActionOutcome<{
    sessionId: string;
    projectId: string;
    clientId: string;
    redirectTo: '/portal/session';
    locale: ClientLocale;
  }>
> {
  const normalizedInput =
    typeof rawTokenOrInput === 'string' ? { token: rawTokenOrInput } : rawTokenOrInput;
  const parsed = exchangePortalMagicLinkSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Invalid magic-link token',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }

  try {
    const rateCheck = await consumePortalMagicLinkExchangeRateLimit(
      context.clientIp,
      explicitClient,
    );
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many sign-in verification attempts. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { errorClass: err.name },
        'Portal magic-link exchange rate limiter unavailable; failing closed',
      );
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    throw err;
  }

  const tokenHash = hashPortalToken(parsed.data.token);
  const now = new Date();
  const rawSessionToken = generatePortalToken();
  const sessionTokenHash = hashPortalToken(rawSessionToken);
  const sessionExpiresAt = new Date(now.getTime() + PORTAL_SESSION_SLIDING_MS);
  const sessionMaxExpiresAt = new Date(now.getTime() + PORTAL_SESSION_MAX_AGE_SECONDS * 1000);

  const txOutcome = await explicitClient.transaction(
    async (tx) => {
      const [row] = await tx
        .select({
          id: portalMagicLinkTokens.id,
          portalLinkId: portalMagicLinkTokens.portalLinkId,
          clientId: portalMagicLinkTokens.clientId,
          contactId: portalMagicLinkTokens.contactId,
          expiresAt: portalMagicLinkTokens.expiresAt,
          consumedAt: portalMagicLinkTokens.consumedAt,
          projectId: portalLinks.projectId,
          linkIsEnabled: portalLinks.isEnabled,
          linkMagicLinkEnabled: portalLinks.magicLinkEnabled,
          linkRevokedAt: portalLinks.revokedAt,
          linkExpiresAt: portalLinks.expiresAt,
          preferredLocale: clients.preferredLocale,
        })
        .from(portalMagicLinkTokens)
        .innerJoin(portalLinks, eq(portalMagicLinkTokens.portalLinkId, portalLinks.id))
        .innerJoin(projects, eq(portalLinks.projectId, projects.id))
        .innerJoin(clients, eq(portalLinks.clientId, clients.id))
        .where(eq(portalMagicLinkTokens.tokenHash, tokenHash))
        .limit(1);

      if (!row) {
        return {
          ok: false as const,
          code: 'INVALID_OR_EXPIRED',
          error: 'Magic-link token is invalid or has expired',
        };
      }

      if (row.consumedAt !== null) {
        return {
          ok: false as const,
          code: 'TOKEN_CONSUMED',
          error: 'Magic-link token has already been used',
        };
      }

      if (
        !row.linkIsEnabled ||
        !row.linkMagicLinkEnabled ||
        row.linkRevokedAt !== null ||
        (row.linkExpiresAt !== null && row.linkExpiresAt.getTime() <= now.getTime())
      ) {
        return {
          ok: false as const,
          code: 'REVOKED',
          error: 'Portal link is no longer active',
        };
      }

      if (row.expiresAt.getTime() <= now.getTime()) {
        return {
          ok: false as const,
          code: 'EXPIRED',
          error: 'Magic-link token has expired',
        };
      }

      const [consumed] = await tx
        .update(portalMagicLinkTokens)
        .set({
          consumedAt: now,
          tokenEncrypted: null,
        })
        .where(and(eq(portalMagicLinkTokens.id, row.id), isNull(portalMagicLinkTokens.consumedAt)))
        .returning({ id: portalMagicLinkTokens.id });

      if (!consumed) {
        return {
          ok: false as const,
          code: 'TOKEN_CONSUMED',
          error: 'Magic-link token has already been used',
        };
      }

      const sessionId = generateUuidV7();
      await tx.insert(portalSessions).values({
        id: sessionId,
        portalLinkId: row.portalLinkId,
        projectId: row.projectId,
        clientId: row.clientId,
        contactId: row.contactId,
        sessionTokenHash,
        expiresAt: sessionExpiresAt,
        maxExpiresAt: sessionMaxExpiresAt,
        lastSeenAt: now,
        createdAt: now,
      });

      await tx
        .update(portalLinks)
        .set({
          lastAccessedAt: now,
          updatedAt: now,
        })
        .where(eq(portalLinks.id, row.portalLinkId));

      await audit(
        {
          actorType: 'token',
          actorId: row.contactId,
          action: 'portal.session_created',
          targetType: 'portal_session',
          targetId: sessionId,
          outcome: 'success',
          metadata: {
            portal_session_id: sessionId,
            portal_link_id: row.portalLinkId,
            project_id: row.projectId,
            client_id: row.clientId,
            contact_id: row.contactId,
          },
        },
        tx,
      );

      logger.info(
        {
          portalLinkId: row.portalLinkId,
          portalSessionId: sessionId,
        },
        'Portal magic-link exchanged for session',
      );

      return {
        ok: true as const,
        sessionId,
        projectId: row.projectId,
        clientId: row.clientId,
        locale: row.preferredLocale,
      };
    },
    { isolationLevel: 'serializable' },
  );

  if (!txOutcome.ok) {
    return {
      success: false,
      code: txOutcome.code,
      error: txOutcome.error,
    };
  }

  await setPortalSessionCookie(rawSessionToken);

  return {
    success: true,
    data: {
      sessionId: txOutcome.sessionId,
      projectId: txOutcome.projectId,
      clientId: txOutcome.clientId,
      redirectTo: '/portal/session',
      locale: txOutcome.locale,
    },
  };
}

/**
 * Revokes active `portal_sessions` row if present, clears the portal cookie,
 * and emits `portal.session_revoked` audit (AC-2).
 */
export async function signOutPortalSession(
  explicitClient: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ signedOut: true }>> {
  let rawSessionToken: string | undefined;
  try {
    const store = await cookies();
    rawSessionToken = store.get(getPortalCookieName())?.value;
  } catch {
    rawSessionToken = undefined;
  }

  if (rawSessionToken && rawSessionToken.trim().length > 0 && rawSessionToken.length <= 256) {
    const sessionTokenHash = hashPortalToken(rawSessionToken);
    const now = new Date();

    const [revoked] = await explicitClient
      .update(portalSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(portalSessions.sessionTokenHash, sessionTokenHash),
          isNull(portalSessions.revokedAt),
        ),
      )
      .returning({
        id: portalSessions.id,
        portalLinkId: portalSessions.portalLinkId,
        projectId: portalSessions.projectId,
        clientId: portalSessions.clientId,
        contactId: portalSessions.contactId,
      });

    if (revoked) {
      await audit(
        {
          actorType: 'client',
          actorId: revoked.contactId,
          action: 'portal.session_revoked',
          targetType: 'portal_session',
          targetId: revoked.id,
          outcome: 'success',
          metadata: {
            portal_session_id: revoked.id,
            portal_link_id: revoked.portalLinkId,
            project_id: revoked.projectId,
            client_id: revoked.clientId,
            revoke_scope: 'single',
          },
        },
        explicitClient,
      );
    }
  }

  await clearPortalSessionCookie();

  return {
    success: true,
    data: { signedOut: true },
  };
}

function hasNonEmptyHoneypot(rawInput: unknown): boolean {
  if (rawInput === null || rawInput === undefined || typeof rawInput !== 'object') {
    return false;
  }
  const obj = rawInput as { honeypot?: unknown; website?: unknown };
  if (typeof obj.honeypot === 'string' && obj.honeypot.trim().length > 0) {
    return true;
  }
  if (typeof obj.website === 'string' && obj.website.trim().length > 0) {
    return true;
  }
  return false;
}

/**
 * Resolves a verified `PortalSessionContext` from either an explicit `portalToken` or
 * the active magic-link session cookie.
 */
export async function resolvePortalRequestSession(
  portalToken: unknown,
  explicitClient: DbClient = defaultDb,
): Promise<PortalSessionContext> {
  if (typeof portalToken === 'string' && portalToken.trim().length > 0) {
    return await resolvePortalSessionByToken(portalToken.trim(), explicitClient);
  }
  return await resolvePortalSessionByCookie(undefined, explicitClient);
}

/**
 * Sends a plain-text client message via cookieless token or cookie session (AC-3).
 * Checks honeypot, enforces fail-closed `portal_message` rate limits (10/10m IP + 10/10m `portal_link_id`),
 * strips control chars (`1..4000` chars), inserts `author_role: 'client'` row, updates `last_activity_at`,
 * emits `portal.message_received` audit + timeline, and enqueues zero-body `'portal_message_owner'` alert.
 */
export async function sendClientPortalMessage(
  rawInput: unknown,
  context: { clientIp: string },
  explicitClient: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<PortalMessageView>> {
  if (hasNonEmptyHoneypot(rawInput)) {
    return {
      success: false,
      code: 'BOT_DETECTED',
      error: 'Submission rejected',
    };
  }

  const parsed = sendPortalMessageSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }

  try {
    const ipRateCheck = await consumePortalMessageIpRateLimit(context.clientIp, explicitClient);
    if (!ipRateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many messages sent. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { errorClass: err.name },
        'Portal message IP rate limiter unavailable; failing closed',
      );
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    throw err;
  }

  const rawToken = parsed.data.portalToken;

  let session: PortalSessionContext;
  try {
    session = await resolvePortalRequestSession(rawToken, explicitClient);
  } catch (err) {
    if (err instanceof PortalExpiredError || err instanceof PortalUnauthorizedError) {
      return {
        success: false,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  try {
    const linkRateCheck = await consumePortalMessageLinkRateLimit(
      session.portalLinkId,
      explicitClient,
    );
    if (!linkRateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many messages sent. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { portalLinkId: session.portalLinkId, errorClass: err.name },
        'Portal message link rate limiter unavailable; failing closed',
      );
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    throw err;
  }

  const body = parsed.data.body;
  const now = new Date();
  const senderIpAnonymized = anonymizeIp(context.clientIp);

  const inserted = await explicitClient.transaction(async (tx) => {
    let contactId = session.contactId;
    if (!contactId) {
      const [primaryContact] = await tx
        .select({ id: clientContacts.id })
        .from(clientContacts)
        .where(eq(clientContacts.clientId, session.clientId))
        .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
        .limit(1);
      contactId = primaryContact?.id ?? null;
    }

    const [message] = await tx
      .insert(portalMessages)
      .values({
        id: generateUuidV7(),
        projectId: session.projectId,
        clientId: session.clientId,
        authorRole: 'client',
        contactId,
        body,
        readByOwnerAt: null,
        readByClientAt: now,
        senderIpAnonymized,
        createdAt: now,
      })
      .returning({
        id: portalMessages.id,
        projectId: portalMessages.projectId,
        clientId: portalMessages.clientId,
        authorRole: portalMessages.authorRole,
        contactId: portalMessages.contactId,
        body: portalMessages.body,
        readByOwnerAt: portalMessages.readByOwnerAt,
        readByClientAt: portalMessages.readByClientAt,
        createdAt: portalMessages.createdAt,
      });

    if (!message) {
      throw new Error('Failed to insert client portal message');
    }

    await tx
      .update(projects)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(projects.id, session.projectId));

    await tx
      .update(clients)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(clients.id, session.clientId));

    await tx
      .update(portalLinks)
      .set({ lastAccessedAt: now, updatedAt: now })
      .where(eq(portalLinks.id, session.portalLinkId));

    await audit(
      {
        actorType: session.accessMode === 'session' ? 'client' : 'token',
        actorId: contactId,
        action: 'portal.message_received',
        targetType: 'portal_message',
        targetId: message.id,
        outcome: 'success',
        metadata: {
          portal_message_id: message.id,
          project_id: session.projectId,
          client_id: session.clientId,
          contact_id: contactId,
          author_role: 'client',
          access_mode: session.accessMode,
          body_length: body.length,
        },
      },
      tx,
    );

    await recordTimelineEvent(tx, {
      clientId: session.clientId,
      type: 'portal.message_received',
      occurredAt: now,
      actorType: 'client',
      actorId: contactId,
      subjectType: 'portal_message',
      subjectId: message.id,
      data: {
        portal_message_id: message.id,
        project_id: session.projectId,
      },
    });

    await tx.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_message_owner',
      portalLinkId: session.portalLinkId,
      recipient: null,
      payload: {
        messageId: message.id,
        projectId: session.projectId,
        clientId: session.clientId,
      },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return message;
  });

  logger.info(
    {
      portalLinkId: session.portalLinkId,
      messageId: inserted.id,
      bodyLength: body.length,
    },
    'Client portal message received',
  );

  return {
    success: true,
    data: inserted,
  };
}

/**
 * Marks unread owner-authored portal messages as read by the client, strictly scoped
 * to `session.projectId` (AC-3).
 */
export async function markPortalMessagesReadByClient(
  rawInput: unknown = {},
  context: { clientIp: string } = { clientIp: 'unknown' },
  explicitClient: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ updatedCount: number }>> {
  const parsed = markPortalMessagesReadByClientSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }

  try {
    const rateCheck = await consumePortalViewRateLimit(context.clientIp, explicitClient);
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many requests. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { errorClass: err.name },
        'Portal view rate limiter unavailable in markPortalMessagesReadByClient; failing closed',
      );
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    throw err;
  }

  let session: PortalSessionContext;
  try {
    session = await resolvePortalRequestSession(parsed.data.portalToken, explicitClient);
  } catch (err) {
    if (err instanceof PortalExpiredError || err instanceof PortalUnauthorizedError) {
      return {
        success: false,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  const now = new Date();
  const updated = await explicitClient
    .update(portalMessages)
    .set({ readByClientAt: now })
    .where(
      and(
        eq(portalMessages.projectId, session.projectId),
        eq(portalMessages.clientId, session.clientId),
        eq(portalMessages.authorRole, 'owner'),
        isNull(portalMessages.readByClientAt),
      ),
    )
    .returning({ id: portalMessages.id });

  return {
    success: true,
    data: { updatedCount: updated.length },
  };
}
