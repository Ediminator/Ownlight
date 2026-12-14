import 'server-only';
import { eq, desc, asc, and, isNull, ne } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  questionnaires,
  questionnaireTemplates,
  questionnaireResponses,
  questionnaireFiles,
  type Questionnaire,
  type NewQuestionnaire,
  type QuestionnaireFile,
} from '@/server/db/schema/questionnaires';
import { projects } from '@/server/db/schema/projects';
import { audit } from '@/server/audit';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { questionnaireFormSchema, type QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import { computeSchemaSha256 } from './validation';
import {
  generateQuestionnaireToken,
  hashQuestionnaireToken,
  encryptQuestionnaireToken,
} from './token';
import {
  resolveQuestionnaireServiceAuth,
  type QuestionnaireServiceAuthInput,
} from './service-auth';
import {
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
  QuestionnaireImmutableError,
  QuestionnaireStateTransitionError,
} from './errors';
import {
  createQuestionnaireDraftSchema,
  updateQuestionnaireDraftSchema,
  createQuestionnaireFileRecordSchema,
  type CreateQuestionnaireDraftInput,
  type UpdateQuestionnaireDraftInput,
  type CreateQuestionnaireFileRecordInput,
} from './schema';

export {
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
  QuestionnaireImmutableError,
  QuestionnaireStateTransitionError,
};

export interface CreateQuestionnaireDraftResult extends Questionnaire {
  rawToken: string;
}

export interface PublicQuestionnaireProjection {
  id: string;
  projectId: string;
  clientId: string;
  templateId: string | null;
  templateVersion: number | null;
  title: string;
  description: string | null;
  locale: Questionnaire['locale'];
  status: Questionnaire['status'];
  schemaSnapshot: QuestionnaireFormSchema;
  schemaSha256: string;
  dueAt: Date | null;
  validUntil: Date | null;
  tokenRevokedAt: Date | null;
  sentAt: Date | null;
  remindedAt: Date | null;
  startedAt: Date | null;
  submittedAt: Date | null;
  reopenedAt: Date | null;
  timelineSyncedAt: Date | null;
  reminderCount: number;
  internalNotes: null;
  tokenEncrypted: null;
  createdAt: Date;
  updatedAt: Date;
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Lists questionnaires for a specific project.
 * Strictly requires authenticated studio owner.
 */
export async function listQuestionnairesForProject(
  projectId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire[]> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  return client
    .select()
    .from(questionnaires)
    .where(eq(questionnaires.projectId, projectId))
    .orderBy(desc(questionnaires.createdAt));
}

/**
 * Retrieves a questionnaire by UUID.
 * Strictly requires authenticated studio owner.
 */
export async function getQuestionnaireById(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [row] = await client
    .select()
    .from(questionnaires)
    .where(eq(questionnaires.id, id))
    .limit(1);

  if (!row) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${id}`);
  }

  return row;
}

export interface QuestionnaireOwnerProjection {
  id: string;
  projectId: string;
  clientId: string;
  templateId: string | null;
  templateVersion: number | null;
  title: string;
  description: string | null;
  locale: Questionnaire['locale'];
  status: Questionnaire['status'];
  schemaSnapshot: QuestionnaireFormSchema;
  schemaSha256: string;
  dueAt: Date | null;
  validUntil: Date | null;
  tokenRevokedAt: Date | null;
  hasActiveToken: boolean;
  sentAt: Date | null;
  remindedAt: Date | null;
  startedAt: Date | null;
  submittedAt: Date | null;
  reopenedAt: Date | null;
  timelineSyncedAt: Date | null;
  reminderCount: number;
  internalNotes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface QuestionnaireOwnerResponseSummary {
  id: string;
  draftAnswers: Record<string, unknown>;
  draftRevision: number;
  draftSavedAt: Date | null;
  submittedAnswers: Record<string, unknown> | null;
  submissionCount: number;
}

export interface QuestionnaireOwnerFileSummary {
  id: string;
  fieldId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  exifStripped: boolean;
  createdAt: Date;
}

export interface QuestionnaireOwnerDetail {
  questionnaire: QuestionnaireOwnerProjection;
  response: QuestionnaireOwnerResponseSummary | null;
  files: QuestionnaireOwnerFileSummary[];
}

/**
 * Retrieves a safe owner-facing projection of a questionnaire, its response row, and uploaded
 * file metadata (excluding tokenHash, tokenEncrypted, storageKey, and IP/UA metadata).
 * Strictly requires authenticated studio owner.
 */
export async function getQuestionnaireDetailForOwner(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireOwnerDetail> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [row] = await client
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      templateId: questionnaires.templateId,
      templateVersion: questionnaires.templateVersion,
      title: questionnaires.title,
      description: questionnaires.description,
      locale: questionnaires.locale,
      status: questionnaires.status,
      schemaSnapshot: questionnaires.schemaSnapshot,
      schemaSha256: questionnaires.schemaSha256,
      dueAt: questionnaires.dueAt,
      validUntil: questionnaires.validUntil,
      tokenRevokedAt: questionnaires.tokenRevokedAt,
      tokenEncrypted: questionnaires.tokenEncrypted,
      sentAt: questionnaires.sentAt,
      remindedAt: questionnaires.remindedAt,
      startedAt: questionnaires.startedAt,
      submittedAt: questionnaires.submittedAt,
      reopenedAt: questionnaires.reopenedAt,
      timelineSyncedAt: questionnaires.timelineSyncedAt,
      reminderCount: questionnaires.reminderCount,
      internalNotes: questionnaires.internalNotes,
      createdAt: questionnaires.createdAt,
      updatedAt: questionnaires.updatedAt,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, id))
    .limit(1);

  if (!row) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${id}`);
  }

  const [respRows, fileRows] = await Promise.all([
    client
      .select({
        id: questionnaireResponses.id,
        draftAnswers: questionnaireResponses.draftAnswers,
        draftRevision: questionnaireResponses.draftRevision,
        draftSavedAt: questionnaireResponses.draftSavedAt,
        submittedAnswers: questionnaireResponses.submittedAnswers,
        submissionCount: questionnaireResponses.submissionCount,
      })
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, row.id))
      .limit(1),
    client
      .select({
        id: questionnaireFiles.id,
        fieldId: questionnaireFiles.fieldId,
        originalFilename: questionnaireFiles.originalFilename,
        mimeType: questionnaireFiles.mimeType,
        byteSize: questionnaireFiles.byteSize,
        exifStripped: questionnaireFiles.exifStripped,
        createdAt: questionnaireFiles.createdAt,
      })
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, row.id))
      .orderBy(asc(questionnaireFiles.createdAt)),
  ]);

  const { tokenEncrypted, ...safeQuestionnaire } = row;
  const responseRow = respRows[0] ?? null;

  return {
    questionnaire: {
      ...safeQuestionnaire,
      hasActiveToken: row.tokenRevokedAt === null && Boolean(tokenEncrypted),
    },
    response: responseRow,
    files: fileRows,
  };
}

