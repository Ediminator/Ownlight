'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { ForbiddenError, requireOwner, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import {
  PortalInvalidStateError,
  PortalNotFoundError,
  PortalValidationError,
  getOrCreatePortalLink,
  getProjectPortalOverview,
  markPortalMessagesReadByOwner,
  revokePortalLink,
  rotatePortalLink,
  sendOwnerPortalMessage,
  sendPortalInvite,
  updatePortalLinkSettings,
  type PortalLinkOwnerView,
  type PortalMessageView,
  type ProjectPortalOverview,
} from './service';
import { updatePortalLinkSettingsInputSchema } from './schema';

export type PortalOwnerActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

function mapAuthError(err: unknown): { success: false; code: string; error: string } {
  if (err instanceof ForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
  }
  return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
}

function mapPortalOwnerError(
  err: unknown,
  fallbackMessage: string,
): { success: false; code: string; error: string; fields?: string[] } {
  if (err instanceof z.ZodError) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: err.issues[0]?.message ?? 'Validation failed',
      fields: err.issues.map((i) => i.path.join('.')),
    };
  }
  if (err instanceof PortalNotFoundError) {
    return { success: false, code: 'NOT_FOUND', error: err.message };
  }
  if (err instanceof PortalValidationError) {
    return { success: false, code: 'VALIDATION_FAILED', error: err.message };
  }
  if (err instanceof PortalInvalidStateError) {
    return { success: false, code: 'INVALID_STATUS', error: err.message };
  }

  logger.error(
    { errorClass: err instanceof Error ? err.name : 'UnknownError' },
    'Unexpected error in portal owner action',
  );
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: fallbackMessage,
  };
}

/**
 * Returns or creates the active client portal link for a project.
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function getOrCreatePortalLinkAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<PortalLinkOwnerView>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await getOrCreatePortalLink(projectId, { auth, client }, client);
    safeRevalidate(`/projects/${data.projectId}`);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to get or create portal link');
  }
}

/**
 * Loads project portal overview (active link, messages, unread count, extension summaries).
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function getProjectPortalOverviewAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<ProjectPortalOverview>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await getProjectPortalOverview(projectId, { auth, client }, client);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to load project portal overview');
  }
}

/**
 * Rotates a project's portal link token and revokes active cookie sessions.
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function rotatePortalLinkAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<PortalLinkOwnerView>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await rotatePortalLink(projectId, { auth, client }, client);
    safeRevalidate(`/projects/${data.projectId}`);
    safeRevalidate('/portal');
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to rotate portal link');
  }
}

/**
 * Revokes a project's portal link, clears `token_encrypted`, and revokes active sessions.
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function revokePortalLinkAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<PortalLinkOwnerView>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await revokePortalLink(projectId, { auth, client }, client);
    safeRevalidate(`/projects/${data.projectId}`);
    safeRevalidate('/portal');
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to revoke portal link');
  }
}

/**
 * Updates portal link settings (`isEnabled`, `magicLinkEnabled`, `expiresAt`).
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function updatePortalLinkSettingsAction(
  projectId: string,
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<PortalLinkOwnerView>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsedInput = updatePortalLinkSettingsInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsedInput.error.issues[0]?.message ?? 'Validation failed',
      fields: parsedInput.error.issues.map((i) => i.path.join('.')),
    };
  }

  try {
    const data = await updatePortalLinkSettings(
      {
        projectId,
        isEnabled: parsedInput.data.isEnabled,
        magicLinkEnabled: parsedInput.data.magicLinkEnabled,
        expiresAt: parsedInput.data.expiresAt,
      },
      { auth, client },
      client,
    );
    safeRevalidate(`/projects/${data.projectId}`);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to update portal link settings');
  }
}

/**
 * Sends a portal invitation email (enqueues zero-PII `'portal_invite'` outbox row).
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function sendPortalInviteAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<{ portalLinkId: string; invitedAt: Date }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await sendPortalInvite(projectId, { auth, client }, client);
    safeRevalidate(`/projects/${projectId}`);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to send portal invite');
  }
}

/**
 * Sends a plain-text studio message to the project's client portal thread.
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function sendOwnerPortalMessageAction(
  projectId: string,
  body: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<PortalMessageView>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await sendOwnerPortalMessage({ projectId, body }, { auth, client }, client);
    safeRevalidate(`/projects/${data.projectId}`);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to send portal message');
  }
}

/**
 * Marks unread client portal messages as read by the studio owner.
 * Strictly requires authenticated studio owner (AC-1).
 */
export async function markPortalMessagesReadByOwnerAction(
  projectId: string,
  client: DbClient = defaultDb,
): Promise<PortalOwnerActionResult<{ updatedCount: number }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await markPortalMessagesReadByOwner(projectId, { auth, client }, client);
    safeRevalidate(`/projects/${projectId}`);
    return { success: true, data };
  } catch (err) {
    return mapPortalOwnerError(err, 'Failed to mark portal messages as read');
  }
}
