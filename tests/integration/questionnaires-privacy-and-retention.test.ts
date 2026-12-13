import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import type { AuthContext } from '@/server/auth/guards';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireDraft,
  createQuestionnaireFileRecord,
} from '@/server/questionnaires/repo';
import { saveQuestionnaireFile } from '@/server/questionnaires/storage';
import { resetEphemeralTestQuestionnaireTokenKeyForTests } from '@/server/questionnaires/token';
import { collectExportData } from '@/server/privacy/export/registry';
import { generateJsonExport } from '@/server/privacy/export/json';
import { generateHtmlExport } from '@/server/privacy/export/html';
import { dsarExportSchema } from '@/server/privacy/export/schema';
import { eraseSubject } from '@/server/privacy/erasure/service';
import {
  resetErasureProviders,
  resetErasureHoldProviders,
} from '@/server/privacy/erasure/registry';
import { findActiveClientIds, resetActivityProviders } from '@/server/clients/activity';
import { deleteProject } from '@/server/projects/service';
import { runRetentionSweep } from '@/server/retention/sweep';
import { resetPolicies } from '@/server/retention/policy';
import {
  questionnairesErasureProvider,
  questionnairesActivityProvider,
} from '@/server/questionnaires/privacy';
import { planErasure } from '@/server/privacy/erasure/service';
import { buildRetention } from '../../scripts/build-retention.mjs';

