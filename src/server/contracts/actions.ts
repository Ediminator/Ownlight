'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import {
  createContractTemplateSchema,
  updateContractTemplateActionInputSchema,
  archiveContractTemplateActionInputSchema,
  updateStudioSigningProfileSchema,
  saveContractDraftSchema,
  sendContractSchema,
  sendContractReminderSchema,
  revokeContractTokenSchema,
  countersignContractSchema,
  voidContractActionSchema,
  getAcceptedProposalForContractSchema,
  getContractSigningLinkSchema,
  type CreateContractTemplateInput,
  type UpdateContractTemplateActionInput,
  type ArchiveContractTemplateActionInput,
  type UpdateStudioSigningProfileInput,
  type SaveContractDraftInput,
  type SendContractInput,
  type SendContractReminderInput,
  type RevokeContractTokenInput,
  type CountersignContractInput,
  type VoidContractActionInput,
} from './schema';
import {
  createContractTemplate,
  updateContractTemplate,
  deleteContractTemplate,
} from './template-repo';
import {
  getContractById,
  ContractNotFoundError,
  ContractForbiddenError,
  ContractImmutableError,
  ContractStateTransitionError,
} from './repo';
import {
  saveContractDraft,
  sendContract,
  sendContractReminder,
  revokeContractToken,
  countersignContract,
  voidContractByAction,
  signContractByToken,
  resolveContractSigningToken,
  ContractExpiredError,
  ContractReminderRateLimitError,
  type SendContractResult,
  type SendContractReminderResult,
  type RevokeContractTokenResult,
  type CountersignContractResult,
  type SignContractResult,
} from './service';
import { ContractPdfValidationError } from './pdf-generator';
import { ContractStorageValidationError } from './storage';
import { updateStudioSigningProfile } from '@/server/studio/signing-settings';
import {
  getAcceptedProposalForProject,
  type AcceptedProposalSummary,
} from '@/server/proposals/accepted-summary';
import { findProjectById } from '@/server/projects/repo';
import type { Contract, ContractTemplate } from '@/server/db/schema/contracts';
import type { StudioSettings } from '@/server/db/schema/studio-settings';

export type {
  CreateContractTemplateInput,
  UpdateContractTemplateActionInput,
  ArchiveContractTemplateActionInput,
  UpdateStudioSigningProfileInput,
  SaveContractDraftInput,
  SendContractInput,
  SendContractReminderInput,
  RevokeContractTokenInput,
  CountersignContractInput,
  VoidContractActionInput,
  SendContractResult,
  SendContractReminderResult,
  RevokeContractTokenResult,
  CountersignContractResult,
  SignContractResult,
};

export type ContractActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. tests)
  }
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function formatValidationIssues(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: error.issues[0]?.message ?? 'Validation failed',
    fields: error.issues.map((i) => i.path.join('.')),
  };
}

/**
 * Creates a new contract template.
 * Strictly requires authenticated studio owner (AC-4, AC-7).
 */
export async function createContractTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<ContractTemplate>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = createContractTemplateSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const created = await createContractTemplate(parsed.data, { auth, client }, client);
    safeRevalidate('/settings/contracts');
    return { success: true, data: created };
  } catch (error) {
    const msg = getErrorMessage(error, String(error));
    logger.error({ error: msg }, 'Failed to create contract template');
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: getErrorMessage(error, 'Failed to create contract template'),
    };
  }
}

/**
 * Updates an existing contract template.
 * Strictly requires authenticated studio owner (AC-4, AC-7).
 */
export async function updateContractTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<ContractTemplate>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = updateContractTemplateActionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const { id, ...data } = parsed.data;
    const updated = await updateContractTemplate(id, data, { auth, client }, client);
    safeRevalidate('/settings/contracts');
    return { success: true, data: updated };
  } catch (error) {
    const msg = getErrorMessage(error, String(error));
    logger.error({ error: msg }, 'Failed to update contract template');
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: getErrorMessage(error, 'Failed to update contract template'),
    };
  }
}

