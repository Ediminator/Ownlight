import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq, desc } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import type { AuthContext } from '@/server/auth/guards';
import { UnauthenticatedError } from '@/server/auth/repo-auth';
import { clients } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireTemplates,
} from '@/server/db/schema/questionnaires';
import { auditEvents } from '@/server/db/schema/audit';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  listQuestionnaireTemplates,
  getQuestionnaireTemplateById,
  getQuestionnaireTemplateBySlug,
  createQuestionnaireTemplate,
  updateQuestionnaireTemplate,
  deleteQuestionnaireTemplate,
  QuestionnaireTemplateNotFoundError,
} from '@/server/questionnaires/template-repo';
import {
  listQuestionnairesForProject,
  getQuestionnaireById,
  getQuestionnaireByTokenHash,
  getQuestionnaireDetailForOwner,
  createQuestionnaireDraft,
  updateQuestionnaireDraft,
  archiveQuestionnaire,
  createQuestionnaireFileRecord,
  listQuestionnaireFiles,
  getQuestionnaireFileById,
  deleteQuestionnaireFileRecord,
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
  QuestionnaireImmutableError,
  QuestionnaireStateTransitionError,
} from '@/server/questionnaires/repo';
import { createQuestionnaireDraftSchema } from '@/server/questionnaires/schema';
import {
  decryptQuestionnaireToken,
  hashQuestionnaireToken,
  resetEphemeralTestQuestionnaireTokenKeyForTests,
} from '@/server/questionnaires/token';
import { resolveQuestionnaireServiceAuth } from '@/server/questionnaires/service-auth';

