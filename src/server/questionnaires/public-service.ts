import 'server-only';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
  type QuestionnaireFile,
} from '@/server/db/schema/questionnaires';
import { projects, projectTasks } from '@/server/db/schema/projects';
import { clients } from '@/server/db/schema/clients';
import { consumeQuestionnaireRateLimit } from '@/server/auth/rate-limiter';
import { anonymizeIpSubnet, truncateUserAgent } from '@/server/contracts/ses-engine';
import { audit } from '@/server/audit';
import { recordTimelineEvent } from '@/server/timeline/service';
import { logger } from '@/server/log';
import { generateUuidV7 } from '@/lib/id';
import type { StorageDriver } from '@/server/storage/driver';
import { hashQuestionnaireToken } from './token';
import {
  resolveQuestionnaireServiceAuth,
  type AuthorizedPublicQuestionnaire,
} from './service-auth';
import { validateQuestionnaireAnswers } from './validation';
import { enqueueQuestionnaireSubmittedEmails } from './email-templates';
import { handleDomainTriggerEvent } from '@/server/automations/engine';
import { QuestionnaireForbiddenError } from './errors';
import {
  MAX_QUESTIONNAIRE_FILE_BYTES,
  MalformedUploadError,
  QuestionnaireFileTooLargeError,
  UnsupportedUploadTypeError,
  sanitizeAndStripMetadata,
} from './exif-strip';
import {
  saveQuestionnaireFile,
  readQuestionnaireFile,
  deleteQuestionnaireFile,
  TamperedQuestionnaireFileError,
  QuestionnaireFileNotFoundError,
} from './storage';
import {
  createQuestionnaireFileRecord,
  deleteQuestionnaireFileRecord,
  getQuestionnaireFileById,
} from './repo';
import { saveQuestionnaireDraftSchema, submitQuestionnaireSchema } from './schema';

export const MAX_QUESTIONNAIRE_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MiB aggregate cap

export type PublicQuestionnaireActionResult<T = unknown> =
  | { success: true; data: T }
  | {
      success: false;
      code: string;
      error: string;
      fields?: string[];
      missingFieldIds?: readonly string[];
      serverRevision?: number;
    };

export interface SaveQuestionnaireDraftResult {
  questionnaireId: string;
  status: string;
  draftRevision: number;
  draftSavedAt: string;
  startedAt: string;
}

export interface SubmitQuestionnaireResult {
  questionnaireId: string;
  status: string;
  submittedAt: string;
  submissionCount: number;
  completedTaskCount: number;
}

type TokenResolutionResult =
  | {
      ok: true;
      questionnaire: AuthorizedPublicQuestionnaire;
      tokenHash: string;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    };

function isMatchingQuestionnaireTaskTitle(title: string): boolean {
  const normalized = title.trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized === 'questionnaire' ||
    normalized === 'fragebogen' ||
    /\b(questionnaire|fragebogen)\b/i.test(normalized)
  );
}

export async function checkPublicRateLimit(
  clientIp: string,
  kind: 'general' | 'upload',
  client: DbClient,
): Promise<
  { allowed: true } | { allowed: false; statusCode: number; code: string; error: string }
> {
  try {
    const rateCheck = await consumeQuestionnaireRateLimit(clientIp, kind, client);
    if (!rateCheck.allowed) {
      return {
        allowed: false,
        statusCode: 429,
        code: 'RATE_LIMITED',
        error: 'Too Many Requests',
      };
    }
    return { allowed: true };
  } catch (rateErr) {
    logger.warn(
      {
        kind,
        error: rateErr instanceof Error ? rateErr.message : 'unknown',
      },
      'Questionnaire rate limit check failed; failing closed',
    );
    return {
      allowed: false,
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Service temporarily unavailable',
    };
  }
}

export async function resolvePublicTokenSession(
  rawToken: string,
  mode: 'read' | 'mutate',
  dbClient: DbClient,
  now: Date = new Date(),
): Promise<TokenResolutionResult> {
  const trimmedToken = rawToken.trim();
  if (!trimmedToken || trimmedToken.length > 256) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      error: 'Questionnaire not found',
    };
  }

  const tokenHash = hashQuestionnaireToken(trimmedToken);

  try {
    const authResult = await resolveQuestionnaireServiceAuth(
      { tokenSession: { tokenHash, client: dbClient } },
      dbClient,
    );
    const q = (authResult as { kind: 'token'; questionnaire: AuthorizedPublicQuestionnaire })
      .questionnaire;
    if (mode === 'mutate') {
      if (q.status === 'completed') {
        return {
          ok: false,
          statusCode: 409,
          code: 'ALREADY_COMPLETED',
          error: 'Questionnaire has already been submitted',
        };
      }
      if (q.status !== 'sent' && q.status !== 'in_progress') {
        return {
          ok: false,
          statusCode: 403,
          code: 'INVALID_STATUS',
          error: `Questionnaire is not open for edits in '${q.status}' status`,
        };
      }
    }

    return { ok: true, questionnaire: q, tokenHash };
  } catch (err) {
    if (!(err instanceof QuestionnaireForbiddenError)) {
      throw err;
    }

    const [row] = await dbClient
      .select({
        status: questionnaires.status,
        validUntil: questionnaires.validUntil,
        tokenRevokedAt: questionnaires.tokenRevokedAt,
      })
      .from(questionnaires)
      .where(eq(questionnaires.tokenHash, tokenHash))
      .limit(1);

    if (!row) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        error: 'Questionnaire not found',
      };
    }

    if (row.tokenRevokedAt !== null) {
      return {
        ok: false,
        statusCode: 403,
        code: 'REVOKED',
        error: 'Questionnaire access link has been revoked',
      };
    }

    if (row.status === 'expired' || (row.validUntil && row.validUntil.getTime() <= now.getTime())) {
      return {
        ok: false,
        statusCode: 403,
        code: 'EXPIRED',
        error: 'Questionnaire access link has expired',
      };
    }

    return {
      ok: false,
      statusCode: 403,
      code: 'INVALID_STATUS',
      error: `Questionnaire is not accessible in '${row.status}' status`,
    };
  }
}