describe('TASK-0079: Questionnaires DSAR Export, GDPR Erasure, Project Deletion & Retention Integration (AC-4, AC-5, AC-7)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let tempStorageDir: string;
  const origStorageDir = process.env.QUESTIONNAIRES_STORAGE_DIR;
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

  const sampleSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 200,
      },
      {
        id: 'moodboard',
        type: 'file_upload',
        label_en: 'Reference Moodboard',
        label_de: 'Referenz-Moodboard',
        required: false,
        allowedMimeTypes: ['application/pdf'],
        maxFiles: 5,
        maxFileSizeMb: 10,
      },
    ],
  };

  let inquiryStageId: string;
  let bookedStageId: string;
  let archivedStageId: string;
  let completedStageId: string;

  beforeEach(async () => {
    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-q-privacy-'));
    process.env.QUESTIONNAIRES_STORAGE_DIR = tempStorageDir;
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    resetEphemeralTestQuestionnaireTokenKeyForTests();
    resetErasureProviders();
    resetErasureHoldProviders();
    resetActivityProviders();
    resetPolicies();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    await seedDefaultPipelineStages(dbClient);
    await dbClient.insert(studioSettings).values({
      studio_name: 'Ownlight Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
    });

    const stages = await dbClient.select().from(pipelineStages);
    const findStage = (cat: string): string => {
      const s = stages.find((st) => st.category === cat);
      if (!s) throw new Error(`Missing pipeline stage category ${cat}`);
      return s.id;
    };
    inquiryStageId = findStage('inquiry');
    bookedStageId = findStage('booked');
    archivedStageId = findStage('archived');
    completedStageId = findStage('completed');
  });

  afterEach(async () => {
    if (origStorageDir === undefined) {
      delete process.env.QUESTIONNAIRES_STORAGE_DIR;
    } else {
      process.env.QUESTIONNAIRES_STORAGE_DIR = origStorageDir;
    }
    if (origEncKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = origEncKey;
    }
    resetEphemeralTestQuestionnaireTokenKeyForTests();
    resetErasureProviders();
    resetErasureHoldProviders();
    resetActivityProviders();
    resetPolicies();
    await testDb.destroy();
    await fs.rm(tempStorageDir, { recursive: true, force: true });
  });

  async function seedClientAndProject(opts: {
    displayName: string;
    stageId: string;
    lastActivityAt?: Date;
  }): Promise<{ clientId: string; contactId: string; projectId: string }> {
    const now = opts.lastActivityAt ?? new Date();
    const [client] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: opts.displayName,
        preferredLocale: 'en',
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!client) throw new Error('Failed to create client');

    const [contact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: opts.displayName,
        email: `${client.id}@example.com`,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!contact) throw new Error('Failed to create contact');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        stageId: opts.stageId,
        title: `${opts.displayName} Shoot`,
        projectTypeKey: 'wedding',
        currency: 'EUR',
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!project) throw new Error('Failed to create project');

    return { clientId: client.id, contactId: contact.id, projectId: project.id };
  }

  async function attachPdfFile(
    questionnaireId: string,
    fileId: string,
    filename = 'venue-plan.pdf',
  ): Promise<{ storageKey: string; diskPath: string }> {
    const pdfBytes = Buffer.from('%PDF-1.7\n%Test questionnaire attachment\n%%EOF\n', 'utf8');
    const saved = await saveQuestionnaireFile({
      questionnaireId,
      fileId,
      rawBuffer: pdfBytes,
      storageDir: tempStorageDir,
    });
    await createQuestionnaireFileRecord(
      {
        id: fileId,
        questionnaireId,
        fieldId: 'moodboard',
        originalFilename: filename,
        mimeType: saved.mimeType,
        byteSize: saved.byteSize,
        sha256: saved.sha256,
        storageKey: saved.storageKey,
        exifStripped: saved.exifStripped,
      },
      ownerAuth,
      dbClient,
    );
    return {
      storageKey: saved.storageKey,
      diskPath: path.resolve(tempStorageDir, saved.storageKey),
    };
  }

  it('AC-4: collectExportData includes questionnaires category in JSON & EN/DE HTML exports while omitting secrets and storage_key', async () => {
    const { clientId, contactId, projectId } = await seedClientAndProject({
      displayName: 'Clara Meyer',
      stageId: completedStageId,
    });

    const q = await createQuestionnaireDraft(
      {
        projectId,
        clientId,
        title: 'Wedding Schedule & Shots',
        locale: 'de',
        schemaSnapshot: sampleSchema,
        internalNotes: 'Top secret studio note MUST NOT appear in DSAR',
      },
      ownerAuth,
      dbClient,
    );

    const fileId = '01920000-0000-7000-8000-000000000901';
    const { storageKey } = await attachPdfFile(q.id, fileId, 'schedule-ref.pdf');

    await dbClient
      .update(questionnaireResponses)
      .set({
        draftAnswers: { couple_names: 'Clara & Lukas' },
        draftRevision: 2,
        draftSavedAt: new Date(),
        submittedAnswers: { couple_names: 'Clara & Lukas', moodboard: [fileId] },
        submissionCount: 1,
        submitterIpAnonymized: '198.51.100.0/24',
      })
      .where(eq(questionnaireResponses.questionnaireId, q.id));

    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, q.id));

    const collected = await collectExportData({ contactId }, dbClient);
    expect(collected).not.toBeNull();
    if (!collected) throw new Error('Expected export');

    const qItems = collected.exportData.categories.questionnaires;
    expect(Array.isArray(qItems)).toBe(true);
    expect(qItems).toHaveLength(1);

    const jsonOutput = generateJsonExport(collected.exportData);
    expect(dsarExportSchema.safeParse(JSON.parse(jsonOutput)).success).toBe(true);
    expect(jsonOutput).toContain('Clara & Lukas');
    expect(jsonOutput).toContain('schedule-ref.pdf');
    expect(jsonOutput).toContain('Namen des Paares');
    expect(jsonOutput).not.toContain(q.tokenHash);
    expect(q.tokenEncrypted).toBeTruthy();
    if (q.tokenEncrypted) {
      expect(jsonOutput).not.toContain(q.tokenEncrypted);
    }
    expect(jsonOutput).not.toContain('Top secret studio note');
    expect(jsonOutput).not.toContain(storageKey);

    const htmlDe = generateHtmlExport(collected.exportData, 'de');
    expect(htmlDe).toContain('Fragebögen &amp; Shooting-Planung');
    expect(htmlDe).toContain('Art. 15 Abs. 4 DSGVO');
    expect(htmlDe).toContain('schedule-ref.pdf');
    expect(htmlDe).not.toContain(storageKey);
  });

  it('AC-5: executeSubjectErasure respects active project holds, then purges questionnaire DB rows and storage files once archived; deleteProject() also deletes storage files', async () => {
    // 1. Client with an active booked project cannot be erased yet
    const activeClient = await seedClientAndProject({
      displayName: 'Active Client',
      stageId: bookedStageId,
    });
    const qActive = await createQuestionnaireDraft(
      {
        projectId: activeClient.projectId,
        clientId: activeClient.clientId,
        title: 'Booked Wedding Questionnaire',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    const activeFile = await attachPdfFile(
      qActive.id,
      '01920000-0000-7000-8000-000000000911',
      'active-file.pdf',
    );
    await expect(fs.access(activeFile.diskPath)).resolves.toBeUndefined();

    const blocked = await eraseSubject(
      { kind: 'client', clientId: activeClient.clientId },
      { actor: { actorType: 'owner', actorId: ownerAuth.user.id } },
      dbClient,
    );
    expect(blocked.success).toBe(false);
    if (!blocked.success) {
      expect(blocked.code).toBe('ERASURE_BLOCKED');
    }
    await expect(fs.access(activeFile.diskPath)).resolves.toBeUndefined();

    // 2. Move project to completed -> no 10-year hold on questionnaires -> erasure deletes DB + storage files
    await dbClient
      .update(projects)
      .set({ stageId: completedStageId })
      .where(eq(projects.id, activeClient.projectId));

    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, qActive.id));

    // Verify planErasure counts questionnaire and handles contact/lead subjects cleanly
    const plan = await planErasure({ kind: 'client', clientId: activeClient.clientId }, dbClient);
    expect(plan?.categoryCounts.questionnaires).toBe(1);
    expect(
      await questionnairesErasureProvider.plan({ kind: 'lead', leadId: 'lead-1' }, dbClient),
    ).toBe(0);
    expect(
      await questionnairesErasureProvider.erase(
        { kind: 'contact', contactId: 'ct-1', clientId: activeClient.clientId },
        dbClient,
      ),
    ).toBe(0);
    expect(await questionnairesActivityProvider.activeClientIds(dbClient, new Date(), [])).toEqual(
      [],
    );

    const erased = await eraseSubject(
      { kind: 'client', clientId: activeClient.clientId },
      { actor: { actorType: 'owner', actorId: ownerAuth.user.id } },
      dbClient,
    );
    expect(erased.success).toBe(true);
    if (erased.success) {
      expect(erased.categoryCounts.questionnaires).toBe(1);
    }

    await expect(fs.access(activeFile.diskPath)).rejects.toThrow();
    expect(
      await dbClient
        .select()
        .from(questionnaires)
        .where(eq(questionnaires.clientId, activeClient.clientId)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(questionnaireFiles)
        .where(eq(questionnaireFiles.clientId, activeClient.clientId)),
    ).toHaveLength(0);

    // 3. deleteProject() cleans up private questionnaire storage files before SQL cascade
    const projDeleteClient = await seedClientAndProject({
      displayName: 'Project Delete Client',
      stageId: inquiryStageId,
    });
    const qProjDel = await createQuestionnaireDraft(
      {
        projectId: projDeleteClient.projectId,
        clientId: projDeleteClient.clientId,
        title: 'To Be Deleted With Project',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    const projDelFile = await attachPdfFile(
      qProjDel.id,
      '01920000-0000-7000-8000-000000000912',
      'delete-project-file.pdf',
    );
    await expect(fs.access(projDelFile.diskPath)).resolves.toBeUndefined();

    const delRes = await deleteProject(projDeleteClient.projectId, ownerAuth.user.id, dbClient);
    expect(delRes.success).toBe(true);
    await expect(fs.access(projDelFile.diskPath)).rejects.toThrow();
    expect(
      await dbClient.select().from(questionnaires).where(eq(questionnaires.id, qProjDel.id)),
    ).toHaveLength(0);
  });

  it('AC-7: stale-questionnaires retention prunes >12m unsubmitted on inquiry/archived projects, questionnairesActivityProvider protects active clients, and build:retention bundles with zero next/headers', async () => {
    const now = new Date('2026-12-13T10:00:00.000Z');
    const oldDate = new Date('2025-06-01T10:00:00.000Z'); // > 12 months ago
    const recentDate = new Date('2026-11-01T10:00:00.000Z'); // < 12 months ago

    // 1. Stale draft on 'inquiry' project -> MUST BE PRUNED (DB + storage)
    const staleInquiry = await seedClientAndProject({
      displayName: 'Stale Inquiry Client',
      stageId: inquiryStageId,
      lastActivityAt: oldDate,
    });
    const qStaleInquiry = await createQuestionnaireDraft(
      {
        projectId: staleInquiry.projectId,
        clientId: staleInquiry.clientId,
        title: 'Stale Inquiry Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    const staleFile1 = await attachPdfFile(
      qStaleInquiry.id,
      '01920000-0000-7000-8000-000000000921',
      'stale1.pdf',
    );
    await dbClient
      .update(questionnaires)
      .set({ status: 'in_progress', updatedAt: oldDate, createdAt: oldDate })
      .where(eq(questionnaires.id, qStaleInquiry.id));

    // 2. Stale expired on 'archived' project -> MUST BE PRUNED (DB + storage)
    const staleArchived = await seedClientAndProject({
      displayName: 'Stale Archived Client',
      stageId: archivedStageId,
      lastActivityAt: oldDate,
    });
    const qStaleArchived = await createQuestionnaireDraft(
      {
        projectId: staleArchived.projectId,
        clientId: staleArchived.clientId,
        title: 'Stale Expired Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    const staleFile2 = await attachPdfFile(
      qStaleArchived.id,
      '01920000-0000-7000-8000-000000000922',
      'stale2.pdf',
    );
    await dbClient
      .update(questionnaires)
      .set({ status: 'expired', updatedAt: oldDate, createdAt: oldDate })
      .where(eq(questionnaires.id, qStaleArchived.id));

    // 3. Old completed questionnaire on 'archived' project -> MUST NOT BE PRUNED by stale-questionnaires
    const qCompletedArchived = await createQuestionnaireDraft(
      {
        projectId: staleArchived.projectId,
        clientId: staleArchived.clientId,
        title: 'Completed Archived Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    await dbClient
      .update(questionnaires)
      .set({
        status: 'completed',
        submittedAt: oldDate,
        updatedAt: oldDate,
        createdAt: oldDate,
      })
      .where(eq(questionnaires.id, qCompletedArchived.id));

    // 4. Old unsubmitted questionnaire on 'booked' project -> MUST NOT BE PRUNED
    const bookedClient = await seedClientAndProject({
      displayName: 'Booked Client',
      stageId: bookedStageId,
      lastActivityAt: oldDate,
    });
    const qBookedOld = await createQuestionnaireDraft(
      {
        projectId: bookedClient.projectId,
        clientId: bookedClient.clientId,
        title: 'Booked Old Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    await dbClient
      .update(questionnaires)
      .set({ status: 'sent', updatedAt: oldDate, createdAt: oldDate })
      .where(eq(questionnaires.id, qBookedOld.id));

    // 5. Recent autosave/submit protects client in findActiveClientIds even on archived project with old client.lastActivityAt
    const activeViaAutosave = await seedClientAndProject({
      displayName: 'Autosave Active Client',
      stageId: archivedStageId,
      lastActivityAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    const qRecentSave = await createQuestionnaireDraft(
      {
        projectId: activeViaAutosave.projectId,
        clientId: activeViaAutosave.clientId,
        title: 'Recent Autosave Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    await dbClient
      .update(questionnaireResponses)
      .set({ draftSavedAt: recentDate })
      .where(eq(questionnaireResponses.questionnaireId, qRecentSave.id));

    const activeViaSubmit = await seedClientAndProject({
      displayName: 'Submit Active Client',
      stageId: archivedStageId,
      lastActivityAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    const qRecentSubmit = await createQuestionnaireDraft(
      {
        projectId: activeViaSubmit.projectId,
        clientId: activeViaSubmit.clientId,
        title: 'Recent Submit Form',
        schemaSnapshot: sampleSchema,
      },
      ownerAuth,
      dbClient,
    );
    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: recentDate })
      .where(eq(questionnaires.id, qRecentSubmit.id));

    const activeIds = await findActiveClientIds(dbClient, new Date('2026-01-01T00:00:00.000Z'), [
      staleArchived.clientId,
      activeViaAutosave.clientId,
      activeViaSubmit.clientId,
    ]);
    expect(activeIds.has(activeViaAutosave.clientId)).toBe(true);
    expect(activeIds.has(activeViaSubmit.clientId)).toBe(true);
    expect(activeIds.has(staleArchived.clientId)).toBe(false);

    // Run stale-questionnaires retention sweep
    const sweepResult = await runRetentionSweep({
      client: dbClient,
      policyIds: ['stale-questionnaires'],
      now,
    });

    const staleResult = sweepResult.policies.find((p) => p.policyId === 'stale-questionnaires');
    expect(staleResult).toBeDefined();
    expect(staleResult?.deletedCount).toBe(2);

    // Stale rows & files deleted
    expect(
      await dbClient.select().from(questionnaires).where(eq(questionnaires.id, qStaleInquiry.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(questionnaires).where(eq(questionnaires.id, qStaleArchived.id)),
    ).toHaveLength(0);
    await expect(fs.access(staleFile1.diskPath)).rejects.toThrow();
    await expect(fs.access(staleFile2.diskPath)).rejects.toThrow();

    // Completed & booked rows preserved
    expect(
      await dbClient
        .select()
        .from(questionnaires)
        .where(eq(questionnaires.id, qCompletedArchived.id)),
    ).toHaveLength(1);
    expect(
      await dbClient.select().from(questionnaires).where(eq(questionnaires.id, qBookedOld.id)),
    ).toHaveLength(1);

    // Verify build:retention bundles worker.mjs cleanly with zero next/headers imports
    await buildRetention();
    const workerBundlePath = path.resolve(process.cwd(), 'dist/retention/worker.mjs');
    const workerCode = await fs.readFile(workerBundlePath, 'utf8');
    expect(workerCode).toContain('stale-questionnaires');
    expect(workerCode).not.toMatch(/from\s+["']next\/headers["']/);
    expect(workerCode).not.toContain('next/headers');
  });
});
