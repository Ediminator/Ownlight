import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import * as schema from '@/server/db/schema';
import {
  questionnaireTemplates,
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { clients } from '@/server/db/schema/clients';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { seedDatabase } from '@/server/db/seed';
import { seedQuestionnaireTemplates } from '@/server/questionnaires/seed-templates';
import { questionnaireFormSchema } from '@/lib/questionnaires/schema';
import { computeSchemaSha256 } from '@/server/questionnaires/validation';
import { validateAndSanitizeMetadata, AuditMetadataValidationError } from '@/server/audit';
import { ACTION_METADATA_ALLOWLIST } from '@/server/audit/allowlist';
import { getTimelineEventType } from '@/server/timeline/registry';
import { recordTimelineEvent } from '@/server/timeline/service';

describe('Questionnaires Schema, Seed, Audit & Privacy Integration Tests (TASK-0077)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
  });

  afterEach(async () => {
    await testDb.destroy();
  });

  it('AC-1: creates questionnaire tables with foreign keys, status/locale checks, unique constraints, and indexes', async () => {
    // Exported via src/server/db/schema/index.ts
    expect(schema.questionnaireTemplates).toBeDefined();
    expect(schema.questionnaires).toBeDefined();
    expect(schema.questionnaireResponses).toBeDefined();
    expect(schema.questionnaireFiles).toBeDefined();

    // Seed or reuse pipeline stage + client + project
    let [stage] = await dbClient.select().from(pipelineStages).limit(1);
    if (!stage) {
      [stage] = await dbClient
        .insert(pipelineStages)
        .values({
          id: '01920000-0000-7000-8000-000000000001',
          key: 'inquiry',
          name: 'Inquiry',
          position: 1,
          category: 'inquiry',
        })
        .returning();
    }

    if (!stage) throw new Error('Expected pipeline stage');

    const [client] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Test Client',
        preferredLocale: 'en',
      })
      .returning();
    if (!client) throw new Error('Expected inserted client');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        stageId: stage.id,
        title: 'Test Wedding',
        projectTypeKey: 'wedding',
      })
      .returning();
    if (!project) throw new Error('Expected inserted project');

    const formDef = questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'notes',
          type: 'short_text',
          label_en: 'Notes',
          label_de: 'Notizen',
        },
      ],
    });
    const sha = computeSchemaSha256(formDef);

    // Check questionnaires_status_check enforcement
    let statusCheckError: unknown;
    try {
      await dbClient.insert(questionnaires).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Invalid Status Q',
        locale: 'en',
        status: 'invalid_status' as 'draft',
        schemaSnapshot: formDef,
        schemaSha256: sha,
        tokenHash: 'a'.repeat(64),
      });
    } catch (err) {
      statusCheckError = err;
    }
    expect(statusCheckError).toBeDefined();
    expect((statusCheckError as { cause?: Error }).cause?.message ?? '').toMatch(
      /questionnaires_status_check/,
    );

    // Check questionnaires_locale_check enforcement
    let localeCheckError: unknown;
    try {
      await dbClient.insert(questionnaires).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Invalid Locale Q',
        locale: 'fr' as 'en',
        status: 'draft',
        schemaSnapshot: formDef,
        schemaSha256: sha,
        tokenHash: 'b'.repeat(64),
      });
    } catch (err) {
      localeCheckError = err;
    }
    expect(localeCheckError).toBeDefined();
    expect((localeCheckError as { cause?: Error }).cause?.message ?? '').toMatch(
      /questionnaires_locale_check/,
    );

    // Valid insert across questionnaires, questionnaire_responses, and questionnaire_files
    const [q] = await dbClient
      .insert(questionnaires)
      .values({
        projectId: project.id,
        clientId: client.id,
        title: 'Valid Questionnaire',
        locale: 'de',
        status: 'draft',
        schemaSnapshot: formDef,
        schemaSha256: sha,
        tokenHash: 'c'.repeat(64),
      })
      .returning();
    if (!q) throw new Error('Expected inserted questionnaire');

    await dbClient.insert(questionnaireResponses).values({
      questionnaireId: q.id,
      draftAnswers: { notes: 'Sample' },
      draftRevision: 1,
    });

    await dbClient.insert(questionnaireFiles).values({
      questionnaireId: q.id,
      clientId: client.id,
      fieldId: 'notes',
      originalFilename: 'floorplan.pdf',
      mimeType: 'application/pdf',
      byteSize: 1024,
      sha256: 'd'.repeat(64),
      storageKey: `questionnaires/2026/${q.id}/file-1.pdf`,
      exifStripped: false,
    });

    // Duplicate token_hash fails
    await expect(
      dbClient.insert(questionnaires).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Duplicate Token',
        locale: 'en',
        status: 'draft',
        schemaSnapshot: formDef,
        schemaSha256: sha,
        tokenHash: 'c'.repeat(64),
      }),
    ).rejects.toThrow();

    // Deleting client directly is restricted while questionnaire exists (onDelete: 'restrict')
    await expect(dbClient.delete(clients).where(eq(clients.id, client.id))).rejects.toThrow();

    // Deleting project cascades to questionnaires -> responses & files
    await dbClient.delete(projects).where(eq(projects.id, project.id));
    expect(await dbClient.select().from(questionnaires)).toHaveLength(0);
    expect(await dbClient.select().from(questionnaireResponses)).toHaveLength(0);
    expect(await dbClient.select().from(questionnaireFiles)).toHaveLength(0);

    // Verify indexes exist in pg_indexes
    const indexRes = await testDb.client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename IN ('questionnaire_templates', 'questionnaires', 'questionnaire_responses', 'questionnaire_files')`,
    );
    const indexNames = new Set(indexRes.rows.map((r) => r.indexname));
    expect(indexNames.has('questionnaire_templates_slug_idx')).toBe(true);
    expect(indexNames.has('questionnaire_templates_project_type_key_idx')).toBe(true);
    expect(indexNames.has('questionnaires_project_id_idx')).toBe(true);
    expect(indexNames.has('questionnaires_client_id_idx')).toBe(true);
    expect(indexNames.has('questionnaires_token_hash_idx')).toBe(true);
    expect(indexNames.has('questionnaires_status_idx')).toBe(true);
    expect(indexNames.has('questionnaire_responses_questionnaire_id_idx')).toBe(true);
    expect(indexNames.has('questionnaire_files_questionnaire_id_idx')).toBe(true);
    expect(indexNames.has('questionnaire_files_client_id_idx')).toBe(true);
  });

  it('AC-5: seedDatabase() seeds the 3 bilingual starter templates idempotently with valid schemas and zero duplicates', async () => {
    const first = await seedDatabase(dbClient);
    expect(first.questionnairesResult.seededTemplates).toBe(3);

    const second = await seedDatabase(dbClient);
    expect(second.questionnairesResult.seededTemplates).toBe(0);

    const directRepeat = await seedQuestionnaireTemplates(dbClient);
    expect(directRepeat.seededTemplates).toBe(0);

    const templates = await dbClient.select().from(questionnaireTemplates);
    expect(templates).toHaveLength(3);

    const slugs = templates.map((t) => t.slug);
    expect(slugs).toContain('wedding-day-timeline');
    expect(slugs).toContain('family-shot-list');
    expect(slugs).toContain('portrait-session-preferences');

    for (const tpl of templates) {
      expect(tpl.isSystem).toBe(true);
      expect(tpl.isActive).toBe(true);
      expect(tpl.titleEn.length).toBeGreaterThan(0);
      expect(tpl.titleDe.length).toBeGreaterThan(0);
      expect(questionnaireFormSchema.safeParse(tpl.schemaJson).success).toBe(true);
    }
  });

  it('AC-6: registers questionnaire audit actions and timeline events with strict non-PII allowlists', async () => {
    const expectedAuditActions = [
      'questionnaire_template.created',
      'questionnaire_template.updated',
      'questionnaire_template.deleted',
      'questionnaire.created',
      'questionnaire.updated',
      'questionnaire.sent',
      'questionnaire.reminded',
      'questionnaire.revoked',
      'questionnaire.autosaved',
      'questionnaire.submitted',
      'questionnaire.reopened',
      'questionnaire.timeline_synced',
      'questionnaire.archived',
      'questionnaire.file_uploaded',
      'questionnaire.file_deleted',
    ];

    for (const action of expectedAuditActions) {
      const allowed = ACTION_METADATA_ALLOWLIST.get(action);
      expect(allowed, `Missing audit action: ${action}`).toBeDefined();
      expect(allowed).not.toContain('answers');
      expect(allowed).not.toContain('draft_answers');
      expect(allowed).not.toContain('submitted_answers');
      expect(allowed).not.toContain('client_name');
      expect(allowed).not.toContain('original_filename');
      expect(allowed).not.toContain('email');
    }

    // Valid non-PII metadata succeeds
    expect(
      validateAndSanitizeMetadata('questionnaire.submitted', 'token', {
        questionnaire_id: '01920000-0000-7000-8000-000000000501',
        project_id: '01920000-0000-7000-8000-000000000502',
        client_id: '01920000-0000-7000-8000-000000000503',
        submission_count: 1,
        answered_field_count: 6,
      }),
    ).toBeDefined();

    // Unallowlisted PII metadata throws
    expect(() =>
      validateAndSanitizeMetadata('questionnaire.submitted', 'owner', {
        questionnaire_id: '01920000-0000-7000-8000-000000000501',
        client_name: 'Alice Example',
        answers: { secret: 'allergies' },
      }),
    ).toThrow(AuditMetadataValidationError);

    // Timeline registry checks
    const timelineEvents = [
      { type: 'questionnaire.sent', key: 'questionnaire_sent' },
      { type: 'questionnaire.submitted', key: 'questionnaire_submitted' },
      { type: 'questionnaire.reopened', key: 'questionnaire_reopened' },
    ];

    const enMessages = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'messages/en.json'), 'utf8'),
    ) as { clients?: { timeline?: { events?: Record<string, string> } } };
    const deMessages = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'messages/de.json'), 'utf8'),
    ) as { clients?: { timeline?: { events?: Record<string, string> } } };
    const enEvents = new Map(Object.entries(enMessages.clients?.timeline?.events ?? {}));
    const deEvents = new Map(Object.entries(deMessages.clients?.timeline?.events ?? {}));

    const [client] = await dbClient
      .insert(clients)
      .values({ kind: 'person', displayName: 'Timeline Client', preferredLocale: 'en' })
      .returning();
    if (!client) throw new Error('Expected timeline client');

    for (const evt of timelineEvents) {
      const def = getTimelineEventType(evt.type);
      expect(def).toBeDefined();
      expect(def?.dataKeys).toEqual(['questionnaire_id']);
      expect(def?.messageKey).toBe(`clients.timeline.events.${evt.key}`);
      expect(enEvents.has(evt.key)).toBe(true);
      expect(deEvents.has(evt.key)).toBe(true);

      const recorded = await recordTimelineEvent(dbClient, {
        clientId: client.id,
        type: evt.type,
        actorType: 'owner',
        data: { questionnaire_id: '01920000-0000-7000-8000-000000000501' },
      });
      expect(recorded).toBeDefined();

      await expect(
        recordTimelineEvent(dbClient, {
          clientId: client.id,
          type: evt.type,
          actorType: 'owner',
          data: { questionnaire_id: '01920000-0000-7000-8000-000000000501', client_name: 'PII' },
        }),
      ).rejects.toThrow(/not allowed/);
    }
  });

  it('AC-7: ADR-0020 is accepted and data-inventory.md replaces questionnaire_answers.* placeholder with questionnaire tables', () => {
    const adrPath = path.resolve(process.cwd(), 'docs/architecture/adr/0020-questionnaires.md');
    expect(fs.existsSync(adrPath)).toBe(true);
    const adrContent = fs.readFileSync(adrPath, 'utf8');
    expect(adrContent).toMatch(/Status:\s*Accepted\s*\(2026-12-13\)/);

    const inventoryPath = path.resolve(process.cwd(), 'docs/privacy/data-inventory.md');
    const inventoryContent = fs.readFileSync(inventoryPath, 'utf8');
    expect(inventoryContent).not.toContain('questionnaire_answers.*');
    expect(inventoryContent).toContain('questionnaires.');
    expect(inventoryContent).toContain('questionnaire_responses.');
    expect(inventoryContent).toContain('questionnaire_files.');
  });
});
