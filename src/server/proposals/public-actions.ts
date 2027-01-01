'use server';

import 'server-only';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import { acceptProposalSchema } from './schema';
import { acceptProposalByToken } from './service';

export type PublicProposalActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. tests)
  }
}

/**
 * Accepts a proposal from the public client acceptance ceremony (TASK-0062 / ADR-0018 §3.3).
 * Delegates to `acceptProposalByToken` in `src/server/proposals/service.ts`.
 */
export async function acceptProposalAction(
  rawInput: unknown,
  explicitClient?: DbClient,
): Promise<
  PublicProposalActionResult<{
    proposalId: string;
    status: string;
    totalMinor: number;
    currency: string;
  }>
> {
  const client = explicitClient ?? defaultDb;

  const parsed = acceptProposalSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }

  let clientIp = '127.0.0.1';
  let userAgent: string | null = null;
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? '127.0.0.1';
    const rawUa = h.get('user-agent');
    if (rawUa) {
      userAgent = rawUa.slice(0, 255);
    }
  } catch {
    // Outside Next.js request context (e.g. testing)
  }

  try {
    const outcome = await acceptProposalByToken(parsed.data, { clientIp, userAgent }, client);
    if (!outcome.success) {
      return outcome;
    }

    safeRevalidate(`/projects/${outcome.data.projectId}`);
    safeRevalidate(`/p/${parsed.data.token}`);

    return {
      success: true,
      data: {
        proposalId: outcome.data.proposalId,
        status: outcome.data.status,
        totalMinor: outcome.data.totalMinor,
        currency: outcome.data.currency,
      },
    };
  } catch (err) {
    logger.error(
      {
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Unexpected error in acceptProposalAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Internal error processing acceptance',
    };
  }
}