/**
 * Retrieves a questionnaire by public token hash for unauthenticated `/q/[token]` resolution.
 * Uses `explicitClient ?? defaultDb` without `requireOwner()`, filters `tokenRevokedAt IS NULL`
 * and non-archived status, and strictly masks `internalNotes` and `tokenEncrypted` to `null`.
 */
export async function getQuestionnaireByTokenHash(
  tokenHash: string,
  explicitClient?: DbClient,
): Promise<PublicQuestionnaireProjection | null> {
  if (!tokenHash || !SHA256_HEX_REGEX.test(tokenHash)) {
    return null;
  }

  const client = explicitClient ?? defaultDb;

  const [row] = await client
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      templateId: questionnaires.templateId,
      templateVersion: questionnaires.templateVersion,
      title: questionnaires.title,
      description: questionnaires.description,
      locale: questionnaires.locale,
      status: questionnaires.status,
      schemaSnapshot: questionnaires.schemaSnapshot,
      schemaSha256: questionnaires.schemaSha256,
      dueAt: questionnaires.dueAt,
      validUntil: questionnaires.validUntil,
      tokenRevokedAt: questionnaires.tokenRevokedAt,
      sentAt: questionnaires.sentAt,
      remindedAt: questionnaires.remindedAt,
      startedAt: questionnaires.startedAt,
      submittedAt: questionnaires.submittedAt,
      reopenedAt: questionnaires.reopenedAt,
      timelineSyncedAt: questionnaires.timelineSyncedAt,
      reminderCount: questionnaires.reminderCount,
      createdAt: questionnaires.createdAt,
      updatedAt: questionnaires.updatedAt,
    })
    .from(questionnaires)
    .where(
      and(
        eq(questionnaires.tokenHash, tokenHash.toLowerCase()),
        isNull(questionnaires.tokenRevokedAt),
        ne(questionnaires.status, 'archived'),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    ...row,
    internalNotes: null,
    tokenEncrypted: null,
  };
}