type PortalResolutionResult =
  | {
      ok: true;
      questionnaire: AuthorizedPublicQuestionnaire;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    };

export async function resolvePortalQuestionnaireSession(
  portalSession: { projectId: string; clientId: string },
  questionnaireId: string,
  mode: 'read' | 'mutate',
  dbClient: DbClient,
  now: Date = new Date(),
): Promise<PortalResolutionResult> {
  try {
    const authResult = await resolveQuestionnaireServiceAuth(
      {
        portalSession: {
          projectId: portalSession.projectId,
          clientId: portalSession.clientId,
          questionnaireId,
          client: dbClient,
        },
      },
      dbClient,
    );

    const q = (
      authResult as {
        kind: 'portalSession';
        projectId: string;
        clientId: string;
        questionnaire?: AuthorizedPublicQuestionnaire;
      }
    ).questionnaire;

    if (!q) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        error: 'Questionnaire not found',
      };
    }

    if (mode === 'mutate') {
      if (q.status === 'completed') {
        return {
          ok: false,
          statusCode: 409,
          code: 'ALREADY_COMPLETED',
          error: 'Questionnaire has already been submitted',
        };
      }
      if (q.status === 'expired' || (q.validUntil && q.validUntil.getTime() <= now.getTime())) {
        return {
          ok: false,
          statusCode: 403,
          code: 'EXPIRED',
          error: 'Questionnaire access link has expired',
        };
      }
      if (q.status !== 'sent' && q.status !== 'in_progress') {
        return {
          ok: false,
          statusCode: 403,
          code: 'INVALID_STATUS',
          error: `Questionnaire is not open for edits in '${q.status}' status`,
        };
      }
    }

    return { ok: true, questionnaire: q };
  } catch (err) {
    if (!(err instanceof QuestionnaireForbiddenError)) {
      throw err;
    }

    const [row] = await dbClient
      .select({ id: questionnaires.id })
      .from(questionnaires)
      .where(eq(questionnaires.id, questionnaireId))
      .limit(1);

    if (!row) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        error: 'Questionnaire not found',
      };
    }

    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN',
    };
  }
}

async function executeSaveQuestionnaireDraft(
  resolveTarget: (
    tx: DbClient,
    now: Date,
  ) => Promise<TokenResolutionResult | PortalResolutionResult>,
  data: { expectedRevision: number; answers: unknown },
  actorType: 'token' | 'client',
  context: { clientIp: string },
  explicitClient: DbClient,
): Promise<PublicQuestionnaireActionResult<SaveQuestionnaireDraftResult>> {
  const rateCheck = await checkPublicRateLimit(context.clientIp, 'general', explicitClient);
  if (!rateCheck.allowed) {
    return {
      success: false,
      code: rateCheck.code,
      error: rateCheck.error,
    };
  }

  const now = new Date();

  return await explicitClient.transaction(async (tx) => {
    const resolved = await resolveTarget(tx, now);
    if (!resolved.ok) {
      return {
        success: false,
        code: resolved.code,
        error: resolved.error,
      };
    }

    const q = resolved.questionnaire;

    const ownedFiles = await tx
      .select({ id: questionnaireFiles.id })
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, q.id));
    const validFileIds = new Set(ownedFiles.map((f) => f.id));

    const validation = validateQuestionnaireAnswers(q.schemaSnapshot, data.answers, 'draft', {
      validFileIds,
    });
    if (!validation.valid) {
      return {
        success: false,
        code: 'VALIDATION_FAILED',
        error: validation.error.message,
        fields: validation.issues.map((i) => i.fieldId),
      };
    }

    const [responseRow] = await tx
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, q.id))
      .limit(1);

    if (!responseRow) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Questionnaire response state not found',
      };
    }

    if (responseRow.draftRevision !== data.expectedRevision) {
      return {
        success: false,
        code: 'CONFLICT',
        error: 'Draft has been modified by a newer revision',
        serverRevision: responseRow.draftRevision,
      };
    }

    const nextRevision = data.expectedRevision + 1;
    const [updatedResp] = await tx
      .update(questionnaireResponses)
      .set({
        draftAnswers: structuredClone(validation.answers),
        draftRevision: nextRevision,
        draftSavedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(questionnaireResponses.questionnaireId, q.id),
          eq(questionnaireResponses.draftRevision, data.expectedRevision),
        ),
      )
      .returning({
        draftRevision: questionnaireResponses.draftRevision,
        draftSavedAt: questionnaireResponses.draftSavedAt,
      });

    if (!updatedResp) {
      const [latestResp] = await tx
        .select({ draftRevision: questionnaireResponses.draftRevision })
        .from(questionnaireResponses)
        .where(eq(questionnaireResponses.questionnaireId, q.id))
        .limit(1);
      return {
        success: false,
        code: 'CONFLICT',
        error: 'Draft has been modified by a newer revision',
        serverRevision: latestResp?.draftRevision ?? responseRow.draftRevision,
      };
    }

    const [existingMeta] = await tx
      .select({ startedAt: questionnaires.startedAt })
      .from(questionnaires)
      .where(eq(questionnaires.id, q.id))
      .limit(1);

    const startedAt = existingMeta?.startedAt ?? now;
    await tx
      .update(questionnaires)
      .set({
        status: 'in_progress',
        startedAt,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, q.id));

    await audit(
      {
        actorType,
        actorId: null,
        action: 'questionnaire.autosaved',
        targetType: 'questionnaire',
        targetId: q.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: q.id,
          project_id: q.projectId,
          client_id: q.clientId,
          draft_revision: updatedResp.draftRevision,
          answered_field_count: Object.keys(validation.answers).length,
        },
      },
      tx,
    );

    logger.info(
      {
        questionnaireId: q.id,
        draftRevision: updatedResp.draftRevision,
      },
      'Questionnaire draft autosaved',
    );

    return {
      success: true,
      data: {
        questionnaireId: q.id,
        status: 'in_progress',
        draftRevision: updatedResp.draftRevision,
        draftSavedAt: now.toISOString(),
        startedAt: startedAt.toISOString(),
      },
    };
  });
}