/**
 * Soft deactivates (archives) or restores a contract template by updating is_active.
 * Strictly requires authenticated studio owner (AC-5, AC-7).
 */
export async function archiveContractTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<{ id: string; isActive: boolean }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = archiveContractTemplateActionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const { id, isActive } = parsed.data;
    if (isActive) {
      const updated = await updateContractTemplate(
        id,
        { isActive: true },
        { auth, client },
        client,
      );
      safeRevalidate('/settings/contracts');
      return { success: true, data: { id: updated.id, isActive: true } };
    }

    const archived = await deleteContractTemplate(id, { auth, client }, client);
    safeRevalidate('/settings/contracts');
    return { success: true, data: { id: archived.id, isActive: false } };
  } catch (error) {
    const msg = getErrorMessage(error, String(error));
    logger.error({ error: msg }, 'Failed to archive contract template');
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: getErrorMessage(error, 'Failed to archive contract template'),
    };
  }
}

/**
 * Updates studio contract signing profile and physical address details (AC-6).
 * Strictly requires authenticated studio owner (AC-6, AC-7).
 */
export async function updateStudioSigningSettingsAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<StudioSettings>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = updateStudioSigningProfileSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const updated = await updateStudioSigningProfile(parsed.data, { auth, client }, client);
    safeRevalidate('/settings/contracts');
    return { success: true, data: updated };
  } catch (error) {
    const msg = getErrorMessage(error, String(error));
    logger.error({ error: msg }, 'Failed to update studio signing settings');
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: getErrorMessage(error, 'Failed to update studio signing settings'),
    };
  }
}

function mapContractActionError(
  error: unknown,
  logContext: string,
): { success: false; code: string; error: string } {
  if (error instanceof ContractNotFoundError) {
    return { success: false, code: 'NOT_FOUND', error: error.message };
  }
  if (error instanceof ContractForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: error.message };
  }
  if (error instanceof ContractImmutableError) {
    return { success: false, code: 'IMMUTABLE', error: error.message };
  }
  if (error instanceof ContractStateTransitionError) {
    return { success: false, code: 'INVALID_TRANSITION', error: error.message };
  }
  if (error instanceof ContractExpiredError) {
    return { success: false, code: 'EXPIRED', error: error.message };
  }
  if (error instanceof ContractReminderRateLimitError) {
    return { success: false, code: 'RATE_LIMITED', error: error.message };
  }
  if (
    error instanceof ContractPdfValidationError ||
    error instanceof ContractStorageValidationError
  ) {
    return { success: false, code: 'VALIDATION_FAILED', error: error.message };
  }
  const msg = getErrorMessage(error, logContext);
  logger.error({ error: msg }, logContext);
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: msg,
  };
}

/**
 * Creates or updates a draft contract without leaving 'draft' status (TASK-0068 / AC-6, AC-8).
 */
export async function saveContractDraftAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<Contract>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = saveContractDraftSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await saveContractDraft(parsed.data, { auth, client }, client);
    safeRevalidate(`/projects/${result.projectId}`);
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to save contract draft');
  }
}

/**
 * Issues a contract to the client: freezes snapshot, generates 256-bit token, transitions to 'sent',
 * queues contract_sent outbox email, and emits timeline + audit events (TASK-0068 / AC-1, AC-6).
 */
export async function sendContractAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<SendContractResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = sendContractSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await sendContract(parsed.data, { auth, client }, client);
    safeRevalidate('/projects');
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to send contract');
  }
}

/**
 * Sends a polite reminder email for an active sent contract with 24-hour rate limit (TASK-0068 / AC-2, AC-5, AC-6).
 */
export async function sendContractReminderAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<SendContractReminderResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = sendContractReminderSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await sendContractReminder(parsed.data, { auth, client }, client);
    safeRevalidate('/projects');
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to send contract reminder');
  }
}

/**
 * Revokes an active signing token, sets token_revoked_at, and generates a fresh token hash (TASK-0068 / AC-3, AC-6).
 */
export async function revokeContractTokenAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<RevokeContractTokenResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = revokeContractTokenSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await revokeContractToken(parsed.data, { auth, client }, client);
    safeRevalidate('/projects');
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to revoke contract token');
  }
}