/**
 * Creates a new draft questionnaire from a template or custom schema, deep-copying
 * `schema_snapshot`, computing `schema_sha256`, initializing `questionnaire_responses` at
 * `draft_revision = 0`, and storing `token_hash` + AES-256-GCM `token_encrypted`.
 * Strictly requires authenticated studio owner.
 */
export async function createQuestionnaireDraft(
  rawInput: CreateQuestionnaireDraftInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<CreateQuestionnaireDraftResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = createQuestionnaireDraftSchema.parse(rawInput);

  // 1. Verify project exists and belongs to specified client (IDOR guard)
  const [project] = await client
    .select({ id: projects.id, clientId: projects.clientId })
    .from(projects)
    .where(eq(projects.id, validated.projectId))
    .limit(1);

  if (!project) {
    throw new QuestionnaireForbiddenError('Project does not exist or access is forbidden');
  }

  if (validated.clientId && project.clientId !== validated.clientId) {
    throw new QuestionnaireForbiddenError(
      'FORBIDDEN: Project does not belong to the specified client',
    );
  }

  const resolvedClientId = validated.clientId ?? project.clientId;

  // 2. Load template if templateId is provided
  let template: typeof questionnaireTemplates.$inferSelect | null = null;
  if (validated.templateId) {
    const [tpl] = await client
      .select()
      .from(questionnaireTemplates)
      .where(eq(questionnaireTemplates.id, validated.templateId))
      .limit(1);

    if (!tpl) {
      throw new QuestionnaireNotFoundError(
        `Questionnaire template not found: ${validated.templateId}`,
      );
    }
    template = tpl;
  }

  // 3. Freeze schema snapshot and compute canonical SHA-256
  const rawSchema = validated.schemaSnapshot ?? template?.schemaJson;
  if (!rawSchema) {
    throw new Error('Questionnaire schemaSnapshot is required');
  }
  const schemaSnapshot = questionnaireFormSchema.parse(structuredClone(rawSchema));
  const schemaSha256 = computeSchemaSha256(schemaSnapshot);

  // 4. Resolve localized title & description
  const title =
    validated.title ??
    (validated.locale === 'de' ? template?.titleDe : template?.titleEn) ??
    'Questionnaire';
  const description =
    validated.description !== undefined
      ? validated.description
      : template
        ? ((validated.locale === 'de' ? template.descriptionDe : template.descriptionEn) ?? null)
        : null;

  // 5. Generate 256-bit token, SHA-256 hash, and AES-256-GCM encrypted token
  const rawToken = generateQuestionnaireToken();
  const tokenHash = hashQuestionnaireToken(rawToken);
  const tokenEncrypted = await encryptQuestionnaireToken(rawToken);

  const created = await client.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(questionnaires)
      .values({
        projectId: validated.projectId,
        clientId: resolvedClientId,
        templateId: template?.id ?? null,
        templateVersion: template?.version ?? null,
        title,
        description,
        locale: validated.locale,
        status: 'draft',
        schemaSnapshot,
        schemaSha256,
        dueAt: validated.dueAt ?? null,
        validUntil: validated.validUntil ?? null,
        tokenHash,
        tokenEncrypted,
        internalNotes: validated.internalNotes ?? null,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to create questionnaire draft');
    }

    // Initialize 1:1 response row at draft_revision = 0
    await tx.insert(questionnaireResponses).values({
      questionnaireId: inserted.id,
      draftAnswers: {},
      draftRevision: 0,
      submissionCount: 0,
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.created',
        targetType: 'questionnaire',
        targetId: inserted.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: inserted.id,
          project_id: inserted.projectId,
          client_id: inserted.clientId,
          template_id: inserted.templateId ?? undefined,
          template_version: inserted.templateVersion ?? undefined,
          locale: inserted.locale,
          status: inserted.status,
        },
      },
      tx,
    );

    return inserted;
  });

  return {
    ...created,
    rawToken,
  };
}

