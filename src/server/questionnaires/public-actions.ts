'use server';

import 'server-only';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import {
  saveQuestionnaireDraftByToken,
  submitQuestionnaireByToken,
  type PublicQuestionnaireActionResult,
  type SaveQuestionnaireDraftResult,
  type SubmitQuestionnaireResult,
} from './public-service';

export type {
  PublicQuestionnaireActionResult,
  SaveQuestionnaireDraftResult,
  SubmitQuestionnaireResult,
};

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

function extractTokenForRevalidation(rawInput: unknown): string {
  if (
    rawInput !== null &&
    rawInput !== undefined &&
    typeof rawInput === 'object' &&
    'token' in rawInput &&
    typeof (rawInput as { token?: unknown }).token === 'string'
  ) {
    return (rawInput as { token: string }).token.trim();
  }
  return '';
}

function revalidateQuestionnairePaths(rawInput: unknown): void {
  const token = extractTokenForRevalidation(rawInput);
  if (token) {
    safeRevalidate(`/q/${token}`);
    safeRevalidate(`/en/q/${token}`);
    safeRevalidate(`/de/q/${token}`);
  }
  safeRevalidate('/projects');
}

/**
 * Public cookieless client draft autosave server action (TASK-0081 / AC-1, AC-3, AC-6).
 * Registered in `PUBLIC_AUTH_ACTIONS`; authenticates via revocable 256-bit SHA-256 token
 * and enforces optimistic `draft_revision` concurrency control and 30 req/min IP rate limiting.
 */
export async function saveQuestionnaireDraftAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SaveQuestionnaireDraftResult>> {
  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside Next.js request context (e.g. unit/integration tests)
  }

  try {
    const result = await saveQuestionnaireDraftByToken(rawInput, { clientIp }, client);
    if (result.success) {
      revalidateQuestionnairePaths(rawInput);
    }
    return result;
  } catch (err) {
    logger.error(
      { error: err instanceof Error ? err.message : String(err) },
      'Unexpected error during questionnaire draft autosave',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to save questionnaire draft',
    };
  }
}

/**
 * Public cookieless client questionnaire submission server action (TASK-0081 / AC-2, AC-3, AC-6).
 * Registered in `PUBLIC_AUTH_ACTIONS`; runs inside a `serializable` transaction, validates all
 * required fields, freezes `submitted_answers`, locks status to `'completed'`, completes matching
 * `"Questionnaire"` project tasks, emits timeline & audit events, and queues outbox emails.
 */
export async function submitQuestionnaireAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SubmitQuestionnaireResult>> {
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
    const result = await submitQuestionnaireByToken(rawInput, { clientIp, userAgent }, client);
    if (result.success) {
      revalidateQuestionnairePaths(rawInput);
    }
    return result;
  } catch (err) {
    logger.error(
      { error: err instanceof Error ? err.message : String(err) },
      'Unexpected error during questionnaire submission',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to submit questionnaire',
    };
  }
}