/**
 * Public cookieless draft autosave service (TASK-0081 / AC-1, AC-6).
 * Enforces 30 req/min general IP rate limit, token verification via `service-auth`,
 * prototype-pollution-safe partial validation, optimistic `draft_revision` concurrency guard,
 * and `'sent'` -> `'in_progress'` transition with `started_at` capture.
 */
export async function saveQuestionnaireDraftByToken(
  rawInput: unknown,
  context: { clientIp: string },
  explicitClient: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SaveQuestionnaireDraftResult>> {
  const parsed = saveQuestionnaireDraftSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }
  const data = parsed.data;

  return await executeSaveQuestionnaireDraft(
    (tx, now) => resolvePublicTokenSession(data.token, 'mutate', tx, now),
    { expectedRevision: data.expectedRevision, answers: data.answers },
    'token',
    context,
    explicitClient,
  );
}

/**
 * Portal-session draft autosave service (TASK-0109 / ADR-0022 §3 / AC-4).
 * Strictly enforces `(projectId, clientId)` ownership via `resolveQuestionnaireServiceAuth`.
 */
export async function saveQuestionnaireDraftByPortalSession(
  portalSession: { projectId: string; clientId: string },
  input: {
    questionnaireId: string;
    expectedRevision: number;
    answers: unknown;
  },
  context: { clientIp: string },
  explicitClient: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SaveQuestionnaireDraftResult>> {
  return await executeSaveQuestionnaireDraft(
    (tx, now) =>
      resolvePortalQuestionnaireSession(portalSession, input.questionnaireId, 'mutate', tx, now),
    { expectedRevision: input.expectedRevision, answers: input.answers },
    'client',
    context,
    explicitClient,
  );
}

async function executeSubmitQuestionnaire(
  resolveTarget: (
    tx: DbClient,
    now: Date,
  ) => Promise<TokenResolutionResult | PortalResolutionResult>,
  data: { expectedRevision: number; answers: unknown },
  actorType: 'token' | 'client',
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient,
): Promise<PublicQuestionnaireActionResult<SubmitQuestionnaireResult>> {
  const rateCheck = await checkPublicRateLimit(context.clientIp, 'general', explicitClient);
  if (!rateCheck.allowed) {
    return {
      success: false,
      code: rateCheck.code,
      error: rateCheck.error,
    };
  }

  const now = new Date();
  const anonymizedIp = anonymizeIpSubnet(context.clientIp);
  const truncatedUa = truncateUserAgent(context.userAgent, 255);

  return await explicitClient.transaction(
    async (tx) => {
      const resolved = await resolveTarget(tx, now);
      if (!resolved.ok) {
        return {
          success: false,
          code: resolved.code,
          error: resolved.error,
        };
      }

      const q = resolved.questionnaire;

      const ownedFiles = await tx
        .select({ id: questionnaireFiles.id })
        .from(questionnaireFiles)
        .where(eq(questionnaireFiles.questionnaireId, q.id));
      const validFileIds = new Set(ownedFiles.map((f) => f.id));

      const validation = validateQuestionnaireAnswers(q.schemaSnapshot, data.answers, 'submit', {
        validFileIds,
      });
      if (!validation.valid) {
        return {
          success: false,
          code: 'VALIDATION_FAILED',
          error: validation.error.message,
          fields: validation.issues.map((i) => i.fieldId),
          missingFieldIds: validation.missingFieldIds,
        };
      }

      const [responseRow] = await tx
        .select()
        .from(questionnaireResponses)
        .where(eq(questionnaireResponses.questionnaireId, q.id))
        .limit(1);

      if (!responseRow) {
        return {
          success: false,
          code: 'NOT_FOUND',
          error: 'Questionnaire response state not found',
        };
      }

      if (responseRow.draftRevision !== data.expectedRevision) {
        return {
          success: false,
          code: 'CONFLICT',
          error: 'Draft has been modified by a newer revision',
          serverRevision: responseRow.draftRevision,
        };
      }

      const nextRevision = data.expectedRevision + 1;
      const nextSubmissionCount = responseRow.submissionCount + 1;
      const frozenSnapshot = structuredClone(validation.answers);

      const [updatedResp] = await tx
        .update(questionnaireResponses)
        .set({
          draftAnswers: structuredClone(validation.answers),
          draftRevision: nextRevision,
          draftSavedAt: now,
          submittedAnswers: frozenSnapshot,
          submissionCount: nextSubmissionCount,
          submitterIpAnonymized: anonymizedIp,
          submitterUserAgent: truncatedUa,
          updatedAt: now,
        })
        .where(
          and(
            eq(questionnaireResponses.questionnaireId, q.id),
            eq(questionnaireResponses.draftRevision, data.expectedRevision),
          ),
        )
        .returning({
          submissionCount: questionnaireResponses.submissionCount,
        });

      if (!updatedResp) {
        const [latestResp] = await tx
          .select({ draftRevision: questionnaireResponses.draftRevision })
          .from(questionnaireResponses)
          .where(eq(questionnaireResponses.questionnaireId, q.id))
          .limit(1);
        return {
          success: false,
          code: 'CONFLICT',
          error: 'Draft has been modified by a newer revision',
          serverRevision: latestResp?.draftRevision ?? responseRow.draftRevision,
        };
      }

      const [existingMeta] = await tx
        .select({
          startedAt: questionnaires.startedAt,
          templateId: questionnaires.templateId,
        })
        .from(questionnaires)
        .where(eq(questionnaires.id, q.id))
        .limit(1);

      await tx
        .update(questionnaires)
        .set({
          status: 'completed',
          startedAt: existingMeta?.startedAt ?? now,
          submittedAt: now,
          updatedAt: now,
        })
        .where(eq(questionnaires.id, q.id));

      await tx
        .update(projects)
        .set({
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(projects.id, q.projectId));

      await tx
        .update(clients)
        .set({
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(clients.id, q.clientId));

      const incompleteTasks = await tx
        .select({
          id: projectTasks.id,
          title: projectTasks.title,
        })
        .from(projectTasks)
        .where(and(eq(projectTasks.projectId, q.projectId), eq(projectTasks.isCompleted, false)));

      const matchingTaskIds = incompleteTasks
        .filter((t) => isMatchingQuestionnaireTaskTitle(t.title))
        .map((t) => t.id);

      if (matchingTaskIds.length > 0) {
        await tx
          .update(projectTasks)
          .set({
            isCompleted: true,
            completedAt: now,
            updatedAt: now,
          })
          .where(inArray(projectTasks.id, matchingTaskIds));
      }

      await recordTimelineEvent(tx, {
        clientId: q.clientId,
        type: 'questionnaire.submitted',
        occurredAt: now,
        actorType,
        actorId: null,
        subjectType: 'questionnaire',
        subjectId: q.id,
        data: {
          questionnaire_id: q.id,
        },
      });

      await audit(
        {
          actorType,
          actorId: null,
          action: 'questionnaire.submitted',
          targetType: 'questionnaire',
          targetId: q.id,
          outcome: 'success',
          metadata: {
            questionnaire_id: q.id,
            project_id: q.projectId,
            client_id: q.clientId,
            submission_count: updatedResp.submissionCount,
            answered_field_count: Object.keys(validation.answers).length,
          },
        },
        tx,
      );

      await enqueueQuestionnaireSubmittedEmails(q.id, tx);

      await handleDomainTriggerEvent(tx, {
        type: 'questionnaire_completed',
        projectId: q.projectId,
        questionnaireId: q.id,
        questionnaireStatus: 'completed',
        questionnaireTemplateId: existingMeta?.templateId ?? null,
        occurredAt: now,
      });

      logger.info(
        {
          questionnaireId: q.id,
          submissionCount: updatedResp.submissionCount,
        },
        'Questionnaire submitted by client',
      );

      return {
        success: true,
        data: {
          questionnaireId: q.id,
          status: 'completed',
          submittedAt: now.toISOString(),
          submissionCount: updatedResp.submissionCount,
          completedTaskCount: matchingTaskIds.length,
        },
      };
    },
    { isolationLevel: 'serializable' },
  );
}

/**
 * Public cookieless final submission service (TASK-0081 / AC-2, AC-6).
 * Executes inside a `serializable` transaction: enforces rate limit, validates all required fields,
 * freezes `submitted_answers`, locks status to `'completed'`, records anonymized IP (`/24`/`/48`) and
 * truncated User-Agent, updates project/client activity, completes matching `"Questionnaire"` tasks,
 * fires timeline & audit events, and queues zero-PII client & owner outbox emails.
 */
export async function submitQuestionnaireByToken(
  rawInput: unknown,
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SubmitQuestionnaireResult>> {
  const parsed = submitQuestionnaireSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }
  const data = parsed.data;

  return await executeSubmitQuestionnaire(
    (tx, now) => resolvePublicTokenSession(data.token, 'mutate', tx, now),
    { expectedRevision: data.expectedRevision, answers: data.answers },
    'token',
    context,
    explicitClient,
  );
}

/**
 * Portal-session final submission service (TASK-0109 / ADR-0022 §3 / AC-4).
 * Strictly enforces `(projectId, clientId)` ownership via `resolveQuestionnaireServiceAuth`.
 */
export async function submitQuestionnaireByPortalSession(
  portalSession: { projectId: string; clientId: string },
  input: {
    questionnaireId: string;
    expectedRevision: number;
    answers: unknown;
  },
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient = defaultDb,
): Promise<PublicQuestionnaireActionResult<SubmitQuestionnaireResult>> {
  return await executeSubmitQuestionnaire(
    (tx, now) =>
      resolvePortalQuestionnaireSession(portalSession, input.questionnaireId, 'mutate', tx, now),
    { expectedRevision: input.expectedRevision, answers: input.answers },
    'client',
    context,
    explicitClient,
  );
}

function sanitizeOriginalFilename(rawName: string | undefined, fallbackExt: string): string {
  const base = path.posix.basename((rawName ?? '').replaceAll('\\', '/'));
  const cleaned = base
    .replaceAll(/[\x00-\x1F\x7F<>:"/\\|?*]+/g, '_')
    .trim()
    .slice(0, 200);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `upload${fallbackExt}`;
  }
  return cleaned;
}

export type PublicFileUploadOutcome =
  | {
      ok: true;
      file: {
        id: string;
        questionnaireId: string;
        fieldId: string;
        originalFilename: string;
        mimeType: string;
        byteSize: number;
        sha256: string;
        exifStripped: boolean;
        createdAt: string;
      };
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    };

async function lockAndVerifyEditableQuestionnaire(
  tx: DbClient,
  questionnaireId: string,
  authCheck:
    | { kind: 'token'; expectedTokenHash: string }
    | { kind: 'portalSession'; projectId: string; clientId: string },
  now: Date = new Date(),
): Promise<
  | { ok: true; questionnaireId: string }
  | { ok: false; statusCode: number; code: string; error: string }
> {
  const [lockedQ] = await tx
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      status: questionnaires.status,
      tokenRevokedAt: questionnaires.tokenRevokedAt,
      validUntil: questionnaires.validUntil,
      tokenHash: questionnaires.tokenHash,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, questionnaireId))
    .for('update')
    .limit(1);

  if (!lockedQ) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      error: 'Questionnaire not found',
    };
  }

  if (authCheck.kind === 'token') {
    if (lockedQ.tokenRevokedAt !== null || lockedQ.tokenHash !== authCheck.expectedTokenHash) {
      return {
        ok: false,
        statusCode: 403,
        code: 'REVOKED',
        error: 'Questionnaire access link has been revoked',
      };
    }
  } else if (lockedQ.projectId !== authCheck.projectId || lockedQ.clientId !== authCheck.clientId) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden',
    };
  }

  if (lockedQ.status === 'completed') {
    return {
      ok: false,
      statusCode: 409,
      code: 'ALREADY_COMPLETED',
      error: 'Questionnaire has already been submitted',
    };
  }

  if (lockedQ.status !== 'sent' && lockedQ.status !== 'in_progress') {
    return {
      ok: false,
      statusCode: 403,
      code: 'INVALID_STATUS',
      error: `Questionnaire is not open for edits in '${lockedQ.status}' status`,
    };
  }

  if (lockedQ.validUntil && lockedQ.validUntil.getTime() <= now.getTime()) {
    return {
      ok: false,
      statusCode: 403,
      code: 'EXPIRED',
      error: 'Questionnaire access link has expired',
    };
  }

  return { ok: true, questionnaireId: lockedQ.id };
}