/**
 * Updates an editable draft questionnaire.
 * Rejects any mutation once `status` leaves `'draft'` (`QuestionnaireImmutableError`).
 * Strictly requires authenticated studio owner.
 */
export async function updateQuestionnaireDraft(
  id: string,
  rawInput: UpdateQuestionnaireDraftInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = updateQuestionnaireDraftSchema.parse(rawInput);

  const existing = await getQuestionnaireById(id, auth, client);
  if (existing.status !== 'draft') {
    throw new QuestionnaireImmutableError(
      `Questionnaire cannot be modified: current status is '${existing.status}'`,
    );
  }

  const now = new Date();
  const updatePayload: Partial<NewQuestionnaire> = {
    updatedAt: now,
  };
  const changedFields: string[] = [];

  if (validated.title !== undefined) {
    updatePayload.title = validated.title;
    changedFields.push('title');
  }
  if (validated.description !== undefined) {
    updatePayload.description = validated.description;
    changedFields.push('description');
  }
  if (validated.locale !== undefined) {
    updatePayload.locale = validated.locale;
    changedFields.push('locale');
  }
  if (validated.dueAt !== undefined) {
    updatePayload.dueAt = validated.dueAt;
    changedFields.push('dueAt');
  }
  if (validated.validUntil !== undefined) {
    updatePayload.validUntil = validated.validUntil;
    changedFields.push('validUntil');
  }
  if (validated.internalNotes !== undefined) {
    updatePayload.internalNotes = validated.internalNotes;
    changedFields.push('internalNotes');
  }
  if (validated.schemaSnapshot !== undefined) {
    const clonedSchema = questionnaireFormSchema.parse(structuredClone(validated.schemaSnapshot));
    updatePayload.schemaSnapshot = clonedSchema;
    updatePayload.schemaSha256 = computeSchemaSha256(clonedSchema);
    changedFields.push('schemaSnapshot');
    changedFields.push('schemaSha256');
  }

  const [updated] = await client
    .update(questionnaires)
    .set(updatePayload)
    .where(eq(questionnaires.id, id))
    .returning();

  if (!updated) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'questionnaire.updated',
      targetType: 'questionnaire',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        questionnaire_id: updated.id,
        project_id: updated.projectId,
        client_id: updated.clientId,
        locale: updated.locale,
        status: updated.status,
        changed_fields: changedFields,
      },
    },
    client,
  );

  return updated;
}

/**
 * Archives a questionnaire, setting `status = 'archived'`, `token_revoked_at = now()`,
 * and clearing `token_encrypted = null`.
 * Strictly requires authenticated studio owner.
 */
