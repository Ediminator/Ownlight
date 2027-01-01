'use server';

import 'server-only';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import type { ZodType } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import { consumePortalViewRateLimit, RateLimitUnavailableError } from '@/server/auth/rate-limiter';
import { acceptProposalByPortalSession } from '@/server/proposals/service';
import { signContractByPortalSession, type SignContractResult } from '@/server/contracts/service';
import {
  saveQuestionnaireDraftByPortalSession,
  submitQuestionnaireByPortalSession,
  type SaveQuestionnaireDraftResult,
  type SubmitQuestionnaireResult,
} from '@/server/questionnaires/public-service';
import type { ClientLocale } from '@/server/db/schema/clients';
import {
  PortalExpiredError,
  PortalUnauthorizedError,
  type PortalSessionContext,
} from './service-auth';
import {
  exchangePortalMagicLink,
  markPortalMessagesReadByClient,
  requestPortalMagicLink,
  resolvePortalRequestSession,
  sendClientPortalMessage,
  signOutPortalSession,
  type PortalMessageView,
  type PublicPortalActionOutcome,
} from './service';
import {
  portalAcceptProposalSchema,
  portalSaveQuestionnaireDraftSchema,
  portalSignContractSchema,
  portalSubmitQuestionnaireSchema,
} from './schema';

export type { PublicPortalActionOutcome };

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

async function resolveRequestMetadata(): Promise<{ clientIp: string; userAgent: string | null }> {
  let clientIp = 'unknown';
  let userAgent: string | null = null;
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
    const rawUa = h.get('user-agent');
    if (rawUa) {
      userAgent = rawUa.slice(0, 255);
    }
  } catch {
    // Outside Next.js request context (e.g. unit/integration tests)
  }
  return { clientIp, userAgent };
}

function revalidatePortalPaths(projectId: string, portalToken?: string): void {
  safeRevalidate('/portal');
  safeRevalidate('/portal/session');
  safeRevalidate('/en/portal/session');
  safeRevalidate('/de/portal/session');
  if (portalToken) {
    safeRevalidate(`/portal/${portalToken}`);
    safeRevalidate(`/en/portal/${portalToken}`);
    safeRevalidate(`/de/portal/${portalToken}`);
  }
  safeRevalidate(`/projects/${projectId}`);
}