async function executeUploadQuestionnaireFile(params: {
  questionnaire: AuthorizedPublicQuestionnaire;
  lockAuth:
    | { kind: 'token'; expectedTokenHash: string }
    | { kind: 'portalSession'; projectId: string; clientId: string };
  fieldId: string;
  filename?: string;
  rawBuffer: Buffer;
  client: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileUploadOutcome> {
  const q = params.questionnaire;
  const trimmedFieldId = params.fieldId.trim();
  const field = q.schemaSnapshot.fields.find(
    (f): f is Extract<(typeof q.schemaSnapshot.fields)[number], { type: 'file_upload' }> =>
      f.id === trimmedFieldId && f.type === 'file_upload',
  );

  if (!field) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_FIELD',
      error: 'Target field is not a valid file_upload field on this questionnaire',
    };
  }

  if (params.rawBuffer.byteLength <= 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_FILE',
      error: 'Uploaded file cannot be empty',
    };
  }

  const maxFieldBytes = Math.min(field.maxFileSizeMb * 1024 * 1024, MAX_QUESTIONNAIRE_FILE_BYTES);
  if (params.rawBuffer.byteLength > maxFieldBytes) {
    return {
      ok: false,
      statusCode: 413,
      code: 'FILE_TOO_LARGE',
      error: `Uploaded file exceeds field maximum of ${String(field.maxFileSizeMb)} MiB`,
    };
  }

  let sanitized;
  try {
    sanitized = sanitizeAndStripMetadata(params.rawBuffer, maxFieldBytes, field.allowedMimeTypes);
  } catch (err) {
    if (err instanceof UnsupportedUploadTypeError || err instanceof MalformedUploadError) {
      return {
        ok: false,
        statusCode: 400,
        code: err.code,
        error: err.message,
      };
    }
    const statusCode = err instanceof QuestionnaireFileTooLargeError ? 413 : 400;
    return {
      ok: false,
      statusCode,
      code: 'UPLOAD_VALIDATION_ERROR',
      error: err instanceof Error ? err.message : 'Invalid file upload',
    };
  }

  const fileId = generateUuidV7();
  const originalFilename = sanitizeOriginalFilename(params.filename, sanitized.extension);

  return await params.client.transaction(async (tx): Promise<PublicFileUploadOutcome> => {
    const lockCheck = await lockAndVerifyEditableQuestionnaire(tx, q.id, params.lockAuth);
    if (!lockCheck.ok) {
      return {
        ok: false,
        statusCode: lockCheck.statusCode,
        code: lockCheck.code,
        error: lockCheck.error,
      };
    }

    const txExisting = await tx
      .select({
        fieldId: questionnaireFiles.fieldId,
        byteSize: questionnaireFiles.byteSize,
      })
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, q.id));

    const txFieldCount = txExisting.filter((f) => f.fieldId === field.id).length;
    if (txFieldCount >= field.maxFiles) {
      return {
        ok: false,
        statusCode: 400,
        code: 'MAX_FILES_EXCEEDED',
        error: `Maximum file count (${String(field.maxFiles)}) reached for this field`,
      };
    }

    const txTotalBytes = txExisting.reduce((acc, f) => acc + f.byteSize, 0);
    if (txTotalBytes + sanitized.byteSize > MAX_QUESTIONNAIRE_TOTAL_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        code: 'QUOTA_EXCEEDED',
        error: 'Questionnaire total storage limit (50 MiB) exceeded',
      };
    }

    const saved = await saveQuestionnaireFile({
      questionnaireId: q.id,
      fileId,
      rawBuffer: sanitized.sanitizedBuffer,
      allowedMimeTypes: field.allowedMimeTypes,
      maxFileSizeBytes: maxFieldBytes,
      driver: params.driver,
      storageDir: params.storageDir,
    });

    try {
      const repoAuth =
        params.lockAuth.kind === 'token'
          ? {
              tokenSession: {
                tokenHash: params.lockAuth.expectedTokenHash,
                questionnaireId: q.id,
                client: tx,
              },
            }
          : {
              portalSession: {
                projectId: params.lockAuth.projectId,
                clientId: params.lockAuth.clientId,
                questionnaireId: q.id,
                client: tx,
              },
            };

      const created = await createQuestionnaireFileRecord(
        {
          id: fileId,
          questionnaireId: q.id,
          clientId: q.clientId,
          fieldId: field.id,
          originalFilename,
          mimeType: saved.mimeType,
          byteSize: saved.byteSize,
          sha256: saved.sha256,
          storageKey: saved.storageKey,
          exifStripped: saved.exifStripped,
        },
        repoAuth,
        tx,
      );

      return {
        ok: true,
        file: {
          id: created.id,
          questionnaireId: created.questionnaireId,
          fieldId: created.fieldId,
          originalFilename: created.originalFilename,
          mimeType: created.mimeType,
          byteSize: created.byteSize,
          sha256: created.sha256,
          exifStripped: created.exifStripped,
          createdAt: created.createdAt.toISOString(),
        },
      };
    } catch (err) {
      await deleteQuestionnaireFile(saved.storageKey, {
        driver: params.driver,
        storageDir: params.storageDir,
      }).catch(() => undefined);
      throw err;
    }
  });
}

