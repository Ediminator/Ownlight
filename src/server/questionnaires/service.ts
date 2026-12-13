import 'server-only';
import { eq } from 'drizzle-orm';
import { type DbClient } from '@/server/db/client';
import { questionnaires, type Questionnaire } from '@/server/db/schema/questionnaires';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import { recordTimelineEvent } from '@/server/timeline/service';
import { questionnaireFormSchema, type QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import { computeSchemaSha256 } from './validation';
import {
  generateQuestionnaireToken,
  hashQuestionnaireToken,
  encryptQuestionnaireToken,
  decryptQuestionnaireToken,
} from './token';
import { enqueueQuestionnaireEmail } from './email-templates';
import { createQuestionnaireDraft, updateQuestionnaireDraft, archiveQuestionnaire } from './repo';
import {
  QuestionnaireNotFoundError,
  QuestionnaireStateTransitionError,
  QuestionnaireExpiredError,
  QuestionnaireReminderRateLimitError,
} from './errors';
import {
  createQuestionnaireActionSchema,
  updateQuestionnaireActionSchema,
  sendQuestionnaireSchema,
  questionnaireIdActionSchema,
  type CreateQuestionnaireActionInput,
  type UpdateQuestionnaireActionInput,
  type SendQuestionnaireInput,
  type QuestionnaireIdActionInput,
} from './schema';

export const QUESTIONNAIRE_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_QUESTIONNAIRE_VALIDITY_DAYS = 30;

export interface QuestionnaireReminderRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Pure 24-hour cooldown check for manual questionnaire reminders (AC-3).
 */
export function checkQuestionnaireReminderRateLimit(
  remindedAt: Date | null | undefined,
  now: Date = new Date(),
): QuestionnaireReminderRateLimitResult {
  if (!remindedAt) {
    return { allowed: true, retryAfterMs: 0 };
  }
  const elapsedMs = now.getTime() - remindedAt.getTime();
  if (elapsedMs >= QUESTIONNAIRE_REMINDER_COOLDOWN_MS) {
    return { allowed: true, retryAfterMs: 0 };
  }
  return {
    allowed: false,
    retryAfterMs: QUESTIONNAIRE_REMINDER_COOLDOWN_MS - elapsedMs,
  };
}

export interface SendQuestionnaireResult {
  questionnaireId: string;
  status: Questionnaire['status'];
  sentAt: Date;
  token: string;
  tokenUrl: string;
}

export interface SendQuestionnaireReminderResult {
  questionnaireId: string;
  remindedAt: Date;
  reminderCount: number;
}

export interface RevokeQuestionnaireTokenResult {
  questionnaireId: string;
  tokenRevokedAt: Date;
}

export interface QuestionnaireShareLinkResult {
  questionnaireId: string;
  token: string;
  tokenUrl: string;
}

function buildBlankQuestionnaireSchema(): QuestionnaireFormSchema {
  return {
    version: 1,
    fields: [
      {
        id: 'sec_general',
        type: 'section',
        title_en: 'General Details',
        title_de: 'Allgemeine Angaben',
      },
      {
        id: 'notes',
        type: 'long_text',
        label_en: 'Notes & Preferences',
        label_de: 'Hinweise & Wünsche',
        required: false,
        maxLength: 2000,
      },
    ],
  };
}

function stripRawTokenFromDraft(draft: Questionnaire & { rawToken?: string }): Questionnaire {
  const copy: Questionnaire & { rawToken?: string } = { ...draft };
  delete copy.rawToken;
  return copy;
}

/**
 * Creates a draft questionnaire from a template or blank/custom schema scoped to a project.
 * Strictly requires authenticated studio owner (AC-7).
 */
export async function createQuestionnaire(
  rawInput: CreateQuestionnaireActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = createQuestionnaireActionSchema.parse(rawInput);

  const resolvedDueAt = validated.dueAt !== undefined ? validated.dueAt : validated.dueDate;
  const resolvedTitle =
    validated.title ??
    (validated.templateId ? undefined : validated.locale === 'de' ? 'Fragebogen' : 'Questionnaire');
  const resolvedSchema =
    validated.schemaSnapshot ??
    (validated.templateId ? undefined : buildBlankQuestionnaireSchema());

  const created = await createQuestionnaireDraft(
    {
      projectId: validated.projectId,
      clientId: validated.clientId,
      templateId: validated.templateId,
      title: resolvedTitle,
      description: validated.description,
      locale: validated.locale,
      schemaSnapshot: resolvedSchema,
      dueAt: resolvedDueAt,
      validUntil: validated.validUntil,
      internalNotes: validated.internalNotes,
    },
    { auth, client },
    client,
  );

  return stripRawTokenFromDraft(created);
}

/**
 * Updates an editable draft questionnaire. Rejects mutations once status leaves 'draft'.
 * Strictly requires authenticated studio owner (AC-7).
 */
export async function updateQuestionnaire(
  rawInput: UpdateQuestionnaireActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = updateQuestionnaireActionSchema.parse(rawInput);

  const resolvedDueAt = validated.dueAt !== undefined ? validated.dueAt : validated.dueDate;

  return await updateQuestionnaireDraft(
    validated.questionnaireId,
    {
      title: validated.title,
      description: validated.description,
      locale: validated.locale,
      schemaSnapshot: validated.schemaSnapshot,
      dueAt: resolvedDueAt,
      validUntil: validated.validUntil,
      internalNotes: validated.internalNotes,
    },
    { auth, client },
    client,
  );
}

/**
 * Sends a questionnaire to the client: freezes schema_snapshot, transitions 'draft' -> 'sent',
 * ensures an active 256-bit AES-256-GCM encrypted token, queues zero-PII `questionnaire_sent`
 * outbox item, and emits `questionnaire.sent` timeline & audit events (AC-2, AC-7).
 */
export async function sendQuestionnaire(
  rawInput: SendQuestionnaireInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SendQuestionnaireResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = sendQuestionnaireSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, validated.questionnaireId))
      .limit(1);

    if (!existing) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
    }

    if (existing.status !== 'draft' && existing.status !== 'sent') {
      throw new QuestionnaireStateTransitionError(
        `Cannot send questionnaire in '${existing.status}' status`,
      );
    }

    const now = new Date();
    let validUntil: Date | null = existing.validUntil;
    if (validated.validUntil !== undefined) {
      if (validated.validUntil !== null && validated.validUntil.getTime() <= now.getTime()) {
        throw new QuestionnaireExpiredError('Questionnaire expiration date must be in the future');
      }
      validUntil = validated.validUntil;
    } else if (validated.validityDays !== undefined) {
      validUntil = new Date(now.getTime() + validated.validityDays * 24 * 60 * 60 * 1000);
    } else if (validUntil && validUntil.getTime() <= now.getTime()) {
      throw new QuestionnaireExpiredError('Questionnaire expiration date must be in the future');
    }

    const dueAt =
      validated.dueAt !== undefined
        ? validated.dueAt
        : validated.dueDate !== undefined
          ? validated.dueDate
          : existing.dueAt;

    const frozenSchema = questionnaireFormSchema.parse(structuredClone(existing.schemaSnapshot));
    const schemaSha256 = computeSchemaSha256(frozenSchema);

    let rawToken: string | null = null;
    let tokenHash = existing.tokenHash;
    let tokenEncrypted = existing.tokenEncrypted;

    if (existing.tokenRevokedAt === null && existing.tokenEncrypted) {
      try {
        const candidate = await decryptQuestionnaireToken(existing.tokenEncrypted);
        if (hashQuestionnaireToken(candidate) === existing.tokenHash) {
          rawToken = candidate;
        }
      } catch {
        rawToken = null;
      }
    }

    if (!rawToken || !tokenEncrypted) {
      rawToken = generateQuestionnaireToken();
      tokenHash = hashQuestionnaireToken(rawToken);
      tokenEncrypted = await encryptQuestionnaireToken(rawToken);
    }

    const sentAt = existing.sentAt ?? now;
    const [updated] = await tx
      .update(questionnaires)
      .set({
        status: 'sent',
        sentAt,
        dueAt,
        validUntil,
        schemaSnapshot: frozenSchema,
        schemaSha256,
        tokenHash,
        tokenEncrypted,
        tokenRevokedAt: null,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, existing.id))
      .returning();

    if (!updated) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${existing.id}`);
    }

    await enqueueQuestionnaireEmail({
      questionnaireId: updated.id,
      kind: 'questionnaire_sent',
      tx,
    });

    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'questionnaire.sent',
      occurredAt: now,
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      subjectType: 'questionnaire',
      subjectId: updated.id,
      data: {
        questionnaire_id: updated.id,
      },
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.sent',
        targetType: 'questionnaire',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          locale: updated.locale,
          due_at: updated.dueAt ? updated.dueAt.toISOString() : null,
          valid_until: updated.validUntil ? updated.validUntil.toISOString() : null,
        },
      },
      tx,
    );

    logger.info(
      {
        questionnaireId: updated.id,
        projectId: updated.projectId,
      },
      'Questionnaire sent and outbox notification queued',
    );

    return {
      questionnaireId: updated.id,
      status: updated.status,
      sentAt,
      token: rawToken,
      tokenUrl: `/q/${rawToken}`,
    };
  });
}

/**
 * Enqueues a polite reminder email for an active questionnaire, enforcing a 24-hour
 * cooldown on `reminded_at` (AC-2, AC-3, AC-7).
 */
export async function sendQuestionnaireReminder(
  rawInput: QuestionnaireIdActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SendQuestionnaireReminderResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireIdActionSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, validated.questionnaireId))
      .limit(1);

    if (!existing) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
    }

    if (existing.status !== 'sent' && existing.status !== 'in_progress') {
      throw new QuestionnaireStateTransitionError(
        `Reminders can only be sent for active questionnaires (current status: '${existing.status}')`,
      );
    }

    if (existing.tokenRevokedAt !== null || !existing.tokenEncrypted) {
      throw new QuestionnaireStateTransitionError('Questionnaire access token has been revoked');
    }

    const now = new Date();
    if (existing.validUntil && existing.validUntil.getTime() <= now.getTime()) {
      throw new QuestionnaireExpiredError('Questionnaire access link has expired');
    }

    const rateCheck = checkQuestionnaireReminderRateLimit(existing.remindedAt, now);
    if (!rateCheck.allowed) {
      throw new QuestionnaireReminderRateLimitError();
    }

    const [updated] = await tx
      .update(questionnaires)
      .set({
        remindedAt: now,
        reminderCount: existing.reminderCount + 1,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, existing.id))
      .returning();

    if (!updated) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${existing.id}`);
    }

    await enqueueQuestionnaireEmail({
      questionnaireId: updated.id,
      kind: 'questionnaire_reminder',
      tx,
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.reminded',
        targetType: 'questionnaire',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          reminder_count: updated.reminderCount,
        },
      },
      tx,
    );

    logger.info(
      {
        questionnaireId: updated.id,
        reminderCount: updated.reminderCount,
      },
      'Questionnaire reminder queued',
    );

    return {
      questionnaireId: updated.id,
      remindedAt: now,
      reminderCount: updated.reminderCount,
    };
  });
}

