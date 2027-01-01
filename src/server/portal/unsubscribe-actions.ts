'use server';

import 'server-only';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import { consumeUnsubscribeRateLimit, RateLimitUnavailableError } from '@/server/auth/rate-limiter';
import { confirmUnsubscribeByToken } from './unsubscribe';
import type { PublicPortalActionOutcome } from './service';

const confirmUnsubscribeSchema = z
  .object({
    token: z.string().trim().min(1, 'Unsubscribe token is required').max(256),
  })
  .strict();

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

async function resolveUnsubscribeClientIp(): Promise<string> {
  try {
    const h = await headers();
    return resolveClientIp(h) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Public two-step marketing opt-out confirmation server action (`/u/[token]`, AC-3).
 * Enforces fail-closed IP rate limiting (20/min per anonymized IP) BEFORE querying `unsubscribe_tokens`.
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function confirmUnsubscribeAction(
  rawTokenOrInput: string | { token: string },
  client: DbClient = defaultDb,
): Promise<
  PublicPortalActionOutcome<{
    withdrawn: true;
    alreadyWithdrawn: boolean;
    studioName: string;
  }>
> {
  const clientIp = await resolveUnsubscribeClientIp();

  // Fail-closed rate limit check BEFORE any DB lookup on unsubscribe_tokens
  try {
    const rateCheck = await consumeUnsubscribeRateLimit(clientIp, client);
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many requests. Please try again later.',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn({ errorClass: err.name }, 'Unsubscribe rate limiter unavailable; failing closed');
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in unsubscribe rate limiter',
    );
    return {
      success: false,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Service temporarily unavailable',
    };
  }

  const normalizedInput =
    typeof rawTokenOrInput === 'string' ? { token: rawTokenOrInput } : rawTokenOrInput;
  const parsed = confirmUnsubscribeSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Unsubscribe link is invalid or unavailable',
    };
  }

  try {
    const result = await confirmUnsubscribeByToken(parsed.data.token, { db: client });
    if (result.status === 'invalid') {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Unsubscribe link is invalid or unavailable',
      };
    }

    safeRevalidate(`/u/${parsed.data.token}`);
    safeRevalidate(`/en/u/${parsed.data.token}`);
    safeRevalidate(`/de/u/${parsed.data.token}`);
    safeRevalidate(`/clients/${result.clientId}`);

    return {
      success: true,
      data: {
        withdrawn: true,
        alreadyWithdrawn: result.alreadyWithdrawn,
        studioName: result.studioName,
      },
    };
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in confirmUnsubscribeAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to process unsubscribe request',
    };
  }
}