export async function archiveQuestionnaire(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Questionnaire> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const existing = await getQuestionnaireById(id, auth, client);

  if (
    existing.status === 'archived' &&
    existing.tokenRevokedAt !== null &&
    existing.tokenEncrypted === null
  ) {
    return existing;
  }

  const now = new Date();
  const [updated] = await client
    .update(questionnaires)
    .set({
      status: 'archived',
      tokenRevokedAt: existing.tokenRevokedAt ?? now,
      tokenEncrypted: null,
      updatedAt: now,
    })
    .where(eq(questionnaires.id, id))
    .returning();

  if (!updated) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'questionnaire.archived',
      targetType: 'questionnaire',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        questionnaire_id: updated.id,
        project_id: updated.projectId,
        client_id: updated.clientId,
        token_revoked: true,
      },
    },
    client,
  );

  return updated;
}

function isDbClient(value: unknown): value is DbClient {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    'select' in value &&
    typeof (value as DbClient).select === 'function'
  );
}

function resolveDbClientFromServiceAuth(
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): DbClient {
  if (authOrOptions !== null && authOrOptions !== undefined && typeof authOrOptions === 'object') {
    if ('tokenSession' in authOrOptions && authOrOptions.tokenSession.client) {
      return authOrOptions.tokenSession.client;
    }
    if ('portalSession' in authOrOptions && authOrOptions.portalSession.client) {
      return authOrOptions.portalSession.client;
    }
    if ('client' in authOrOptions && authOrOptions.client) {
      return authOrOptions.client;
    }
    if (isDbClient(authOrOptions)) {
      return authOrOptions;
    }
  }
  return explicitClient ?? defaultDb;
}

/**
 * Creates a file metadata record in `questionnaire_files` after upload persistence.
 * Enforces owner, tokenSession, or portalSession authorization scoped to the questionnaire.
 */
