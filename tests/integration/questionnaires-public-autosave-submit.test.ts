import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq, and, desc } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

const mockCookiesStore = new Map<string, string>();
const mockHeadersStore = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesStore.get(name);
        return val ? { name, value: val } : undefined;
      },
      set: (name: string, value: string) => {
        mockCookiesStore.set(name, value);
      },
      delete: (name: string) => {
        mockCookiesStore.delete(name);
      },
    }),
  headers: () =>
    Promise.resolve({
      get: (name: string) => mockHeadersStore.get(name.toLowerCase()) ?? null,
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { projects, pipelineStages, projectTasks } from '@/server/db/schema/projects';
import { questionnaires, questionnaireResponses } from '@/server/db/schema/questionnaires';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireAction,
  sendQuestionnaireAction,
  revokeQuestionnaireTokenAction,
  archiveQuestionnaireAction,
  reopenQuestionnaireAction,
} from '@/server/questionnaires/actions';
import {
  saveQuestionnaireDraftAction,
  submitQuestionnaireAction,
} from '@/server/questionnaires/public-actions';
import { consumeQuestionnaireRateLimit } from '@/server/auth/rate-limiter';
import { resetEphemeralTestQuestionnaireTokenKeyForTests } from '@/server/questionnaires/token';

describe('TASK-0081: Public Autosave, Submit Actions & Rate Limiting Integration (AC-1, AC-2, AC-6)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let ownerSessionToken: string;
  let testClientId: string;
  let testProjectId: string;

  const origEncKey = process.env.ENCRYPTION_KEY;
  const origTrustedProxy = process.env.TRUSTED_PROXY_COUNT;

  const sampleSchema: QuestionnaireFormSchema = {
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
        id: 'ceremony_time',
        type: 'time',
        label_en: 'Ceremony Time',
        label_de: 'Uhrzeit Trauung',
        required: true,
      },
      {
        id: 'notes',
        type: 'long_text',
        label_en: 'Notes',
        label_de: 'Hinweise',
        required: false,
        maxLength: 2000,
      },
    ],
  };

  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    process.env.TRUSTED_PROXY_COUNT = '1';
    resetEphemeralTestQuestionnaireTokenKeyForTests();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    await seedDefaultPipelineStages(dbClient);

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Solstice Photo Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      studio_email: 'studio@example.org',
    });

    const [insertedOwner] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Studio Owner',
        email: 'owner@example.org',
        role: 'owner',
        emailVerified: true,
      })
      .returning();
    if (!insertedOwner) throw new Error('Failed to create owner');
    ownerUser = insertedOwner;

    const ownerSession = await createSession(ownerUser.id, dbClient);
    ownerSessionToken = ownerSession.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const [insertedClient] = await dbClient
      .insert(clients)
      .values({
        id: generateUuidV7(),
        kind: 'person',
        displayName: 'Emma & Liam Becker',
        preferredLocale: 'en',
        lastActivityAt: new Date('2026-01-01T00:00:00.000Z'),
      })
      .returning();
    if (!insertedClient) throw new Error('Failed to create client');
    testClientId = insertedClient.id;

    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Emma',
      familyName: 'Becker',
      email: 'emma.becker@example.com',
      emailNormalized: 'emma.becker@example.com',
      isPrimary: true,
    });

    const [bookedStage] = await dbClient
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.key, 'booked'))
      .limit(1);
    if (!bookedStage) throw new Error('Booked stage missing');

    const [insertedProject] = await dbClient
      .insert(projects)
      .values({
        id: generateUuidV7(),
        clientId: testClientId,
        stageId: bookedStage.id,
        title: 'Becker Wedding',
        projectTypeKey: 'wedding',
        lastActivityAt: new Date('2026-01-01T00:00:00.000Z'),
      })
      .returning();
    if (!insertedProject) throw new Error('Failed to create project');
    testProjectId = insertedProject.id;

    // Seed an open "Questionnaire" project task and an unrelated task
    await dbClient.insert(projectTasks).values([
      {
        id: generateUuidV7(),
        projectId: testProjectId,
        stageId: bookedStage.id,
        title: 'Questionnaire',
        isCompleted: false,
        order: 1,
      },
      {
        id: generateUuidV7(),
        projectId: testProjectId,
        stageId: bookedStage.id,
        title: 'Pack backup batteries',
        isCompleted: false,
        order: 2,
      },
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origEncKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = origEncKey;
    }
    if (origTrustedProxy === undefined) {
      delete process.env.TRUSTED_PROXY_COUNT;
    } else {
      process.env.TRUSTED_PROXY_COUNT = origTrustedProxy;
    }
    await testDb.destroy();
  });

  async function createAndSendQuestionnaire(opts?: { validUntil?: Date | null }) {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Wedding Day Questionnaire',
        locale: 'en',
        schemaSnapshot: sampleSchema,
      },
      dbClient,
    );
    if (!created.success) throw new Error(created.error);

    const sent = await sendQuestionnaireAction(
      {
        questionnaireId: created.data.id,
        ...(opts?.validUntil !== undefined
          ? { validUntil: opts.validUntil }
          : { validityDays: 14 }),
      },
      dbClient,
    );
    if (!sent.success) throw new Error(sent.error);

    // Clear owner session cookie so public actions run truly unauthenticated
    mockCookiesStore.clear();
    return { questionnaireId: created.data.id, token: sent.data.token };
  }

  it('AC-1: saveQuestionnaireDraftAction saves partial valid answers, transitions sent -> in_progress, increments draft_revision, and rejects stale expectedRevision with CONFLICT', async () => {
    const { questionnaireId, token } = await createAndSendQuestionnaire();
    mockHeadersStore.set('x-forwarded-for', '198.51.100.42');

    // First autosave with partial answers (required ceremony_time omitted in draft mode)
    const firstSave = await saveQuestionnaireDraftAction(
      {
        token,
        answers: { couple_names: 'Emma & Liam' },
        expectedRevision: 0,
      },
      dbClient,
    );

    expect(firstSave.success).toBe(true);
    if (!firstSave.success) throw new Error(firstSave.error);
    expect(firstSave.data.status).toBe('in_progress');
    expect(firstSave.data.draftRevision).toBe(1);
    expect(firstSave.data.startedAt).toBeTruthy();

    const [qRow] = await dbClient
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, questionnaireId))
      .limit(1);
    expect(qRow?.status).toBe('in_progress');
    expect(qRow?.startedAt).not.toBeNull();

    const [respRow] = await dbClient
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, questionnaireId))
      .limit(1);
    expect(respRow?.draftRevision).toBe(1);
    expect(respRow?.draftAnswers).toEqual({ couple_names: 'Emma & Liam' });
    expect(respRow?.draftSavedAt).not.toBeNull();

    // Concurrent stale tab attempts save with expectedRevision = 0 -> CONFLICT with serverRevision = 1
    const staleSave = await saveQuestionnaireDraftAction(
      {
        token,
        answers: { couple_names: 'Stale Clobber Attempt' },
        expectedRevision: 0,
      },
      dbClient,
    );

    expect(staleSave.success).toBe(false);
    if (staleSave.success) throw new Error('Expected conflict');
    expect(staleSave.code).toBe('CONFLICT');
    expect(staleSave.serverRevision).toBe(1);

    // Authoritative draft_answers must remain untouched
    const [afterConflict] = await dbClient
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, questionnaireId))
      .limit(1);
    expect(afterConflict?.draftAnswers).toEqual({ couple_names: 'Emma & Liam' });

    // Audit event recorded without raw answer values
    const [auditRow] = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'questionnaire.autosaved'))
      .orderBy(desc(auditEvents.occurredAt))
      .limit(1);
    expect(auditRow).toBeDefined();
    expect(auditRow?.metadata).toMatchObject({
      questionnaire_id: questionnaireId,
      draft_revision: 1,
      answered_field_count: 1,
    });
    expect(JSON.stringify(auditRow?.metadata)).not.toContain('Emma & Liam');
  });

  it('AC-1: saveQuestionnaireDraftAction rejects prototype-pollution payloads, unknown fields, revoked, expired, and archived tokens', async () => {
    const { questionnaireId, token } = await createAndSendQuestionnaire();

    const polluted = JSON.parse('{"couple_names":"Valid","__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    const protoRes = await saveQuestionnaireDraftAction(
      {
        token,
        answers: polluted,
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(protoRes.success).toBe(false);
    if (!protoRes.success) expect(protoRes.code).toBe('VALIDATION_FAILED');

    const unknownRes = await saveQuestionnaireDraftAction(
      {
        token,
        answers: { couple_names: 'Valid', rogue_field: 'hack' },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(unknownRes.success).toBe(false);
    if (!unknownRes.success) expect(unknownRes.code).toBe('VALIDATION_FAILED');

    // Expired questionnaire rejected
    await dbClient
      .update(questionnaires)
      .set({ validUntil: new Date('2020-01-01T00:00:00.000Z') })
      .where(eq(questionnaires.id, questionnaireId));
    const expiredRes = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Valid' }, expectedRevision: 0 },
      dbClient,
    );
    expect(expiredRes.success).toBe(false);
    if (!expiredRes.success) expect(expiredRes.code).toBe('EXPIRED');

    // Restore validUntil, then revoke token
    await dbClient
      .update(questionnaires)
      .set({ validUntil: new Date(Date.now() + 86_400_000) })
      .where(eq(questionnaires.id, questionnaireId));
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    await revokeQuestionnaireTokenAction({ questionnaireId }, dbClient);
    mockCookiesStore.clear();

    const revokedRes = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Valid' }, expectedRevision: 0 },
      dbClient,
    );
    expect(revokedRes.success).toBe(false);
    if (!revokedRes.success) expect(revokedRes.code).toBe('REVOKED');

    // Archived questionnaire rejected
    const { questionnaireId: q2Id, token: q2Token } = await createAndSendQuestionnaire();
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    await archiveQuestionnaireAction({ questionnaireId: q2Id }, dbClient);
    mockCookiesStore.clear();

    const archivedRes = await saveQuestionnaireDraftAction(
      { token: q2Token, answers: { couple_names: 'Valid' }, expectedRevision: 0 },
      dbClient,
    );
    expect(archivedRes.success).toBe(false);
  });

  it('AC-2: submitQuestionnaireAction locks status to completed in serializable tx, anonymizes IP, completes Questionnaire task, fires timeline/audit/outbox, and blocks post-submit edits with ALREADY_COMPLETED', async () => {
    const { questionnaireId, token } = await createAndSendQuestionnaire();
    mockHeadersStore.set('x-forwarded-for', '2001:db8:85a3:1234::99');
    mockHeadersStore.set('user-agent', 'Mozilla/5.0 TestBrowser/1.0');

    // Missing required ceremony_time fails validation before completing
    const missingRequired = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Emma & Liam' },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(missingRequired.success).toBe(false);
    if (!missingRequired.success) expect(missingRequired.code).toBe('VALIDATION_FAILED');

    // Valid submission
    const submitRes = await submitQuestionnaireAction(
      {
        token,
        answers: {
          couple_names: 'Emma & Liam',
          ceremony_time: '14:30',
          notes: 'Vegetarian dinner options needed.',
        },
        expectedRevision: 0,
      },
      dbClient,
    );

    expect(submitRes.success).toBe(true);
    if (!submitRes.success) throw new Error(submitRes.error);
    expect(submitRes.data.status).toBe('completed');
    expect(submitRes.data.submissionCount).toBe(1);
    expect(submitRes.data.completedTaskCount).toBe(1);

    const [qRow] = await dbClient
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, questionnaireId))
      .limit(1);
    expect(qRow?.status).toBe('completed');
    expect(qRow?.submittedAt).not.toBeNull();

    const [respRow] = await dbClient
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, questionnaireId))
      .limit(1);
    expect(respRow?.submissionCount).toBe(1);
    expect(respRow?.submittedAnswers).toEqual({
      couple_names: 'Emma & Liam',
      ceremony_time: '14:30',
      notes: 'Vegetarian dinner options needed.',
    });
    expect(respRow?.submitterIpAnonymized).toBe('2001:db8:85a3::/48');
    expect(respRow?.submitterUserAgent).toBe('Mozilla/5.0 TestBrowser/1.0');

    // Matching "Questionnaire" task completed; unrelated task remains open
    const tasks = await dbClient
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.projectId, testProjectId));
    const qTask = tasks.find((t) => t.title === 'Questionnaire');
    const otherTask = tasks.find((t) => t.title === 'Pack backup batteries');
    expect(qTask?.isCompleted).toBe(true);
    expect(qTask?.completedAt).not.toBeNull();
    expect(otherTask?.isCompleted).toBe(false);

    // Project & client lastActivityAt updated
    const [projRow] = await dbClient
      .select()
      .from(projects)
      .where(eq(projects.id, testProjectId))
      .limit(1);
    const [clientRow] = await dbClient
      .select()
      .from(clients)
      .where(eq(clients.id, testClientId))
      .limit(1);
    expect(projRow?.lastActivityAt.getTime()).toBeGreaterThan(
      new Date('2026-01-01T00:00:00.000Z').getTime(),
    );
    expect(clientRow?.lastActivityAt.getTime()).toBeGreaterThan(
      new Date('2026-01-01T00:00:00.000Z').getTime(),
    );

    // Timeline & audit events emitted without raw answer PII
    const [timelineRow] = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, testClientId),
          eq(clientTimelineEvents.type, 'questionnaire.submitted'),
        ),
      )
      .limit(1);
    expect(timelineRow).toBeDefined();
    expect(timelineRow?.data).toEqual({ questionnaire_id: questionnaireId });

    const [auditRow] = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'questionnaire.submitted'))
      .limit(1);
    expect(auditRow?.metadata).toMatchObject({
      questionnaire_id: questionnaireId,
      submission_count: 1,
      answered_field_count: 3,
    });

    // Both zero-PII confirmation outbox rows enqueued
    const outboxRows = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.questionnaireId, questionnaireId));
    const kinds = outboxRows.map((r) => r.kind);
    expect(kinds).toContain('questionnaire_submitted_client');
    expect(kinds).toContain('questionnaire_submitted_owner');
    for (const row of outboxRows) {
      expect(row.recipient).toBeNull();
      expect(row.payload).toBeNull();
    }

    // Subsequent autosave or submit calls rejected with ALREADY_COMPLETED
    const postDraft = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Tamper' }, expectedRevision: 1 },
      dbClient,
    );
    expect(postDraft.success).toBe(false);
    if (!postDraft.success) expect(postDraft.code).toBe('ALREADY_COMPLETED');

    const postSubmit = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Tamper', ceremony_time: '15:00' },
        expectedRevision: 1,
      },
      dbClient,
    );
    expect(postSubmit.success).toBe(false);
    if (!postSubmit.success) expect(postSubmit.code).toBe('ALREADY_COMPLETED');

    // Reopen by owner allows client to submit revision 2
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const reopened = await reopenQuestionnaireAction({ questionnaireId }, dbClient);
    expect(reopened.success).toBe(true);
    mockCookiesStore.clear();

    const secondSubmit = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Emma & Liam', ceremony_time: '15:30' },
        expectedRevision: 1,
      },
      dbClient,
    );
    expect(secondSubmit.success).toBe(true);
    if (secondSubmit.success) {
      expect(secondSubmit.data.submissionCount).toBe(2);
    }
  });

  it('AC-6: consumeQuestionnaireRateLimit enforces 30/min general and 10/min upload fail-closed limits and action returns RATE_LIMITED', async () => {
    const { token } = await createAndSendQuestionnaire();

    // Exhaust upload limit (10/min)
    for (let i = 0; i < 10; i++) {
      const check = await consumeQuestionnaireRateLimit('198.51.100.77', 'upload', dbClient);
      expect(check.allowed).toBe(true);
    }
    const upload11 = await consumeQuestionnaireRateLimit('198.51.100.77', 'upload', dbClient);
    expect(upload11.allowed).toBe(false);

    // Exhaust general limit (30/min)
    mockHeadersStore.set('x-forwarded-for', '198.51.100.88');
    for (let i = 0; i < 30; i++) {
      const check = await consumeQuestionnaireRateLimit('198.51.100.88', 'general', dbClient);
      expect(check.allowed).toBe(true);
    }

    const throttledAction = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Blocked' }, expectedRevision: 0 },
      dbClient,
    );
    expect(throttledAction.success).toBe(false);
    if (!throttledAction.success) {
      expect(throttledAction.code).toBe('RATE_LIMITED');
    }

    const throttledSubmit = await submitQuestionnaireAction(
      { token, answers: { couple_names: 'Blocked', ceremony_time: '12:00' }, expectedRevision: 0 },
      dbClient,
    );
    expect(throttledSubmit.success).toBe(false);
    if (!throttledSubmit.success) {
      expect(throttledSubmit.code).toBe('RATE_LIMITED');
    }
  });

  it('AC-1, AC-2 & AC-6: validates action payloads, rejects stale submit revisions, nonexistent tokens, and fails closed when rate-limit DB fails', async () => {
    const { token } = await createAndSendQuestionnaire();

    // Invalid action payloads (schema validation)
    const badDraftPayload = await saveQuestionnaireDraftAction({ invalid: true }, dbClient);
    expect(badDraftPayload.success).toBe(false);
    if (!badDraftPayload.success) expect(badDraftPayload.code).toBe('VALIDATION_FAILED');

    const badSubmitPayload = await submitQuestionnaireAction('not-an-object', dbClient);
    expect(badSubmitPayload.success).toBe(false);
    if (!badSubmitPayload.success) expect(badSubmitPayload.code).toBe('VALIDATION_FAILED');

    // Unknown token -> NOT_FOUND
    const unknownTokenRes = await saveQuestionnaireDraftAction(
      { token: 'nonexistent-token-value', answers: {}, expectedRevision: 0 },
      dbClient,
    );
    expect(unknownTokenRes.success).toBe(false);
    if (!unknownTokenRes.success) expect(unknownTokenRes.code).toBe('NOT_FOUND');

    // Advance revision to 1, then submit with stale expectedRevision = 0 -> CONFLICT
    mockHeadersStore.set('x-forwarded-for', '198.51.105.10');
    const saved = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Emma & Liam' }, expectedRevision: 0 },
      dbClient,
    );
    expect(saved.success).toBe(true);

    const staleSubmit = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Emma & Liam', ceremony_time: '14:00' },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(staleSubmit.success).toBe(false);
    if (!staleSubmit.success) {
      expect(staleSubmit.code).toBe('CONFLICT');
      expect(staleSubmit.serverRevision).toBe(1);
    }

    // Fail-closed rate limit when DB throws
    const brokenClient = {
      insert: () => {
        throw new Error('Simulated DB outage');
      },
    } as unknown as DbClient;

    const failClosedDraft = await saveQuestionnaireDraftAction(
      { token, answers: { couple_names: 'Test' }, expectedRevision: 1 },
      brokenClient,
    );
    expect(failClosedDraft.success).toBe(false);
    if (!failClosedDraft.success) expect(failClosedDraft.code).toBe('SERVICE_UNAVAILABLE');

    const failClosedSubmit = await submitQuestionnaireAction(
      { token, answers: { couple_names: 'Test', ceremony_time: '14:00' }, expectedRevision: 1 },
      brokenClient,
    );
    expect(failClosedSubmit.success).toBe(false);
    if (!failClosedSubmit.success) expect(failClosedSubmit.code).toBe('SERVICE_UNAVAILABLE');
  });
});