/**
 * Handles public token-authenticated multipart file upload (TASK-0081 / AC-4, AC-6).
 */
export async function uploadPublicQuestionnaireFile(params: {
  token: string;
  fieldId: string;
  filename?: string;
  rawBuffer: Buffer;
  clientIp: string;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
  skipRateLimit?: boolean;
  preResolved?: {
    questionnaire: AuthorizedPublicQuestionnaire;
    tokenHash: string;
  };
}): Promise<PublicFileUploadOutcome> {
  const dbClient = params.client ?? defaultDb;

  if (!params.skipRateLimit) {
    const rateCheck = await checkPublicRateLimit(params.clientIp, 'upload', dbClient);
    if (!rateCheck.allowed) {
      return {
        ok: false,
        statusCode: rateCheck.statusCode,
        code: rateCheck.code,
        error: rateCheck.error,
      };
    }
  }

  const resolved = params.preResolved
    ? { ok: true as const, ...params.preResolved }
    : await resolvePublicTokenSession(params.token, 'mutate', dbClient);
  if (!resolved.ok) {
    return {
      ok: false,
      statusCode: resolved.statusCode,
      code: resolved.code,
      error: resolved.error,
    };
  }

  return await executeUploadQuestionnaireFile({
    questionnaire: resolved.questionnaire,
    lockAuth: { kind: 'token', expectedTokenHash: resolved.tokenHash },
    fieldId: params.fieldId,
    filename: params.filename,
    rawBuffer: params.rawBuffer,
    client: dbClient,
    driver: params.driver,
    storageDir: params.storageDir,
  });
}