export async function createQuestionnaireFileRecord(
  rawInput: CreateQuestionnaireFileRecordInput,
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireFile> {
  const authResult = await resolveQuestionnaireServiceAuth(authOrOptions, explicitClient);
  const validated = createQuestionnaireFileRecordSchema.parse(rawInput);
  const client = resolveDbClientFromServiceAuth(authOrOptions, explicitClient);

  const [qRow] = await client
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      status: questionnaires.status,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, validated.questionnaireId))
    .limit(1);

  if (!qRow) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${validated.questionnaireId}`);
  }

  if (authResult.kind === 'token' && authResult.questionnaire.id !== qRow.id) {
    throw new QuestionnaireForbiddenError(
      'Token does not authorize uploading to this questionnaire',
    );
  }
  if (authResult.kind === 'portalSession' && authResult.projectId !== qRow.projectId) {
    throw new QuestionnaireForbiddenError(
      'Portal session does not authorize uploading to this questionnaire',
    );
  }
  if (validated.clientId && validated.clientId !== qRow.clientId) {
    throw new QuestionnaireForbiddenError('Client ID mismatch for questionnaire file');
  }

  const [created] = await client
    .insert(questionnaireFiles)
    .values({
      ...(validated.id ? { id: validated.id } : {}),
      questionnaireId: qRow.id,
      clientId: qRow.clientId,
      fieldId: validated.fieldId,
      originalFilename: validated.originalFilename,
      mimeType: validated.mimeType,
      byteSize: validated.byteSize,
      sha256: validated.sha256.toLowerCase(),
      storageKey: validated.storageKey,
      exifStripped: validated.exifStripped,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create questionnaire file record');
  }

  await audit(
    {
      actorType: authResult.kind === 'owner' ? 'owner' : 'token',
      actorId: null,
      action: 'questionnaire.file_uploaded',
      targetType: 'questionnaire_file',
      targetId: created.id,
      outcome: 'success',
      metadata: {
        questionnaire_id: created.questionnaireId,
        project_id: qRow.projectId,
        client_id: created.clientId,
        file_id: created.id,
        field_id: created.fieldId,
        mime_type: created.mimeType,
        byte_size: created.byteSize,
        exif_stripped: created.exifStripped,
      },
    },
    client,
  );

  return created;
}

/**
 * Lists uploaded file metadata records for a questionnaire.
 * Enforces owner, tokenSession, or portalSession authorization scoped to the questionnaire.
 */
export async function listQuestionnaireFiles(
  questionnaireId: string,
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireFile[]> {
  const authResult = await resolveQuestionnaireServiceAuth(authOrOptions, explicitClient);
  const client = resolveDbClientFromServiceAuth(authOrOptions, explicitClient);

  if (authResult.kind === 'token' && authResult.questionnaire.id !== questionnaireId) {
    throw new QuestionnaireForbiddenError('Token does not authorize listing these files');
  }
  if (authResult.kind === 'portalSession') {
    const [qRow] = await client
      .select({ projectId: questionnaires.projectId })
      .from(questionnaires)
      .where(eq(questionnaires.id, questionnaireId))
      .limit(1);
    if (qRow?.projectId !== authResult.projectId) {
      throw new QuestionnaireForbiddenError(
        'Portal session does not authorize listing these files',
      );
    }
  }

  return client
    .select()
    .from(questionnaireFiles)
    .where(eq(questionnaireFiles.questionnaireId, questionnaireId))
    .orderBy(asc(questionnaireFiles.createdAt));
}

/**
 * Retrieves a single questionnaire file metadata record by ID.
 * Enforces owner, tokenSession, or portalSession authorization scoped to the file's questionnaire.
 */
export async function getQuestionnaireFileById(
  fileId: string,
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireFile> {
  const authResult = await resolveQuestionnaireServiceAuth(authOrOptions, explicitClient);
  const client = resolveDbClientFromServiceAuth(authOrOptions, explicitClient);

  const [row] = await client
    .select()
    .from(questionnaireFiles)
    .where(eq(questionnaireFiles.id, fileId))
    .limit(1);

  if (!row) {
    throw new QuestionnaireNotFoundError(`Questionnaire file not found: ${fileId}`);
  }

  if (authResult.kind === 'token' && authResult.questionnaire.id !== row.questionnaireId) {
    throw new QuestionnaireForbiddenError('Token does not authorize accessing this file');
  }
  if (authResult.kind === 'portalSession') {
    const [qRow] = await client
      .select({ projectId: questionnaires.projectId })
      .from(questionnaires)
      .where(eq(questionnaires.id, row.questionnaireId))
      .limit(1);
    if (qRow?.projectId !== authResult.projectId) {
      throw new QuestionnaireForbiddenError(
        'Portal session does not authorize accessing this file',
      );
    }
  }

  return row;
}

/**
 * Deletes a questionnaire file metadata record by ID and records `questionnaire.file_deleted` audit event.
 * Enforces owner, tokenSession, or portalSession authorization scoped to the file's questionnaire.
 */
export async function deleteQuestionnaireFileRecord(
  fileId: string,
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireFile> {
  const authResult = await resolveQuestionnaireServiceAuth(authOrOptions, explicitClient);
  const client = resolveDbClientFromServiceAuth(authOrOptions, explicitClient);

  const existing = await getQuestionnaireFileById(fileId, authOrOptions, client);

  const [qRow] = await client
    .select({ projectId: questionnaires.projectId })
    .from(questionnaires)
    .where(eq(questionnaires.id, existing.questionnaireId))
    .limit(1);

  const [deleted] = await client
    .delete(questionnaireFiles)
    .where(eq(questionnaireFiles.id, existing.id))
    .returning();

  if (!deleted) {
    throw new QuestionnaireNotFoundError(`Questionnaire file not found: ${fileId}`);
  }

  await audit(
    {
      actorType: authResult.kind === 'owner' ? 'owner' : 'token',
      actorId: null,
      action: 'questionnaire.file_deleted',
      targetType: 'questionnaire_file',
      targetId: deleted.id,
      outcome: 'success',
      metadata: {
        questionnaire_id: deleted.questionnaireId,
        project_id: qRow?.projectId ?? '',
        client_id: deleted.clientId,
        file_id: deleted.id,
        field_id: deleted.fieldId,
      },
    },
    client,
  );

  return deleted;
}