/**
 * Revokes an active questionnaire access token by setting `token_revoked_at = now()` and
 * clearing `token_encrypted = null` (AC-4, AC-7).
 */
export async function revokeQuestionnaireToken(
  rawInput: QuestionnaireIdActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<RevokeQuestionnaireTokenResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireIdActionSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, validated.questionnaireId))
      .limit(1);

    if (!existing) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
    }

    const now = new Date();
    const tokenRevokedAt = existing.tokenRevokedAt ?? now;

    await tx
      .update(questionnaires)
      .set({
        tokenRevokedAt,
        tokenEncrypted: null,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, existing.id));

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.revoked',
        targetType: 'questionnaire',
        targetId: existing.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: existing.id,
          project_id: existing.projectId,
          client_id: existing.clientId,
          reason: 'manual_revocation',
        },
      },
      tx,
    );

    logger.info({ questionnaireId: existing.id }, 'Questionnaire token revoked');

    return {
      questionnaireId: existing.id,
      tokenRevokedAt,
    };
  });
}

/**
 * Reopens a 'completed' questionnaire back to 'in_progress', recording `reopened_at`,
 * preserving existing `submitted_answers` until re-submission, and emitting timeline + audit events (AC-5, AC-7).
 */
export async function reopenQuestionnaire(
  rawInput: QuestionnaireIdActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireIdActionSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, validated.questionnaireId))
      .limit(1);

    if (!existing) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
    }

    if (existing.status !== 'completed') {
      throw new QuestionnaireStateTransitionError(
        `Only completed questionnaires can be reopened (current status: '${existing.status}')`,
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(questionnaires)
      .set({
        status: 'in_progress',
        reopenedAt: now,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, existing.id))
      .returning();

    if (!updated) {
      throw new QuestionnaireNotFoundError(`Questionnaire not found: ${existing.id}`);
    }

    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'questionnaire.reopened',
      occurredAt: now,
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      subjectType: 'questionnaire',
      subjectId: updated.id,
      data: {
        questionnaire_id: updated.id,
      },
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.reopened',
        targetType: 'questionnaire',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          status: updated.status,
        },
      },
      tx,
    );

    logger.info({ questionnaireId: updated.id }, 'Questionnaire reopened for client edits');

    return updated;
  });
}

