import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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
import { getProjectDetail, createProject, createShoot } from '@/server/projects/service';
import { getInitialPipelineStage } from '@/server/projects/stages';
import { user } from '@/server/db/schema/auth';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { clients } from '@/server/db/schema/clients';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { shootLocations } from '@/server/db/schema/projects';
import type { DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { createHash } from 'node:crypto';
import { questionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  previewQuestionnaireTimelineSyncAction,
  syncQuestionnaireToShootTimelineAction,
  getQuestionnaireShareLinkAction,
  sendQuestionnaireReminderAction,
  reopenQuestionnaireAction,
  revokeQuestionnaireTokenAction,
} from '@/server/questionnaires/actions';

describe('TASK-0085: Project Detail Questionnaires Integration', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUserId: string;
  let testClientId: string;
  let testProjectId: string;
  let testShootId: string;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    (globalThis as unknown as { db: DbClient | undefined }).db = dbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    ownerUserId = generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      role: 'owner',
      createdAt: new Date('2027-01-01T00:00:00Z'),
      updatedAt: new Date('2027-01-01T00:00:00Z'),
    });

    const sessionRecord = await createSession(ownerUserId, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionRecord.token);

    const stage = await getInitialPipelineStage(dbClient);
    if (!stage) throw new Error('Initial stage not found');

    testClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: testClientId,
      displayName: 'Clara & Jonas Richter',
      kind: 'person',
      preferredLocale: 'en',
      createdAt: new Date('2027-01-01T00:00:00Z'),
      updatedAt: new Date('2027-01-01T00:00:00Z'),
    });

    const projectRes = await createProject(
      {
        clientId: testClientId,
        stageId: stage.id,
        title: 'Clara & Jonas Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
      },
      ownerUserId,
      dbClient,
    );
    if (!projectRes.success) throw new Error('Failed to create project');
    testProjectId = projectRes.data.projectId;

    const shootRes = await createShoot(
      {
        projectId: testProjectId,
        title: 'Wedding Day Shoot',
        startsAt: new Date('2027-06-19T08:00:00Z'),
        timezone: 'Europe/Berlin',
      },
      ownerUserId,
      dbClient,
    );
    if (!shootRes.success) throw new Error('Failed to create shoot');
    testShootId = shootRes.data.shootId;

    await dbClient.insert(shootLocations).values({
      id: generateUuidV7(),
      shootId: testShootId,
      name: 'Rose Garden',
      order: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterEach(async () => {
    await testDb.destroy();
  });

  it('AC-1 & AC-2: getProjectDetail loads questionnaire summaries omitting raw answers & tokens, and reflects timeline sync', async () => {
    const timelineSchema = questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'day_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Timeline',
          label_de: 'Tagesablauf',
          required: true,
          minItems: 1,
          maxItems: 20,
          subFields: [
            { id: 'time', type: 'time', label_en: 'Time', label_de: 'Uhrzeit', required: true },
            {
              id: 'title',
              type: 'short_text',
              label_en: 'Title',
              label_de: 'Titel',
              required: true,
              maxLength: 200,
            },
            {
              id: 'location',
              type: 'short_text',
              label_en: 'Location',
              label_de: 'Ort',
              required: false,
              maxLength: 200,
            },
          ],
        },
      ],
    });

    const questionnaireId = generateUuidV7();
    const tokenHash = createHash('sha256').update('secret-token-value', 'utf8').digest('hex');

    await dbClient.insert(questionnaires).values({
      id: questionnaireId,
      projectId: testProjectId,
      clientId: testClientId,
      title: 'Wedding Run of Show',
      locale: 'en',
      status: 'completed',
      schemaSnapshot: timelineSchema,
      schemaSha256: createHash('sha256').update(JSON.stringify(timelineSchema)).digest('hex'),
      tokenHash,
      tokenEncrypted: 'enc-v1-secret-ciphertext',
      internalNotes: 'PRIVATE_STUDIO_NOTE_SHOULD_OMIT',
      sentAt: new Date('2027-05-01T10:00:00Z'),
      submittedAt: new Date('2027-05-02T10:00:00Z'),
      createdAt: new Date('2027-05-01T09:00:00Z'),
      updatedAt: new Date('2027-05-02T10:00:00Z'),
    });

    await dbClient.insert(questionnaireResponses).values({
      id: generateUuidV7(),
      questionnaireId,
      draftAnswers: { secretDraft: 'SENSITIVE_DRAFT_ANSWER' },
      draftRevision: 2,
      submittedAnswers: {
        day_timeline: [{ time: '14:30', title: 'Outdoor Ceremony', location: 'Rose Garden' }],
      },
      submissionCount: 1,
    });

    await dbClient.insert(questionnaireFiles).values({
      id: generateUuidV7(),
      questionnaireId,
      clientId: testClientId,
      fieldId: 'moodboard',
      originalFilename: 'schedule.pdf',
      mimeType: 'application/pdf',
      byteSize: 512,
      sha256: 'a'.repeat(64),
      storageKey: `questionnaires/test/${questionnaireId}/1.pdf`,
      exifStripped: false,
    });

    const detail = await getProjectDetail(testProjectId, dbClient);
    expect(detail).not.toBeNull();
    expect(detail?.questionnaires).toHaveLength(1);

    const summary = detail?.questionnaires?.[0];
    expect(summary).toBeDefined();
    expect(summary?.id).toBe(questionnaireId);
    expect(summary?.title).toBe('Wedding Run of Show');
    expect(summary?.status).toBe('completed');
    expect(summary?.hasTimelineGroup).toBe(true);
    expect(summary?.fileCount).toBe(1);
    expect(summary?.timelineSyncedAt).toBeNull();

    // Strict security omission check: no raw answers, no tokens, no internal notes, no schemaSnapshot
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('SENSITIVE_DRAFT_ANSWER');
    expect(serialized).not.toContain('Outdoor Ceremony');
    expect(serialized).not.toContain('enc-v1-secret-ciphertext');
    expect(serialized).not.toContain(tokenHash);
    expect(serialized).not.toContain('PRIVATE_STUDIO_NOTE_SHOULD_OMIT');
    expect(Reflect.get(summary as object, 'tokenEncrypted')).toBeUndefined();
    expect(Reflect.get(summary as object, 'tokenHash')).toBeUndefined();
    expect(Reflect.get(summary as object, 'draftAnswers')).toBeUndefined();
    expect(Reflect.get(summary as object, 'submittedAnswers')).toBeUndefined();
    expect(Reflect.get(summary as object, 'schemaSnapshot')).toBeUndefined();

    // Apply timeline sync and confirm getProjectDetail reflects timelineItems + timelineSyncedAt
    const syncRes = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId, shootId: testShootId, mode: 'append' },
      dbClient,
    );
    expect(syncRes.success).toBe(true);

    const refreshedDetail = await getProjectDetail(testProjectId, dbClient);
    expect(refreshedDetail?.questionnaires?.[0]?.timelineSyncedAt).not.toBeNull();
    expect(refreshedDetail?.timelineItems).toHaveLength(1);
    expect(refreshedDetail?.timelineItems[0]?.title).toBe('Outdoor Ceremony');
    expect(refreshedDetail?.timelineItems[0]?.locationName).toBe('Rose Garden');
  });

  it('AC-5: rejects unauthenticated calls to all questionnaire tab and timeline sync actions with UNAUTHENTICATED', async () => {
    mockCookiesStore.clear();
    const id = generateUuidV7();
    const shootId = generateUuidV7();

    const results = await Promise.all([
      getQuestionnaireShareLinkAction({ questionnaireId: id }, dbClient),
      sendQuestionnaireReminderAction({ questionnaireId: id }, dbClient),
      revokeQuestionnaireTokenAction({ questionnaireId: id }, dbClient),
      reopenQuestionnaireAction({ questionnaireId: id }, dbClient),
      previewQuestionnaireTimelineSyncAction(
        { questionnaireId: id, shootId, mode: 'append' },
        dbClient,
      ),
      syncQuestionnaireToShootTimelineAction(
        { questionnaireId: id, shootId, mode: 'append' },
        dbClient,
      ),
    ]);

    for (const res of results) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('UNAUTHENTICATED');
      }
    }
  });
});
