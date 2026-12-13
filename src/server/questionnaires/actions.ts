'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import type { Questionnaire } from '@/server/db/schema/questionnaires';
import {
  createQuestionnaireActionSchema,
  updateQuestionnaireActionSchema,
  sendQuestionnaireSchema,
  questionnaireIdActionSchema,
  questionnaireTimelineSyncSchema,
} from './schema';
import {
  QuestionnaireTemplateNotFoundError,
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
  QuestionnaireImmutableError,
  QuestionnaireStateTransitionError,
  QuestionnaireExpiredError,
  QuestionnaireReminderRateLimitError,
} from './errors';
import {
  createQuestionnaire,
  updateQuestionnaire,
  sendQuestionnaire,
  sendQuestionnaireReminder,
  revokeQuestionnaireToken,
  reopenQuestionnaire,
  archiveQuestionnaireByOwner,
  getQuestionnaireShareLink,
  type SendQuestionnaireResult,
  type SendQuestionnaireReminderResult,
  type RevokeQuestionnaireTokenResult,
  type QuestionnaireShareLinkResult,
} from './service';
import {
  previewQuestionnaireTimelineSync,
  syncQuestionnaireToShootTimeline,
  type PreviewQuestionnaireTimelineSyncResult,
  type SyncQuestionnaireToShootTimelineResult,
} from './timeline-sync';

export type QuestionnaireActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function formatValidationIssues(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: error.issues[0]?.message ?? 'Validation failed',
    fields: error.issues.map((issue) => issue.path.join('.')),
  };
}

function mapQuestionnaireActionError(
  error: unknown,
  logContext: string,
): { success: false; code: string; error: string } {
  if (
    error instanceof QuestionnaireNotFoundError ||
    error instanceof QuestionnaireTemplateNotFoundError
  ) {
    return { success: false, code: 'NOT_FOUND', error: error.message };
  }
  if (error instanceof QuestionnaireForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: error.message };
  }
  if (error instanceof QuestionnaireImmutableError) {
    return { success: false, code: 'IMMUTABLE', error: error.message };
  }
  if (error instanceof QuestionnaireStateTransitionError) {
    return { success: false, code: 'INVALID_TRANSITION', error: error.message };
  }
  if (error instanceof QuestionnaireExpiredError) {
    return { success: false, code: 'EXPIRED', error: error.message };
  }
  if (error instanceof QuestionnaireReminderRateLimitError) {
    return { success: false, code: 'RATE_LIMITED', error: error.message };
  }

  const msg = getErrorMessage(error, logContext);
  logger.error({ error: msg }, logContext);
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: msg,
  };
}

async function authenticateOwner(
  client: DbClient,
): Promise<
  { ok: true; auth: AuthContext } | { ok: false; result: QuestionnaireActionResult<never> }
> {
  try {
    const auth = await requireOwner({ client });
    return { ok: true, auth };
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { ok: false, result: { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' } };
    }
    return {
      ok: false,
      result: { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' },
    };
  }
}

/**
 * Instantiates a draft questionnaire from a template or blank/custom schema scoped to a project (AC-7).
 */
export async function createQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<Questionnaire>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = createQuestionnaireActionSchema.safeParse(rawInput);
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
    const created = await createQuestionnaire(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate(`/projects/${created.projectId}`);
    return { success: true, data: created };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to create questionnaire');
  }
}

/**
 * Updates a draft questionnaire's metadata or schema snapshot (only while 'draft') (AC-7).
 */
export async function updateQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<Questionnaire>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = updateQuestionnaireActionSchema.safeParse(rawInput);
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
    const updated = await updateQuestionnaire(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate(`/projects/${updated.projectId}`);
    return { success: true, data: updated };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to update questionnaire');
  }
}

/**
 * Transitions a questionnaire from 'draft' to 'sent', freezes schema_snapshot, queues
 * zero-PII `questionnaire_sent` outbox email, and emits timeline & audit events (AC-2, AC-7).
 */
export async function sendQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<SendQuestionnaireResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = sendQuestionnaireSchema.safeParse(rawInput);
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
    const sent = await sendQuestionnaire(parsed.data, { auth: authOutcome.auth, client }, client);
    safeRevalidate('/projects');
    return { success: true, data: sent };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to send questionnaire');
  }
}

/**
 * Sends a polite reminder email for an active questionnaire with 24-hour cooldown (AC-2, AC-3, AC-7).
 */
export async function sendQuestionnaireReminderAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<SendQuestionnaireReminderResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireIdActionSchema.safeParse(rawInput);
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
    const reminded = await sendQuestionnaireReminder(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate('/projects');
    return { success: true, data: reminded };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to send questionnaire reminder');
  }
}

/**
 * Revokes an active questionnaire access token and clears `token_encrypted` (AC-4, AC-7).
 */
export async function revokeQuestionnaireTokenAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<RevokeQuestionnaireTokenResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireIdActionSchema.safeParse(rawInput);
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
    const revoked = await revokeQuestionnaireToken(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate('/projects');
    return { success: true, data: revoked };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to revoke questionnaire token');
  }
}

/**
 * Reopens a completed questionnaire back to 'in_progress', preserving submitted_answers (AC-5, AC-7).
 */
export async function reopenQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<Questionnaire>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireIdActionSchema.safeParse(rawInput);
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
    const reopened = await reopenQuestionnaire(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate(`/projects/${reopened.projectId}`);
    return { success: true, data: reopened };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to reopen questionnaire');
  }
}

/**
 * Archives a questionnaire, revoking its token and clearing `token_encrypted` (AC-4, AC-7).
 */
export async function archiveQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<Questionnaire>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireIdActionSchema.safeParse(rawInput);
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
    const archived = await archiveQuestionnaireByOwner(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate(`/projects/${archived.projectId}`);
    return { success: true, data: archived };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to archive questionnaire');
  }
}

/**
 * Decrypts and returns the active `/q/[token]` share link for owner "Copy Link" (AC-4, AC-7).
 */
export async function getQuestionnaireShareLinkAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<QuestionnaireShareLinkResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireIdActionSchema.safeParse(rawInput);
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
    const link = await getQuestionnaireShareLink(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    return { success: true, data: link };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to resolve questionnaire share link');
  }
}

/**
 * Previews repeatable timeline items from a completed questionnaire against a shoot (AC-6, AC-7).
 */
export async function previewQuestionnaireTimelineSyncAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<PreviewQuestionnaireTimelineSyncResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireTimelineSyncSchema.safeParse(rawInput);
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
    const preview = await previewQuestionnaireTimelineSync(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    return { success: true, data: preview };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to preview questionnaire timeline sync');
  }
}

/**
 * Atomically syncs repeatable timeline items from a completed questionnaire into `shoot_timeline_items`
 * in `shoot.timezone` (AC-6, AC-7).
 */
export async function syncQuestionnaireToShootTimelineAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<SyncQuestionnaireToShootTimelineResult>> {
  const authOutcome = await authenticateOwner(client);
  if (!authOutcome.ok) return authOutcome.result;

  const parsed = questionnaireTimelineSyncSchema.safeParse(rawInput);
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
    const synced = await syncQuestionnaireToShootTimeline(
      parsed.data,
      { auth: authOutcome.auth, client },
      client,
    );
    safeRevalidate('/projects');
    return { success: true, data: synced };
  } catch (error) {
    return mapQuestionnaireActionError(error, 'Failed to sync questionnaire to shoot timeline');
  }
}