/**
 * Countersigns a client-signed contract, seals & persists PDF, advances project stage to 'booked',
 * and queues client & owner confirmation emails (TASK-0068 / AC-6, AC-9).
 */
export async function countersignContractAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<CountersignContractResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = countersignContractSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await countersignContract(parsed.data, { auth, client }, client);
    safeRevalidate('/projects');
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to countersign contract');
  }
}

/**
 * Voids an unexecuted contract ('draft', 'sent', 'signed_by_client') and revokes its token (TASK-0068 / AC-6, AC-8).
 */
export async function voidContractAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<Contract>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = voidContractActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await voidContractByAction(parsed.data, { auth, client }, client);
    safeRevalidate(`/projects/${result.projectId}`);
    return { success: true, data: result };
  } catch (error) {
    return mapContractActionError(error, 'Failed to void contract');
  }
}

/**
 * Loads the accepted proposal summary for a project to populate contract merge fields (TASK-0069 / AC-1).
 * Strictly requires authenticated studio owner.
 */
export async function getAcceptedProposalForContractAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<AcceptedProposalSummary | null>> {
  try {
    await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = getAcceptedProposalForContractSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const project = await findProjectById(parsed.data.projectId, client);
    if (!project) {
      return { success: false, code: 'NOT_FOUND', error: 'Project not found' };
    }
    const summary = await getAcceptedProposalForProject(parsed.data.projectId, client);
    return { success: true, data: summary };
  } catch (error) {
    return mapContractActionError(error, 'Failed to load accepted proposal for contract');
  }
}

/**
 * Resolves the active public signing link (/c/[token]) for a sent contract (TASK-0071 / AC-2).
 * Decrypts the outbox AES-256-GCM ciphertext and verifies its SHA-256 digest against contract.tokenHash.
 * Strictly requires authenticated studio owner.
 */
export async function getContractSigningLinkAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<{ contractId: string; tokenUrl: string; token: string }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = getContractSigningLinkSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const existing = await getContractById(parsed.data.contractId, { auth, client }, client);
    if (existing.tokenRevokedAt !== null) {
      return { success: false, code: 'REVOKED', error: 'Contract signing link has been revoked' };
    }
    if (existing.status !== 'sent') {
      return {
        success: false,
        code: 'INVALID_STATUS',
        error: 'Signing link is only available for sent contracts',
      };
    }

    const token = await resolveContractSigningToken(existing.id, existing.tokenHash, client);
    if (!token) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Contract signing link is not available',
      };
    }

    return {
      success: true,
      data: {
        contractId: existing.id,
        token,
        tokenUrl: `/c/${token}`,
      },
    };
  } catch (error) {
    return mapContractActionError(error, 'Failed to resolve contract signing link');
  }
}

/**
 * Public cookieless client signing server action (TASK-0070 / AC-2, AC-3, AC-4, AC-5, AC-6).
 * Authenticates via revocable SHA-256 contract token (no studio session required).
 */
export async function signContractAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<ContractActionResult<SignContractResult>> {
  let clientIp = 'unknown';
  let userAgent: string | null = null;
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
    userAgent = h.get('user-agent');
  } catch {
    // Outside Next.js request context (e.g. unit/integration tests)
  }

  try {
    const outcome = await signContractByToken(rawInput, { clientIp, userAgent }, client);
    if (!outcome.success) {
      return outcome;
    }

    const tokenValue =
      rawInput &&
      typeof rawInput === 'object' &&
      'token' in rawInput &&
      typeof (rawInput as { token?: unknown }).token === 'string'
        ? (rawInput as { token: string }).token
        : '';

    if (tokenValue) {
      safeRevalidate(`/c/${tokenValue}`);
      safeRevalidate(`/en/c/${tokenValue}`);
      safeRevalidate(`/de/c/${tokenValue}`);
    }
    safeRevalidate('/projects');

    return outcome;
  } catch (error) {
    return mapContractActionError(error, 'Failed to sign contract');
  }
}