/**
 * Public anti-enumeration magic-link request server action (AC-2).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function requestPortalMagicLinkAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ requested: true }>> {
  const { clientIp } = await resolveRequestMetadata();

  try {
    return await requestPortalMagicLink(rawInput, { clientIp }, client);
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in requestPortalMagicLinkAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to process magic-link request',
    };
  }
}

/**
 * Prefetch-safe single-use magic-link exchange server action (AC-2).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function exchangePortalMagicLinkAction(
  rawToken: string | { token: string },
  client: DbClient = defaultDb,
): Promise<
  PublicPortalActionOutcome<{
    sessionId: string;
    projectId: string;
    clientId: string;
    redirectTo: '/portal/session';
    locale: ClientLocale;
  }>
> {
  const { clientIp } = await resolveRequestMetadata();

  try {
    const outcome = await exchangePortalMagicLink(rawToken, { clientIp }, client);
    if (outcome.success) {
      revalidatePortalPaths(outcome.data.projectId);
    }
    return outcome;
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in exchangePortalMagicLinkAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to verify portal sign-in link',
    };
  }
}

/**
 * Signs out the active portal cookie session, revoking its DB row and clearing the cookie (AC-2).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function signOutPortalSessionAction(
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ signedOut: true }>> {
  try {
    const outcome = await signOutPortalSession(client);
    safeRevalidate('/portal/session');
    safeRevalidate('/en/portal/session');
    safeRevalidate('/de/portal/session');
    return outcome;
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in signOutPortalSessionAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to sign out of portal session',
    };
  }
}

/**
 * Sends a plain-text client portal message via cookieless link token or magic-link session cookie (AC-3).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function sendClientPortalMessageAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<PortalMessageView>> {
  const { clientIp } = await resolveRequestMetadata();

  try {
    const outcome = await sendClientPortalMessage(rawInput, { clientIp }, client);
    if (outcome.success) {
      const tokenVal =
        rawInput !== null &&
        rawInput !== undefined &&
        typeof rawInput === 'object' &&
        'portalToken' in rawInput &&
        typeof (rawInput as { portalToken?: unknown }).portalToken === 'string'
          ? (rawInput as { portalToken: string }).portalToken
          : undefined;
      revalidatePortalPaths(outcome.data.projectId, tokenVal);
    }
    return outcome;
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in sendClientPortalMessageAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to send portal message',
    };
  }
}

/**
 * Marks unread owner-authored portal messages as read by the client (AC-3).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function markPortalMessagesReadByClientAction(
  rawInput: unknown = {},
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<{ updatedCount: number }>> {
  const { clientIp } = await resolveRequestMetadata();

  try {
    return await markPortalMessagesReadByClient(rawInput, { clientIp }, client);
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in markPortalMessagesReadByClientAction',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to mark messages as read',
    };
  }
}

async function resolveSessionForPortalAction(
  portalToken: unknown,
  client: DbClient,
): Promise<
  | { ok: true; session: PortalSessionContext }
  | { ok: false; result: { success: false; code: string; error: string } }
> {
  try {
    const session = await resolvePortalRequestSession(portalToken, client);
    return { ok: true, session };
  } catch (err) {
    if (err instanceof PortalExpiredError || err instanceof PortalUnauthorizedError) {
      return {
        ok: false,
        result: {
          success: false,
          code: err.code,
          error: err.message,
        },
      };
    }
    throw err;
  }
}

async function withPortalSessionAction<T>(
  portalToken: unknown,
  client: DbClient,
  fallbackError: string,
  fn: (
    session: PortalSessionContext,
    meta: { clientIp: string; userAgent: string | null },
  ) => Promise<PublicPortalActionOutcome<T>>,
): Promise<PublicPortalActionOutcome<T>> {
  const meta = await resolveRequestMetadata();

  try {
    const rateCheck = await consumePortalViewRateLimit(meta.clientIp, client);
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too Many Requests',
      };
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn({ errorClass: err.name }, 'Portal view rate limiter unavailable; failing closed');
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Service temporarily unavailable',
      };
    }
    logger.error({ errorClass: err instanceof Error ? err.name : 'UnknownError' }, fallbackError);
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: fallbackError,
    };
  }

  try {
    const authOutcome = await resolveSessionForPortalAction(portalToken, client);
    if (!authOutcome.ok) {
      return authOutcome.result;
    }

    return await fn(authOutcome.session, meta);
  } catch (err) {
    logger.error({ errorClass: err instanceof Error ? err.name : 'UnknownError' }, fallbackError);
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error: fallbackError,
    };
  }
}

function parsePortalActionInput<T>(
  schema: ZodType<T>,
  rawInput: unknown,
): { ok: true; data: T } | { ok: false; result: PublicPortalActionOutcome<never> } {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      result: {
        success: false,
        code: 'VALIDATION_FAILED',
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        fields: parsed.error.issues.map((i) => i.path.join('.')),
      },
    };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Accepts a sent proposal inside a verified project-scoped client portal session (AC-4).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function acceptProposalFromPortalAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<
  PublicPortalActionOutcome<{
    proposalId: string;
    status: string;
    totalMinor: number;
    currency: string;
  }>
> {
  const parsed = parsePortalActionInput(portalAcceptProposalSchema, rawInput);
  if (!parsed.ok) {
    return parsed.result;
  }
  const data = parsed.data;

  return await withPortalSessionAction(
    data.portalToken,
    client,
    'Failed to accept proposal from portal',
    async (session, { clientIp, userAgent }) => {
      const outcome = await acceptProposalByPortalSession(
        { projectId: session.projectId, clientId: session.clientId },
        {
          proposalId: data.proposalId,
          acceptedByName: data.acceptedByName,
          acceptedByEmail: data.acceptedByEmail,
          selectedOptions: data.selectedOptions,
          selectedOptionIds: data.selectedOptionIds,
        },
        { clientIp, userAgent },
        client,
      );

      if (!outcome.success) {
        return outcome;
      }

      revalidatePortalPaths(session.projectId, data.portalToken);

      return {
        success: true,
        data: {
          proposalId: outcome.data.proposalId,
          status: outcome.data.status,
          totalMinor: outcome.data.totalMinor,
          currency: outcome.data.currency,
        },
      };
    },
  );
}

/**
 * Executes a client SES contract signature inside a verified project-scoped client portal session (AC-4).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function signContractFromPortalAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<SignContractResult>> {
  const parsed = parsePortalActionInput(portalSignContractSchema, rawInput);
  if (!parsed.ok) {
    return parsed.result;
  }
  const data = parsed.data;

  return await withPortalSessionAction(
    data.portalToken,
    client,
    'Failed to sign contract from portal',
    async (session, { clientIp, userAgent }) => {
      const outcome = await signContractByPortalSession(
        { projectId: session.projectId, clientId: session.clientId },
        {
          contractId: data.contractId,
          signerName: data.signerName,
          signerEmail: data.signerEmail,
          signatureType: data.signatureType,
          signatureData: data.signatureData,
        },
        { clientIp, userAgent },
        client,
      );

      if (outcome.success) {
        revalidatePortalPaths(session.projectId, data.portalToken);
      }

      return outcome;
    },
  );
}

/**
 * Saves questionnaire draft answers inside a verified project-scoped client portal session (AC-4).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function saveQuestionnaireDraftFromPortalAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<SaveQuestionnaireDraftResult>> {
  const parsed = parsePortalActionInput(portalSaveQuestionnaireDraftSchema, rawInput);
  if (!parsed.ok) {
    return parsed.result;
  }
  const data = parsed.data;

  return await withPortalSessionAction(
    data.portalToken,
    client,
    'Failed to save questionnaire draft from portal',
    async (session, { clientIp }) => {
      const outcome = await saveQuestionnaireDraftByPortalSession(
        { projectId: session.projectId, clientId: session.clientId },
        {
          questionnaireId: data.questionnaireId,
          expectedRevision: data.expectedRevision,
          answers: data.answers,
        },
        { clientIp },
        client,
      );

      if (outcome.success) {
        revalidatePortalPaths(session.projectId, data.portalToken);
      }

      return outcome;
    },
  );
}

/**
 * Submits final questionnaire answers inside a verified project-scoped client portal session (AC-4).
 * Registered in `PUBLIC_AUTH_ACTIONS`.
 */
export async function submitQuestionnaireFromPortalAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PublicPortalActionOutcome<SubmitQuestionnaireResult>> {
  const parsed = parsePortalActionInput(portalSubmitQuestionnaireSchema, rawInput);
  if (!parsed.ok) {
    return parsed.result;
  }
  const data = parsed.data;

  return await withPortalSessionAction(
    data.portalToken,
    client,
    'Failed to submit questionnaire from portal',
    async (session, { clientIp, userAgent }) => {
      const outcome = await submitQuestionnaireByPortalSession(
        { projectId: session.projectId, clientId: session.clientId },
        {
          questionnaireId: data.questionnaireId,
          expectedRevision: data.expectedRevision,
          answers: data.answers,
        },
        { clientIp, userAgent },
        client,
      );

      if (outcome.success) {
        revalidatePortalPaths(session.projectId, data.portalToken);
      }

      return outcome;
    },
  );
}