/**
 * Archives a questionnaire, revoking its token and clearing `token_encrypted` (AC-4, AC-7).
 */
export async function archiveQuestionnaireByOwner(
  rawInput: QuestionnaireIdActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireIdActionSchema.parse(rawInput);

  return await archiveQuestionnaire(validated.questionnaireId, { auth, client }, client);
}

/**
 * Decrypts and verifies the active share link `/q/[token]` for an active ('sent' | 'in_progress'),
 * non-revoked, non-expired questionnaire for owner "Copy Link" (AC-4, AC-7).
 */
export async function getQuestionnaireShareLink(
  rawInput: QuestionnaireIdActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireShareLinkResult> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireIdActionSchema.parse(rawInput);

  const [existing] = await client
    .select({
      id: questionnaires.id,
      status: questionnaires.status,
      validUntil: questionnaires.validUntil,
      tokenHash: questionnaires.tokenHash,
      tokenEncrypted: questionnaires.tokenEncrypted,
      tokenRevokedAt: questionnaires.tokenRevokedAt,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, validated.questionnaireId))
    .limit(1);

  if (!existing) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
  }

  if (existing.status !== 'sent' && existing.status !== 'in_progress') {
    throw new QuestionnaireStateTransitionError(
      `Share link is only available for sent or in-progress questionnaires (current status: '${existing.status}')`,
    );
  }

  if (existing.tokenRevokedAt !== null || !existing.tokenEncrypted) {
    throw new QuestionnaireStateTransitionError('Questionnaire share link has been revoked');
  }

  if (existing.validUntil && existing.validUntil.getTime() <= Date.now()) {
    throw new QuestionnaireExpiredError('Questionnaire share link has expired');
  }

  const rawToken = await decryptQuestionnaireToken(existing.tokenEncrypted);
  if (hashQuestionnaireToken(rawToken) !== existing.tokenHash) {
    throw new QuestionnaireStateTransitionError(
      'Stored questionnaire token integrity check failed',
    );
  }

  return {
    questionnaireId: existing.id,
    token: rawToken,
    tokenUrl: `/q/${rawToken}`,
  };
}