/**
 * Handles portal-session-authenticated multipart file upload (TASK-0114 / AC-1, AC-3).
 */
export async function uploadPortalQuestionnaireFile(params: {
  portalSession: { projectId: string; clientId: string };
  questionnaire: AuthorizedPublicQuestionnaire;
  fieldId: string;
  filename?: string;
  rawBuffer: Buffer;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileUploadOutcome> {
  return await executeUploadQuestionnaireFile({
    questionnaire: params.questionnaire,
    lockAuth: {
      kind: 'portalSession',
      projectId: params.portalSession.projectId,
      clientId: params.portalSession.clientId,
    },
    fieldId: params.fieldId,
    filename: params.filename,
    rawBuffer: params.rawBuffer,
    client: params.client ?? defaultDb,
    driver: params.driver,
    storageDir: params.storageDir,
  });
}

export type PublicFileDownloadOutcome =
  | {
      ok: true;
      file: QuestionnaireFile;
      buffer: Buffer;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    };

async function readVerifiedQuestionnaireFileRecord(
  fileRecord: QuestionnaireFile,
  driver?: StorageDriver,
  storageDir?: string,
): Promise<PublicFileDownloadOutcome> {
  try {
    const buffer = await readQuestionnaireFile(fileRecord.storageKey, fileRecord.sha256, {
      driver,
      storageDir,
    });
    return { ok: true, file: fileRecord, buffer };
  } catch (err) {
    if (err instanceof TamperedQuestionnaireFileError) {
      return {
        ok: false,
        statusCode: 500,
        code: 'TAMPERED_QUESTIONNAIRE_FILE',
        error: 'File integrity verification failed',
      };
    }
    if (err instanceof QuestionnaireFileNotFoundError) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        error: 'File not found in storage',
      };
    }
    throw err;
  }
}

