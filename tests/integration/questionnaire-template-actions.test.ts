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

import { eq, desc } from 'drizzle-orm';
import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { questionnaires, questionnaireTemplates } from '@/server/db/schema/questionnaires';
import { auditEvents } from '@/server/db/schema/audit';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { createQuestionnaireDraft } from '@/server/questionnaires/repo';
import * as templateRepo from '@/server/questionnaires/template-repo';
import {
  createQuestionnaireTemplateAction,
  updateQuestionnaireTemplateAction,
  duplicateQuestionnaireTemplateAction,
  archiveQuestionnaireTemplateAction,
} from '@/server/questionnaires/template-actions';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';

describe('TASK-0082: Questionnaire Template Server Actions Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let sessionToken: string;

  const baseSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'sec_overview',
        type: 'section',
        title_en: 'Overview',
        title_de: 'Überblick',
        description_en: 'Basic event details',
        description_de: 'Grundlegende Event-Details',
      },
      {
        id: 'timeline_group',
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Event Timeline',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 25,
        subFields: [
          {
            id: 'time',
            type: 'time',
            label_en: 'Start Time',
            label_de: 'Startzeit',
            required: true,
          },
          {
            id: 'title',
            type: 'short_text',
            label_en: 'Milestone',
            label_de: 'Programmpunkt',
            required: true,
            maxLength: 200,
          },
        ],
      },
      {
        id: 'floorplan',
        type: 'file_upload',
        label_en: 'Venue Floorplan',
        label_de: 'Raumplan',
        required: false,
        allowedMimeTypes: ['application/pdf', 'image/jpeg'],
        maxFiles: 3,
        maxFileSizeMb: 5,
      },
    ],
  };

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    const [createdOwner] = await dbClient
      .insert(user)
      .values({
        name: 'Elena Rostova',
        email: 'elena@example.org',
        emailVerified: true,
        role: 'owner',
      })
      .returning();

    if (!createdOwner) {
      throw new Error('Failed to create test owner user');
    }
    ownerUser = createdOwner;

    const sessionResult = await createSession(ownerUser.id, dbClient);
    sessionToken = sessionResult.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionToken);
  });

  afterEach(async () => {
    mockCookiesStore.clear();
    mockHeadersStore.clear();
    await testDb.destroy();
  });

  describe('AuthZ and Abuse Guards (AC-5)', () => {
    it('AC-5: rejects unauthenticated callers across all template actions with UNAUTHENTICATED', async () => {
      mockCookiesStore.clear();

      const createRes = await createQuestionnaireTemplateAction(
        {
          name: 'Unauth Template',
          slug: 'unauth-template',
          titleEn: 'Unauth',
          titleDe: 'Unauth',
          schemaJson: baseSchema,
        },
        dbClient,
      );
      expect(createRes.success).toBe(false);
      if (!createRes.success) expect(createRes.code).toBe('UNAUTHENTICATED');

      const updateRes = await updateQuestionnaireTemplateAction(
        {
          id: '01920000-0000-7000-8000-000000000001',
          name: 'Updated',
        },
        dbClient,
      );
      expect(updateRes.success).toBe(false);
      if (!updateRes.success) expect(updateRes.code).toBe('UNAUTHENTICATED');

      const duplicateRes = await duplicateQuestionnaireTemplateAction(
        {
          id: '01920000-0000-7000-8000-000000000001',
        },
        dbClient,
      );
      expect(duplicateRes.success).toBe(false);
      if (!duplicateRes.success) expect(duplicateRes.code).toBe('UNAUTHENTICATED');

      const archiveRes = await archiveQuestionnaireTemplateAction(
        {
          id: '01920000-0000-7000-8000-000000000001',
          isActive: false,
        },
        dbClient,
      );
      expect(archiveRes.success).toBe(false);
      if (!archiveRes.success) expect(archiveRes.code).toBe('UNAUTHENTICATED');
    });

    it('AC-5: rejects non-owner authenticated users with FORBIDDEN across all template actions', async () => {
      const [nonOwner] = await dbClient
        .insert(user)
        .values({
          name: 'Studio Client',
          email: 'client@example.org',
          emailVerified: true,
          role: 'client',
        })
        .returning();

      if (!nonOwner) throw new Error('Failed to create non-owner user');
      const clientSession = await createSession(nonOwner.id, dbClient);
      mockCookiesStore.set(SESSION_COOKIE_NAME, clientSession.token);

      const createRes = await createQuestionnaireTemplateAction(
        {
          name: 'Client Template',
          slug: 'client-template',
          titleEn: 'Client',
          titleDe: 'Kund:in',
          schemaJson: baseSchema,
        },
        dbClient,
      );
      expect(createRes.success).toBe(false);
      if (!createRes.success) expect(createRes.code).toBe('FORBIDDEN');

      const updateRes = await updateQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000001', name: 'Blocked' },
        dbClient,
      );
      expect(updateRes.success).toBe(false);
      if (!updateRes.success) expect(updateRes.code).toBe('FORBIDDEN');

      const dupRes = await duplicateQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000001' },
        dbClient,
      );
      expect(dupRes.success).toBe(false);
      if (!dupRes.success) expect(dupRes.code).toBe('FORBIDDEN');

      const archRes = await archiveQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000001', isActive: false },
        dbClient,
      );
      expect(archRes.success).toBe(false);
      if (!archRes.success) expect(archRes.code).toBe('FORBIDDEN');
    });

    it('AC-2: rejects prototype-pollution field IDs (__proto__) and disallowed MIME types (image/svg+xml)', async () => {
      const protoPayload = JSON.parse(
        JSON.stringify({
          name: 'Unsafe Proto Template',
          slug: 'unsafe-proto-template',
          titleEn: 'Unsafe',
          titleDe: 'Unsicher',
          schemaJson: {
            version: 1,
            fields: [
              {
                id: '__proto__',
                type: 'short_text',
                label_en: 'Bad ID',
                label_de: 'Schlechte ID',
                required: false,
              },
            ],
          },
        }),
      ) as unknown;

      const protoRes = await createQuestionnaireTemplateAction(protoPayload, dbClient);
      expect(protoRes.success).toBe(false);
      if (!protoRes.success) {
        expect(protoRes.code).toBe('VALIDATION_FAILED');
      }

      const svgRes = await createQuestionnaireTemplateAction(
        {
          name: 'SVG Upload Template',
          slug: 'svg-upload-template',
          titleEn: 'SVG Upload',
          titleDe: 'SVG Upload',
          schemaJson: {
            version: 1,
            fields: [
              {
                id: 'bad_upload',
                type: 'file_upload',
                label_en: 'Upload',
                label_de: 'Upload',
                required: false,
                allowedMimeTypes: ['image/svg+xml'],
                maxFiles: 2,
                maxFileSizeMb: 5,
              },
            ],
          },
        },
        dbClient,
      );
      expect(svgRes.success).toBe(false);
      if (!svgRes.success) {
        expect(svgRes.code).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('Template CRUD, Versioning, Snapshot Isolation, Duplicate & Archive (AC-2, AC-3)', () => {
    it('AC-2: creates a template with repeatable_group and file_upload limits and logs audit event', async () => {
      const res = await createQuestionnaireTemplateAction(
        {
          name: 'Wedding Day Logistics',
          slug: 'wedding-day-logistics',
          projectTypeKey: 'wedding',
          titleEn: 'Wedding Day Logistics',
          titleDe: 'Hochzeitstag-Logistik',
          descriptionEn: 'Share your timeline and floorplans.',
          descriptionDe: 'Teilt euren Tagesablauf und Raumpläne.',
          schemaJson: baseSchema,
        },
        dbClient,
      );

      expect(res.success).toBe(true);
      if (!res.success) return;

      expect(res.data.name).toBe('Wedding Day Logistics');
      expect(res.data.slug).toBe('wedding-day-logistics');
      expect(res.data.version).toBe(1);
      expect(res.data.isActive).toBe(true);
      expect(res.data.schemaJson.fields).toHaveLength(3);

      const [auditRow] = await dbClient
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, 'questionnaire_template.created'))
        .orderBy(desc(auditEvents.occurredAt))
        .limit(1);

      expect(auditRow).toBeDefined();
      expect(auditRow?.targetId).toBe(res.data.id);
      expect(auditRow?.actorId).toBe(ownerUser.id);
    });

    it('AC-2: returns SLUG_TAKEN when creating a template with an existing slug', async () => {
      await createQuestionnaireTemplateAction(
        {
          name: 'First Template',
          slug: 'unique-slug-test',
          titleEn: 'First',
          titleDe: 'Erste',
          schemaJson: baseSchema,
        },
        dbClient,
      );

      const dupSlugRes = await createQuestionnaireTemplateAction(
        {
          name: 'Second Template',
          slug: 'unique-slug-test',
          titleEn: 'Second',
          titleDe: 'Zweite',
          schemaJson: baseSchema,
        },
        dbClient,
      );

      expect(dupSlugRes.success).toBe(false);
      if (!dupSlugRes.success) {
        expect(dupSlugRes.code).toBe('SLUG_TAKEN');
        expect(dupSlugRes.fields).toContain('slug');
      }
    });

    it('AC-2: updating a template bumps version without mutating existing questionnaire schema_snapshot', async () => {
      const created = await createQuestionnaireTemplateAction(
        {
          name: 'Shot List Base',
          slug: 'shot-list-base',
          projectTypeKey: 'wedding',
          titleEn: 'Shot List',
          titleDe: 'Wunschliste',
          schemaJson: baseSchema,
        },
        dbClient,
      );
      expect(created.success).toBe(true);
      if (!created.success) return;

      await seedDefaultPipelineStages(dbClient);
      const [stage] = await dbClient.select().from(pipelineStages).limit(1);
      if (!stage) throw new Error('Expected pipeline stage');

      const [client] = await dbClient
        .insert(clients)
        .values({ kind: 'person', displayName: 'Test Client', preferredLocale: 'en' })
        .returning();
      if (!client) throw new Error('Expected client');

      const [project] = await dbClient
        .insert(projects)
        .values({
          clientId: client.id,
          stageId: stage.id,
          title: 'Test Wedding Project',
          projectTypeKey: 'wedding',
        })
        .returning();
      if (!project) throw new Error('Expected project');

      const draft = await createQuestionnaireDraft(
        {
          projectId: project.id,
          templateId: created.data.id,
          locale: 'en',
        },
        {
          auth: {
            user: {
              ...ownerUser,
              emailVerified: true,
              image: null,
              role: 'owner',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            authType: 'session',
            scopes: ['*'],
          },
          client: dbClient,
        },
        dbClient,
      );

      const updatedSchema: QuestionnaireFormSchema = {
        ...baseSchema,
        fields: [
          ...baseSchema.fields,
          {
            id: 'extra_notes',
            type: 'long_text',
            label_en: 'Extra Notes',
            label_de: 'Weitere Notizen',
            required: false,
            maxLength: 2000,
          },
        ],
      };

      const updated = await updateQuestionnaireTemplateAction(
        {
          id: created.data.id,
          titleEn: 'Shot List v2',
          schemaJson: updatedSchema,
        },
        dbClient,
      );

      expect(updated.success).toBe(true);
      if (!updated.success) return;
      expect(updated.data.version).toBe(2);
      expect(updated.data.schemaJson.fields).toHaveLength(4);

      const [existingQ] = await dbClient
        .select()
        .from(questionnaires)
        .where(eq(questionnaires.id, draft.id));
      expect(existingQ?.templateVersion).toBe(1);
      expect(existingQ?.schemaSnapshot.fields).toHaveLength(3);
    });

    it('AC-3: duplicates a template into an editable active copy with unique slug and archives/restores cleanly', async () => {
      const created = await createQuestionnaireTemplateAction(
        {
          name: 'Portrait Intake',
          slug: 'portrait-intake',
          projectTypeKey: 'portrait',
          titleEn: 'Portrait Intake',
          titleDe: 'Porträt-Fragebogen',
          schemaJson: baseSchema,
        },
        dbClient,
      );
      expect(created.success).toBe(true);
      if (!created.success) return;

      const dup1 = await duplicateQuestionnaireTemplateAction({ id: created.data.id }, dbClient);
      expect(dup1.success).toBe(true);
      if (!dup1.success) return;
      expect(dup1.data.id).not.toBe(created.data.id);
      expect(dup1.data.slug).toBe('portrait-intake-copy');
      expect(dup1.data.isActive).toBe(true);
      expect(dup1.data.isSystem).toBe(false);
      expect(dup1.data.version).toBe(1);

      const dup2 = await duplicateQuestionnaireTemplateAction({ id: created.data.id }, dbClient);
      expect(dup2.success).toBe(true);
      if (!dup2.success) return;
      expect(dup2.data.slug).toBe('portrait-intake-copy-2');

      const dupExplicit = await duplicateQuestionnaireTemplateAction(
        { id: created.data.id, name: 'Explicit Copy', slug: 'explicit-copy' },
        dbClient,
      );
      expect(dupExplicit.success).toBe(true);
      if (dupExplicit.success) {
        expect(dupExplicit.data.slug).toBe('explicit-copy');
      }

      const archived = await archiveQuestionnaireTemplateAction(
        { id: dup1.data.id, isActive: false },
        dbClient,
      );
      expect(archived.success).toBe(true);
      if (archived.success) {
        expect(archived.data.isActive).toBe(false);
      }

      const [dbArchived] = await dbClient
        .select()
        .from(questionnaireTemplates)
        .where(eq(questionnaireTemplates.id, dup1.data.id));
      expect(dbArchived?.isActive).toBe(false);

      const restored = await archiveQuestionnaireTemplateAction(
        { id: dup1.data.id, isActive: true },
        dbClient,
      );
      expect(restored.success).toBe(true);
      if (restored.success) {
        expect(restored.data.isActive).toBe(true);
      }
    });

    it('AC-2, AC-3: returns NOT_FOUND for unknown template IDs, VALIDATION_FAILED for bad UUIDs, and INTERNAL_ERROR on unexpected failures', async () => {
      const badUpdate = await updateQuestionnaireTemplateAction(
        { id: 'not-a-uuid', name: 'Bad' },
        dbClient,
      );
      expect(badUpdate.success).toBe(false);
      if (!badUpdate.success) expect(badUpdate.code).toBe('VALIDATION_FAILED');

      const badDup = await duplicateQuestionnaireTemplateAction({ id: 'not-a-uuid' }, dbClient);
      expect(badDup.success).toBe(false);
      if (!badDup.success) expect(badDup.code).toBe('VALIDATION_FAILED');

      const badArch = await archiveQuestionnaireTemplateAction({ id: 'not-a-uuid' }, dbClient);
      expect(badArch.success).toBe(false);
      if (!badArch.success) expect(badArch.code).toBe('VALIDATION_FAILED');

      const missingRes = await duplicateQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000999' },
        dbClient,
      );
      expect(missingRes.success).toBe(false);
      if (!missingRes.success) expect(missingRes.code).toBe('NOT_FOUND');

      const spy = vi
        .spyOn(templateRepo, 'createQuestionnaireTemplate')
        .mockRejectedValueOnce(new Error('DB write failure'));
      const errRes = await createQuestionnaireTemplateAction(
        {
          name: 'Fail',
          slug: 'fail-slug',
          titleEn: 'Fail',
          titleDe: 'Fehler',
          schemaJson: baseSchema,
        },
        dbClient,
      );
      expect(errRes.success).toBe(false);
      if (!errRes.success) {
        expect(errRes.code).toBe('INTERNAL_ERROR');
        // I1-S01: generic error message without raw internal exception details
        expect(errRes.error).toBe('Failed to create questionnaire template');
        expect(errRes.error).not.toContain('DB write failure');
      }
      spy.mockRestore();

      const updateSpy = vi
        .spyOn(templateRepo, 'updateQuestionnaireTemplate')
        .mockRejectedValueOnce(new Error('DB update error'));
      const updateErrRes = await updateQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000999', name: 'X' },
        dbClient,
      );
      expect(updateErrRes.success).toBe(false);
      if (!updateErrRes.success) {
        expect(updateErrRes.code).toBe('INTERNAL_ERROR');
        expect(updateErrRes.error).toBe('Failed to update questionnaire template');
        expect(updateErrRes.error).not.toContain('DB update error');
      }
      updateSpy.mockRestore();

      const archiveErrRes = await archiveQuestionnaireTemplateAction(
        { id: '01920000-0000-7000-8000-000000000999', isActive: false },
        dbClient,
      );
      expect(archiveErrRes.success).toBe(false);
      if (!archiveErrRes.success) expect(archiveErrRes.code).toBe('NOT_FOUND');
    });
  });
});