describe('TASK-0079: Questionnaires Repositories & Dual Service Auth Integration (AC-1, AC-2, AC-3)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  const origEncKey = process.env.ENCRYPTION_KEY;

  const ownerAuth: AuthContext = {
    user: {
      id: '01920000-0000-7000-8000-000000000001',
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      image: null,
      role: 'owner',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    authType: 'session',
    scopes: ['*'],
  };

  const clientUserAuth: AuthContext = {
    user: {
      id: '01920000-0000-7000-8000-000000000002',
      name: 'Non-Owner User',
      email: 'client@example.org',
      emailVerified: true,
      image: null,
      role: 'client',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    authType: 'session',
    scopes: ['*'],
  };

  const baseSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 150,
      },
      {
        id: 'notes',
        type: 'long_text',
        label_en: 'Additional Notes',
        label_de: 'Weitere Hinweise',
        required: false,
        maxLength: 2000,
      },
    ],
  };

  let testClientId: string;
  let otherClientId: string;
  let testProjectId: string;
  let otherProjectId: string;

  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    resetEphemeralTestQuestionnaireTokenKeyForTests();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    await seedDefaultPipelineStages(dbClient);
    const [stage] = await dbClient.select().from(pipelineStages).limit(1);
    if (!stage) throw new Error('Pipeline stage missing');

    const now = new Date();
    const [c1] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Emma Watson',
        preferredLocale: 'en',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!c1) throw new Error('Failed to create client 1');
    testClientId = c1.id;

    const [c2] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Noah Meyer',
        preferredLocale: 'de',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!c2) throw new Error('Failed to create client 2');
    otherClientId = c2.id;

    const [p1] = await dbClient
      .insert(projects)
      .values({
        clientId: testClientId,
        stageId: stage.id,
        title: 'Emma & Liam Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!p1) throw new Error('Failed to create project 1');
    testProjectId = p1.id;

    const [p2] = await dbClient
      .insert(projects)
      .values({
        clientId: otherClientId,
        stageId: stage.id,
        title: 'Noah Portrait',
        projectTypeKey: 'portrait',
        currency: 'EUR',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!p2) throw new Error('Failed to create project 2');
    otherProjectId = p2.id;
  });

  afterEach(async () => {
    if (origEncKey !== undefined) {
      process.env.ENCRYPTION_KEY = origEncKey;
    } else {
      delete process.env.ENCRYPTION_KEY;
    }
    resetEphemeralTestQuestionnaireTokenKeyForTests();
    await testDb.destroy();
  });

  it('AC-1: template CRUD enforces owner auth, increments version on update without mutating existing snapshots, and soft-deactivates on delete', async () => {
    // Non-owner and unauthenticated callers are rejected
    await expect(listQuestionnaireTemplates(undefined, clientUserAuth, dbClient)).rejects.toThrow(
      UnauthenticatedError,
    );
    await expect(
      createQuestionnaireTemplate(
        {
          name: 'Unauthorized',
          slug: 'unauth-tpl',
          titleEn: 'Title EN',
          titleDe: 'Titel DE',
          schemaJson: baseSchema,
        },
        clientUserAuth,
        dbClient,
      ),
    ).rejects.toThrow(UnauthenticatedError);

    // Create template
    const created = await createQuestionnaireTemplate(
      {
        name: 'Wedding Day Timeline',
        slug: 'wedding-day-custom',
        projectTypeKey: 'wedding',
        titleEn: 'Wedding Day Timeline',
        titleDe: 'Hochzeitstag-Zeitplan',
        descriptionEn: 'Share your schedule.',
        descriptionDe: 'Teilt euren Zeitplan.',
        schemaJson: baseSchema,
      },
      ownerAuth,
      dbClient,
    );

    expect(created.version).toBe(1);
    expect(created.isActive).toBe(true);

    // Instantiate a questionnaire from this template
    const draft = await createQuestionnaireDraft(
      {
        projectId: testProjectId,
        clientId: testClientId,
        templateId: created.id,
        locale: 'en',
      },
      ownerAuth,
      dbClient,
    );
    const originalSnapshot = structuredClone(draft.schemaSnapshot);
    const originalSha = draft.schemaSha256;

    // Update template schema and title -> version increments to 2
    const updatedSchema: QuestionnaireFormSchema = {
      version: 2,
      fields: [
        ...baseSchema.fields,
        {
          id: 'first_dance_song',
          type: 'short_text',
          label_en: 'First Dance Song',
          label_de: 'Lied zum Eröffnungstanz',
          required: false,
          maxLength: 200,
        },
      ],
    };

    const updated = await updateQuestionnaireTemplate(
      created.id,
      {
        titleEn: 'Wedding Day Timeline v2',
        schemaJson: updatedSchema,
      },
      ownerAuth,
      dbClient,
    );

    expect(updated.version).toBe(2);
    expect(updated.titleEn).toBe('Wedding Day Timeline v2');

    // Existing questionnaire snapshot MUST remain untouched
    const reloadedDraft = await getQuestionnaireById(draft.id, ownerAuth, dbClient);
    expect(reloadedDraft.schemaSnapshot).toEqual(originalSnapshot);
    expect(reloadedDraft.schemaSha256).toBe(originalSha);
    expect(reloadedDraft.templateVersion).toBe(1);

    // Lookup helpers
    expect((await getQuestionnaireTemplateById(created.id, ownerAuth, dbClient)).id).toBe(
      created.id,
    );
    expect(
      (await getQuestionnaireTemplateBySlug('wedding-day-custom', ownerAuth, dbClient)).id,
    ).toBe(created.id);

    // Soft-delete deactivates template without deleting DB row
    const deactivated = await deleteQuestionnaireTemplate(created.id, ownerAuth, dbClient);
    expect(deactivated.isActive).toBe(false);

    const activeTemplates = await listQuestionnaireTemplates(
      { activeOnly: true, projectTypeKey: 'wedding' },
      ownerAuth,
      dbClient,
    );
    expect(activeTemplates.some((t) => t.id === created.id)).toBe(false);

    const [rawRow] = await dbClient
      .select()
      .from(questionnaireTemplates)
      .where(eq(questionnaireTemplates.id, created.id))
      .limit(1);
    expect(rawRow?.isActive).toBe(false);

    // Verify audit events emitted for created, updated, deleted
    const logs = await dbClient.select().from(auditEvents).orderBy(desc(auditEvents.occurredAt));
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('questionnaire_template.created');
    expect(actions).toContain('questionnaire_template.updated');
    expect(actions).toContain('questionnaire_template.deleted');

    await expect(
      getQuestionnaireTemplateById('01920000-0000-7000-8000-999999999999', ownerAuth, dbClient),
    ).rejects.toThrow(QuestionnaireTemplateNotFoundError);
  });

  it('AC-2: createQuestionnaireDraft persists snapshot, sha256, initial response (rev 0), encrypted token; enforces draft immutability and archival revocation', async () => {
    const draft = await createQuestionnaireDraft(
      {
        projectId: testProjectId,
        clientId: testClientId,
        title: 'Custom Portrait Prep',
        locale: 'de',
        schemaSnapshot: baseSchema,
        internalNotes: 'Confidential studio reminder: bring reflectors',
      },
      ownerAuth,
      dbClient,
    );

    expect(draft.status).toBe('draft');
    expect(draft.schemaSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(draft.tokenHash).toBe(hashQuestionnaireToken(draft.rawToken));
    if (!draft.tokenEncrypted) throw new Error('Expected encrypted token');
    expect(draft.tokenEncrypted).not.toContain(draft.rawToken);
    expect(await decryptQuestionnaireToken(draft.tokenEncrypted)).toBe(draft.rawToken);

    // Initial questionnaire_responses row created at draft_revision = 0
    const [responseRow] = await dbClient
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, draft.id))
      .limit(1);
    expect(responseRow).toBeDefined();
    expect(responseRow?.draftRevision).toBe(0);
    expect(responseRow?.draftAnswers).toEqual({});

    // Editing while in 'draft' succeeds
    const updatedSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'location_vibe',
          type: 'short_text',
          label_en: 'Location Vibe',
          label_de: 'Stimmung der Location',
          required: false,
          maxLength: 100,
        },
      ],
    };
    const edited = await updateQuestionnaireDraft(
      draft.id,
      {
        title: 'Updated Portrait Prep',
        schemaSnapshot: updatedSchema,
      },
      ownerAuth,
      dbClient,
    );
    expect(edited.title).toBe('Updated Portrait Prep');
    expect(edited.schemaSha256).not.toBe(draft.schemaSha256);

    // Once status leaves 'draft', updateQuestionnaireDraft rejects changes
    await dbClient
      .update(questionnaires)
      .set({ status: 'sent', sentAt: new Date() })
      .where(eq(questionnaires.id, draft.id));

    await expect(
      updateQuestionnaireDraft(
        draft.id,
        {
          schemaSnapshot: baseSchema,
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireImmutableError);

    // Archiving revokes token and clears tokenEncrypted = null
    const archived = await archiveQuestionnaire(draft.id, ownerAuth, dbClient);
    expect(archived.status).toBe('archived');
    expect(archived.tokenRevokedAt).toBeInstanceOf(Date);
    expect(archived.tokenEncrypted).toBeNull();

    // Idempotent repeat archive returns archived record
    const archivedAgain = await archiveQuestionnaire(draft.id, ownerAuth, dbClient);
    expect(archivedAgain.status).toBe('archived');

    // Cross-client project/client mismatch rejected
    await expect(
      createQuestionnaireDraft(
        {
          projectId: testProjectId,
          clientId: otherClientId,
          title: 'IDOR Attempt',
          schemaSnapshot: baseSchema,
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
  });

  it('AC-3: resolveQuestionnaireServiceAuth enforces token validity/revocation/expiry, portalSession scoping, and masks internal_notes & token_encrypted on public reads', async () => {
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const draft = await createQuestionnaireDraft(
      {
        projectId: testProjectId,
        clientId: testClientId,
        title: 'Client Intake',
        locale: 'en',
        schemaSnapshot: baseSchema,
        validUntil: futureDate,
        internalNotes: 'VIP private studio notes — must never leak',
      },
      ownerAuth,
      dbClient,
    );

    // Draft questionnaires cannot be accessed by public token
    await expect(
      resolveQuestionnaireServiceAuth(
        { tokenSession: { questionnaireId: draft.id, tokenHash: draft.tokenHash } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // Transition to 'sent'
    await dbClient
      .update(questionnaires)
      .set({ status: 'sent', sentAt: new Date() })
      .where(eq(questionnaires.id, draft.id));

    // Owner auth succeeds
    const ownerRes = await resolveQuestionnaireServiceAuth(ownerAuth, dbClient);
    expect(ownerRes.kind).toBe('owner');

    // Unauthenticated / non-owner denied with QuestionnaireForbiddenError
    await expect(resolveQuestionnaireServiceAuth(clientUserAuth, dbClient)).rejects.toThrow(
      QuestionnaireForbiddenError,
    );
    await expect(
      resolveQuestionnaireServiceAuth({ tokenSession: { tokenHash: 'not-a-hash' } }, dbClient),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // Valid token succeeds & omits internal_notes and token_encrypted
    const tokenRes = await resolveQuestionnaireServiceAuth(
      { tokenSession: { questionnaireId: draft.id, tokenHash: draft.tokenHash } },
      dbClient,
    );
    expect(tokenRes.kind).toBe('token');
    if (tokenRes.kind !== 'token') throw new Error('Expected token auth');
    expect(tokenRes.questionnaire.id).toBe(draft.id);
    expect('internalNotes' in tokenRes.questionnaire).toBe(false);
    expect('tokenEncrypted' in tokenRes.questionnaire).toBe(false);

    // Public read via getQuestionnaireByTokenHash omits internalNotes and tokenEncrypted
    const publicRow = await getQuestionnaireByTokenHash(draft.tokenHash, dbClient);
    expect(publicRow).not.toBeNull();
    expect(publicRow?.internalNotes).toBeNull();
    expect(publicRow?.tokenEncrypted).toBeNull();

    // Portal session auth scoped to matching projectId/clientId succeeds; wrong client/project fails
    const portalRes = await resolveQuestionnaireServiceAuth(
      {
        portalSession: {
          projectId: testProjectId,
          clientId: testClientId,
          questionnaireId: draft.id,
        },
      },
      dbClient,
    );
    expect(portalRes.kind).toBe('portalSession');

    await expect(
      resolveQuestionnaireServiceAuth(
        {
          portalSession: {
            projectId: otherProjectId,
            clientId: testClientId,
          },
        },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // File metadata CRUD respects owner & tokenSession scoping
    const fileRec = await createQuestionnaireFileRecord(
      {
        questionnaireId: draft.id,
        fieldId: 'moodboard',
        originalFilename: 'inspo.jpg',
        mimeType: 'image/jpeg',
        byteSize: 4096,
        sha256: 'f'.repeat(64),
        storageKey: `questionnaires/2026/${draft.id}/file-1.jpg`,
        exifStripped: true,
      },
      { tokenSession: { questionnaireId: draft.id, tokenHash: draft.tokenHash } },
      dbClient,
    );
    expect(fileRec.clientId).toBe(testClientId);

    const filesList = await listQuestionnaireFiles(draft.id, ownerAuth, dbClient);
    expect(filesList).toHaveLength(1);
    expect((await getQuestionnaireFileById(fileRec.id, ownerAuth, dbClient)).id).toBe(fileRec.id);

    // Cross-questionnaire IDOR check on file record
    const otherDraft = await createQuestionnaireDraft(
      {
        projectId: otherProjectId,
        clientId: otherClientId,
        title: 'Other Questionnaire',
        schemaSnapshot: baseSchema,
      },
      ownerAuth,
      dbClient,
    );
    await dbClient
      .update(questionnaires)
      .set({ status: 'sent', sentAt: new Date() })
      .where(eq(questionnaires.id, otherDraft.id));

    await expect(
      getQuestionnaireFileById(
        fileRec.id,
        { tokenSession: { questionnaireId: otherDraft.id, tokenHash: otherDraft.tokenHash } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    await deleteQuestionnaireFileRecord(fileRec.id, ownerAuth, dbClient);
    expect(await listQuestionnaireFiles(draft.id, ownerAuth, dbClient)).toHaveLength(0);

    // Expired validUntil denies token access
    await dbClient
      .update(questionnaires)
      .set({ validUntil: new Date(Date.now() - 60_000) })
      .where(eq(questionnaires.id, draft.id));

    await expect(
      resolveQuestionnaireServiceAuth(
        { tokenSession: { questionnaireId: draft.id, tokenHash: draft.tokenHash } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // Revoked token via archiveQuestionnaire denies token access and getQuestionnaireByTokenHash returns null
    await dbClient
      .update(questionnaires)
      .set({ validUntil: futureDate })
      .where(eq(questionnaires.id, draft.id));
    await archiveQuestionnaire(draft.id, ownerAuth, dbClient);

    expect(await getQuestionnaireByTokenHash(draft.tokenHash, dbClient)).toBeNull();
    await expect(
      resolveQuestionnaireServiceAuth(
        { tokenSession: { questionnaireId: draft.id, tokenHash: draft.tokenHash } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // listQuestionnairesForProject and missing ID error check
    const projectQs = await listQuestionnairesForProject(testProjectId, ownerAuth, dbClient);
    expect(projectQs).toHaveLength(1);
    await expect(
      getQuestionnaireById('01920000-0000-7000-8000-999999999999', ownerAuth, dbClient),
    ).rejects.toThrow(QuestionnaireNotFoundError);
  });

  it('AC-1, AC-2, AC-3: covers schema validation, template filters, portalSession/tokenSession edge cases, and file IDOR checks', async () => {
    // 1. Schema validation errors when templateId is absent
    const missingBoth = createQuestionnaireDraftSchema.safeParse({
      projectId: testProjectId,
    });
    expect(missingBoth.success).toBe(false);

    // 2. QuestionnaireStateTransitionError check
    const transitionErr = new QuestionnaireStateTransitionError();
    expect(transitionErr.code).toBe('INVALID_TRANSITION');
    expect(transitionErr.statusCode).toBe(400);

    // 3. Template listing filters, apiKey auth, full update fields, missing slug/id
    const apiKeyOwner: AuthContext = { ...ownerAuth, authType: 'apiKey' };
    const tNullType = await createQuestionnaireTemplate(
      {
        name: 'General Intake',
        slug: 'general-intake',
        projectTypeKey: null,
        titleEn: 'General Intake',
        titleDe: 'Allgemeiner Fragebogen',
        descriptionEn: 'Desc EN',
        descriptionDe: 'Desc DE',
        schemaJson: baseSchema,
      },
      apiKeyOwner,
      dbClient,
    );

    const nullFiltered = await listQuestionnaireTemplates(
      { projectTypeKey: null },
      ownerAuth,
      dbClient,
    );
    expect(nullFiltered.some((t) => t.id === tNullType.id)).toBe(true);
    const unfiltered = await listQuestionnaireTemplates(undefined, ownerAuth, dbClient);
    expect(unfiltered.some((t) => t.id === tNullType.id)).toBe(true);

    const updatedTpl = await updateQuestionnaireTemplate(
      tNullType.id,
      {
        name: 'General Intake Renamed',
        slug: 'general-intake-v2',
        projectTypeKey: 'general',
        titleDe: 'Allgemeiner Fragebogen v2',
        descriptionEn: 'Updated EN',
        descriptionDe: 'Updated DE',
        isActive: true,
      },
      apiKeyOwner,
      dbClient,
    );
    expect(updatedTpl.version).toBe(2);

    await expect(
      getQuestionnaireTemplateBySlug('does-not-exist', ownerAuth, dbClient),
    ).rejects.toThrow(QuestionnaireTemplateNotFoundError);
    await expect(
      updateQuestionnaireTemplate(
        '01920000-0000-7000-8000-999999999999',
        { name: 'X' },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireTemplateNotFoundError);

    // 4. Draft creation with German locale, omitted clientId, missing project/template errors
    const deDraft = await createQuestionnaireDraft(
      {
        projectId: testProjectId,
        templateId: tNullType.id,
        locale: 'de',
      },
      apiKeyOwner,
      dbClient,
    );
    expect(deDraft.title).toBe('Allgemeiner Fragebogen v2');
    expect(deDraft.description).toBe('Updated DE');

    await updateQuestionnaireDraft(
      deDraft.id,
      {
        description: 'New description',
        locale: 'en',
        dueAt: new Date(Date.now() + 86_400_000),
        validUntil: new Date(Date.now() + 172_800_000),
        internalNotes: 'Updated internal note',
      },
      apiKeyOwner,
      dbClient,
    );

    await expect(
      createQuestionnaireDraft(
        {
          projectId: '01920000-0000-7000-8000-999999999999',
          title: 'Missing project',
          schemaSnapshot: baseSchema,
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    await expect(
      createQuestionnaireDraft(
        {
          projectId: testProjectId,
          templateId: '01920000-0000-7000-8000-999999999999',
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireNotFoundError);

    // 5. Public lookup invalid hash + service-auth edge cases
    expect(await getQuestionnaireByTokenHash('short', dbClient)).toBeNull();
    await expect(
      resolveQuestionnaireServiceAuth(
        { tokenSession: null as unknown as { tokenHash: string } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
    await expect(
      resolveQuestionnaireServiceAuth(
        { tokenSession: { tokenHash: deDraft.tokenHash, questionnaireId: 'not-a-uuid' } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
    await expect(
      resolveQuestionnaireServiceAuth(
        { portalSession: null as unknown as { projectId: string; clientId: string } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
    await expect(
      resolveQuestionnaireServiceAuth(
        { portalSession: { projectId: 'bad', clientId: 'bad' } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
    await expect(
      resolveQuestionnaireServiceAuth(
        {
          portalSession: {
            projectId: testProjectId,
            clientId: testClientId,
            questionnaireId: 'bad',
          },
        },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // Project-only portalSession succeeds
    const projectOnlyPortal = await resolveQuestionnaireServiceAuth(
      { portalSession: { projectId: testProjectId, clientId: testClientId, client: dbClient } },
      dbClient,
    );
    expect(projectOnlyPortal.kind).toBe('portalSession');

    // Draft questionnaire rejected by portalSession when questionnaireId specified
    await expect(
      resolveQuestionnaireServiceAuth(
        {
          portalSession: {
            projectId: testProjectId,
            clientId: testClientId,
            questionnaireId: deDraft.id,
          },
        },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // Transition to 'sent' -> tokenSession without questionnaireId succeeds
    await dbClient
      .update(questionnaires)
      .set({ status: 'sent', sentAt: new Date() })
      .where(eq(questionnaires.id, deDraft.id));

    const tokenNoQid = await resolveQuestionnaireServiceAuth(
      { tokenSession: { tokenHash: deDraft.tokenHash, client: dbClient } },
      dbClient,
    );
    expect(tokenNoQid.kind).toBe('token');

    // 6. File metadata portalSession & error checks
    const fileRec = await createQuestionnaireFileRecord(
      {
        questionnaireId: deDraft.id,
        fieldId: 'moodboard',
        originalFilename: 'portal.pdf',
        mimeType: 'application/pdf',
        byteSize: 1024,
        sha256: 'a'.repeat(64),
        storageKey: `questionnaires/2026/${deDraft.id}/portal-1.pdf`,
        exifStripped: false,
      },
      { portalSession: { projectId: testProjectId, clientId: testClientId } },
      dbClient,
    );
    expect(
      await listQuestionnaireFiles(
        deDraft.id,
        { portalSession: { projectId: testProjectId, clientId: testClientId } },
        dbClient,
      ),
    ).toHaveLength(1);
    expect(
      (
        await getQuestionnaireFileById(
          fileRec.id,
          { portalSession: { projectId: testProjectId, clientId: testClientId } },
          dbClient,
        )
      ).id,
    ).toBe(fileRec.id);

    // Cross-project portalSession rejected on list & get
    await expect(
      listQuestionnaireFiles(
        deDraft.id,
        { portalSession: { projectId: otherProjectId, clientId: otherClientId } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);
    await expect(
      getQuestionnaireFileById(
        fileRec.id,
        { portalSession: { projectId: otherProjectId, clientId: otherClientId } },
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    // ClientId mismatch / missing questionnaire / missing file
    await expect(
      createQuestionnaireFileRecord(
        {
          questionnaireId: deDraft.id,
          clientId: otherClientId,
          fieldId: 'moodboard',
          originalFilename: 'x.pdf',
          mimeType: 'application/pdf',
          byteSize: 100,
          sha256: 'b'.repeat(64),
          storageKey: `questionnaires/2026/${deDraft.id}/x.pdf`,
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireForbiddenError);

    await expect(
      createQuestionnaireFileRecord(
        {
          questionnaireId: '01920000-0000-7000-8000-999999999999',
          fieldId: 'moodboard',
          originalFilename: 'x.pdf',
          mimeType: 'application/pdf',
          byteSize: 100,
          sha256: 'b'.repeat(64),
          storageKey: `questionnaires/2026/${deDraft.id}/x2.pdf`,
        },
        ownerAuth,
        dbClient,
      ),
    ).rejects.toThrow(QuestionnaireNotFoundError);

    await expect(
      getQuestionnaireFileById('01920000-0000-7000-8000-999999999999', ownerAuth, dbClient),
    ).rejects.toThrow(QuestionnaireNotFoundError);
  });

  it('AC-3 & AC-5: getQuestionnaireDetailForOwner masks tokenHash/tokenEncrypted, loads response/files, and enforces owner auth', async () => {
    const draft = await createQuestionnaireDraft(
      {
        projectId: testProjectId,
        clientId: testClientId,
        title: 'Owner Detail Projection Check',
        locale: 'en',
        schemaSnapshot: baseSchema,
        internalNotes: 'Private studio note',
      },
      ownerAuth,
      dbClient,
    );

    const fileRec = await createQuestionnaireFileRecord(
      {
        questionnaireId: draft.id,
        clientId: testClientId,
        fieldId: 'notes',
        originalFilename: 'ref.pdf',
        mimeType: 'application/pdf',
        byteSize: 2048,
        sha256: 'c'.repeat(64),
        storageKey: `questionnaires/2026/${draft.id}/ref.pdf`,
      },
      ownerAuth,
      dbClient,
    );

    const detail = await getQuestionnaireDetailForOwner(draft.id, ownerAuth, dbClient);
    expect(detail.questionnaire.id).toBe(draft.id);
    expect(detail.questionnaire.hasActiveToken).toBe(true);
    expect(detail.questionnaire.internalNotes).toBe('Private studio note');
    expect('tokenHash' in detail.questionnaire).toBe(false);
    expect('tokenEncrypted' in detail.questionnaire).toBe(false);
    expect(detail.response?.draftRevision).toBe(0);
    expect(detail.files).toHaveLength(1);
    expect(detail.files[0]?.id).toBe(fileRec.id);
    expect('storageKey' in (detail.files[0] ?? {})).toBe(false);

    await expect(
      getQuestionnaireDetailForOwner('01920000-0000-7000-8000-999999999999', ownerAuth, dbClient),
    ).rejects.toThrow(QuestionnaireNotFoundError);

    await expect(getQuestionnaireDetailForOwner(draft.id, undefined, dbClient)).rejects.toThrow(
      UnauthenticatedError,
    );
  });
});