/**
 * Downloads a SHA-256-verified uploaded file via public questionnaire token (TASK-0081 / AC-4, AC-6).
 */
export async function downloadPublicQuestionnaireFile(params: {
  token: string;
  fileId: string;
  clientIp: string;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileDownloadOutcome> {
  const dbClient = params.client ?? defaultDb;

  const rateCheck = await checkPublicRateLimit(params.clientIp, 'general', dbClient);
  if (!rateCheck.allowed) {
    return {
      ok: false,
      statusCode: rateCheck.statusCode,
      code: rateCheck.code,
      error: rateCheck.error,
    };
  }

  const resolved = await resolvePublicTokenSession(params.token, 'read', dbClient);
  if (!resolved.ok) {
    return {
      ok: false,
      statusCode: resolved.statusCode,
      code: resolved.code,
      error: resolved.error,
    };
  }

  let fileRecord: QuestionnaireFile;
  try {
    fileRecord = await getQuestionnaireFileById(
      params.fileId,
      {
        tokenSession: {
          tokenHash: resolved.tokenHash,
          questionnaireId: resolved.questionnaire.id,
          client: dbClient,
        },
      },
      dbClient,
    );
  } catch (err) {
    if (err instanceof QuestionnaireForbiddenError) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden',
      };
    }
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      error: 'File not found',
    };
  }

  return await readVerifiedQuestionnaireFileRecord(fileRecord, params.driver, params.storageDir);
}

/**
 * Downloads a SHA-256-verified uploaded file via verified portal session (TASK-0114 / AC-1, AC-3).
 */
export async function downloadPortalQuestionnaireFile(params: {
  portalSession: { projectId: string; clientId: string };
  questionnaireId: string;
  fileId: string;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileDownloadOutcome> {
  const dbClient = params.client ?? defaultDb;

  const resolved = await resolvePortalQuestionnaireSession(
    params.portalSession,
    params.questionnaireId,
    'read',
    dbClient,
  );
  if (!resolved.ok) {
    return {
      ok: false,
      statusCode: resolved.statusCode,
      code: resolved.code,
      error: resolved.error,
    };
  }

  let fileRecord: QuestionnaireFile;
  try {
    fileRecord = await getQuestionnaireFileById(
      params.fileId,
      {
        portalSession: {
          projectId: params.portalSession.projectId,
          clientId: params.portalSession.clientId,
          questionnaireId: resolved.questionnaire.id,
          client: dbClient,
        },
      },
      dbClient,
    );
  } catch (err) {
    if (err instanceof QuestionnaireForbiddenError) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden',
      };
    }
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      error: 'File not found',
    };
  }

  if (fileRecord.questionnaireId !== resolved.questionnaire.id) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      error: 'File not found',
    };
  }

  return await readVerifiedQuestionnaireFileRecord(fileRecord, params.driver, params.storageDir);
}

export type PublicFileDeleteOutcome =
  | {
      ok: true;
      deletedFileId: string;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    };

async function executeDeleteQuestionnaireFile(params: {
  questionnaireId: string;
  fileId: string;
  lockAuth:
    | { kind: 'token'; expectedTokenHash: string }
    | { kind: 'portalSession'; projectId: string; clientId: string };
  client: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileDeleteOutcome> {
  const txOutcome = await params.client.transaction(
    async (
      tx,
    ): Promise<
      | { ok: true; deleted: QuestionnaireFile }
      | { ok: false; statusCode: number; code: string; error: string }
    > => {
      const lockCheck = await lockAndVerifyEditableQuestionnaire(
        tx,
        params.questionnaireId,
        params.lockAuth,
      );
      if (!lockCheck.ok) {
        return {
          ok: false,
          statusCode: lockCheck.statusCode,
          code: lockCheck.code,
          error: lockCheck.error,
        };
      }

      const repoAuth =
        params.lockAuth.kind === 'token'
          ? {
              tokenSession: {
                tokenHash: params.lockAuth.expectedTokenHash,
                questionnaireId: lockCheck.questionnaireId,
                client: tx,
              },
            }
          : {
              portalSession: {
                projectId: params.lockAuth.projectId,
                clientId: params.lockAuth.clientId,
                questionnaireId: lockCheck.questionnaireId,
                client: tx,
              },
            };

      try {
        const existingFile = await getQuestionnaireFileById(params.fileId, repoAuth, tx);
        if (existingFile.questionnaireId !== lockCheck.questionnaireId) {
          return {
            ok: false,
            statusCode: 404,
            code: 'NOT_FOUND',
            error: 'File not found',
          };
        }

        const deleted = await deleteQuestionnaireFileRecord(params.fileId, repoAuth, tx);
        return { ok: true, deleted };
      } catch (err) {
        if (err instanceof QuestionnaireForbiddenError) {
          return {
            ok: false,
            statusCode: 403,
            code: 'FORBIDDEN',
            error: 'Forbidden',
          };
        }
        return {
          ok: false,
          statusCode: 404,
          code: 'NOT_FOUND',
          error: 'File not found',
        };
      }
    },
  );

  if (!txOutcome.ok) {
    return {
      ok: false,
      statusCode: txOutcome.statusCode,
      code: txOutcome.code,
      error: txOutcome.error,
    };
  }

  await deleteQuestionnaireFile(txOutcome.deleted.storageKey, {
    driver: params.driver,
    storageDir: params.storageDir,
  });

  return { ok: true, deletedFileId: txOutcome.deleted.id };
}

/**
 * Deletes an uploaded questionnaire file via active non-completed token (TASK-0081 / AC-4, AC-6).
 */
export async function deletePublicQuestionnaireFile(params: {
  token: string;
  fileId: string;
  clientIp: string;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileDeleteOutcome> {
  const dbClient = params.client ?? defaultDb;

  const rateCheck = await checkPublicRateLimit(params.clientIp, 'general', dbClient);
  if (!rateCheck.allowed) {
    return {
      ok: false,
      statusCode: rateCheck.statusCode,
      code: rateCheck.code,
      error: rateCheck.error,
    };
  }

  const resolved = await resolvePublicTokenSession(params.token, 'mutate', dbClient);
  if (!resolved.ok) {
    return {
      ok: false,
      statusCode: resolved.statusCode,
      code: resolved.code,
      error: resolved.error,
    };
  }

  return await executeDeleteQuestionnaireFile({
    questionnaireId: resolved.questionnaire.id,
    fileId: params.fileId,
    lockAuth: { kind: 'token', expectedTokenHash: resolved.tokenHash },
    client: dbClient,
    driver: params.driver,
    storageDir: params.storageDir,
  });
}

/**
 * Deletes an uploaded questionnaire file via verified portal session (TASK-0114 / AC-1, AC-3).
 */
export async function deletePortalQuestionnaireFile(params: {
  portalSession: { projectId: string; clientId: string };
  questionnaireId: string;
  fileId: string;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}): Promise<PublicFileDeleteOutcome> {
  const dbClient = params.client ?? defaultDb;

  const resolved = await resolvePortalQuestionnaireSession(
    params.portalSession,
    params.questionnaireId,
    'mutate',
    dbClient,
  );
  if (!resolved.ok) {
    return {
      ok: false,
      statusCode: resolved.statusCode,
      code: resolved.code,
      error: resolved.error,
    };
  }

  return await executeDeleteQuestionnaireFile({
    questionnaireId: resolved.questionnaire.id,
    fileId: params.fileId,
    lockAuth: {
      kind: 'portalSession',
      projectId: params.portalSession.projectId,
      clientId: params.portalSession.clientId,
    },
    client: dbClient,
    driver: params.driver,
    storageDir: params.storageDir,
  });
}

/**
 * Formats a safe `Content-Disposition: attachment` header with ASCII fallback and RFC 5987 UTF-8 encoding.
 */
export function buildAttachmentContentDisposition(filename: string): string {
  const cleanName = filename.replaceAll(/[\r\n\x00"\\;]+/g, '_').trim() || 'download';
  const asciiFallback = cleanName.replaceAll(/[^\x20-\x7E]+/g, '_') || 'download';
  const encodedUtf8 = encodeURIComponent(cleanName);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}
