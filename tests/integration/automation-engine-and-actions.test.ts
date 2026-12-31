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

import { eq, count } from 'drizzle-orm';
import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients, clientContacts, clientAddresses } from '@/server/db/schema/clients';
import { consentRecords } from '@/server/db/schema/consents';
import {
  pipelineStages,
  projects,
  shoots,
  shootLocations,
  projectTasks,
} from '@/server/db/schema/projects';
import { contracts } from '@/server/db/schema/contracts';
import { questionnaires } from '@/server/db/schema/questionnaires';
import {
  emailTemplates,
  workflowAutomations,
  automationRuns,
  emailMessages,
} from '@/server/db/schema/automations';
import { contractTemplates } from '@/server/db/schema/contracts';
import { questionnaireTemplates } from '@/server/db/schema/questionnaires';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { generateUuidV7 } from '@/lib/id';
import * as automationActions from '@/server/automations/actions';
import {
  createAutomationAction,
  updateAutomationAction,
  getAutomationAction,
  listAutomationsAction,
  deleteAutomationAction,
  pauseAutomationAction,
  resumeAutomationAction,
  cancelPendingRunsAction,
  cancelAutomationRunAction,
  retryAutomationRunAction,
  simulateAutomationRuleAction,
  listAutomationRunsAction,
  listEmailMessagesAction,
} from '@/server/automations/actions';
import {
  resumeAutomationService,
  listAutomationsService,
  listAutomationRunsService,
  listEmailMessagesService,
  listAutomationProjectOptionsService,
  getPendingAutomationRunCountsService,
} from '@/server/automations/service';
import { getPendingAutomationRunCounts } from '@/server/automations/repo';
import {
  handleDomainTriggerEvent,
  scheduleShootDateAutomations,
  reconcileShootDateAutomations,
  cancelProjectScheduledRuns,
  executeClaimedAutomationRun,
} from '@/server/automations/engine';

describe('TASK-0099: Workflow Automation Engine, Cycle Guards, Pause/Resume, and Dry-Run Integration (AC-2, AC-3, AC-4, AC-5, AC-6)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let stages: { id: string; key: string; name: string; category: string }[];
  let stageInquiryId: string;
  let stageBookedId: string;
  let stageInProgressId: string;
  let stageReviewId: string;
  let stageCompletedId: string;
  let stageArchivedId: string;
  let clientId: string;
  let primaryContactId: string;
  let secondaryContactId: string;
  let projectId: string;
  let transactionalTemplateId: string;
  let marketingTemplateId: string;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    (globalThis as unknown as { db: DbClient | undefined }).db = dbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    const [createdOwner] = await dbClient
      .insert(user)
      .values({
        name: 'Studio Owner',
        email: 'owner@example.org',
        emailVerified: true,
        role: 'owner',
      })
      .returning();
    if (!createdOwner) throw new Error('Failed to create owner');
    ownerUser = createdOwner;

    const sessionResult = await createSession(ownerUser.id, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionResult.token);

    await seedDefaultPipelineStages(dbClient);
    stages = await dbClient
      .select({
        id: pipelineStages.id,
        key: pipelineStages.key,
        name: pipelineStages.name,
        category: pipelineStages.category,
      })
      .from(pipelineStages);

    const byKey = new Map(stages.map((s) => [s.key, s.id]));
    const archivedStage = stages.find((s) => s.category === 'archived');
    const getStageId = (key: string, fallbackIndex: number): string => {
      const id = byKey.get(key) ?? stages.at(fallbackIndex)?.id;
      if (!id) throw new Error(`Missing pipeline stage: ${key}`);
      return id;
    };
    stageInquiryId = getStageId('inquiry', 0);
    stageBookedId = getStageId('booked', 1);
    stageInProgressId = getStageId('in_progress', 2);
    stageReviewId = getStageId('review', 3);
    stageCompletedId = getStageId('completed', 4);
    stageArchivedId = archivedStage?.id ?? getStageId('archived', stages.length - 1);

    const [createdClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Emma & Liam',
        preferredLocale: 'en',
      })
      .returning();
    if (!createdClient) throw new Error('Failed to create client');
    clientId = createdClient.id;

    const [c1] = await dbClient
      .insert(clientContacts)
      .values({
        clientId,
        givenName: 'Emma',
        familyName: 'Meyer',
        email: 'emma@example.com',
        emailNormalized: 'emma@example.com',
        isPrimary: true,
      })
      .returning();
    if (!c1) throw new Error('Failed to create primary contact');
    primaryContactId = c1.id;

    const [c2] = await dbClient
      .insert(clientContacts)
      .values({
        clientId,
        givenName: 'Liam',
        familyName: 'Meyer',
        email: 'liam@example.com',
        emailNormalized: 'liam@example.com',
        isPrimary: false,
      })
      .returning();
    if (!c2) throw new Error('Failed to create secondary contact');
    secondaryContactId = c2.id;

    const [createdProject] = await dbClient
      .insert(projects)
      .values({
        clientId,
        stageId: stageBookedId,
        title: 'Berlin Botanical Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 350_000,
      })
      .returning();
    if (!createdProject) throw new Error('Failed to create project');
    projectId = createdProject.id;

    const [txTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'shoot-reminder-tx',
        name: 'Shoot Reminder',
        category: 'transactional',
        subjectEn: 'Reminder for {{project.title}} — {{client.name}}',
        subjectDe: 'Erinnerung für {{project.title}} — {{client.name}}',
        bodyEn: 'Hi {{client.name}}, your shoot is on **{{shoot.date}}**.',
        bodyDe: 'Hallo {{client.name}}, dein Shooting ist am **{{shoot.date}}**.',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!txTpl) throw new Error('Failed to create transactional template');
    transactionalTemplateId = txTpl.id;

    const [mktTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'anniversary-offer-mkt',
        name: 'Anniversary Offer',
        category: 'marketing',
        subjectEn: 'Special offer for {{client.name}}',
        subjectDe: 'Besonderes Angebot für {{client.name}}',
        bodyEn: 'Hello {{client.name}}, book your anniversary session!',
        bodyDe: 'Hallo {{client.name}}, buche dein Jubiläumsshooting!',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!mktTpl) throw new Error('Failed to create marketing template');
    marketingTemplateId = mktTpl.id;
  });

  afterEach(async () => {
    (globalThis as unknown as { db: DbClient | undefined }).db = undefined;
    await testDb.destroy();
  });

  it('AC-6: unauthenticated callers invoking every action in automations/actions.ts fail closed with UNAUTHENTICATED', async () => {
    mockCookiesStore.clear();
    const dummyUuid = '01920000-0000-7000-8000-000000000001';

    const calls: Record<string, () => Promise<{ success: boolean; code?: string }>> = {
      listAutomationsAction: () => listAutomationsAction({}),
      getAutomationAction: () => getAutomationAction({ id: dummyUuid }),
      createAutomationAction: () =>
        createAutomationAction({
          name: 'Test',
          triggerType: 'document_signed',
          triggerConfig: {},
          actionsJson: [{ type: 'create_task', title: 'Prep' }],
        }),
      updateAutomationAction: () => updateAutomationAction({ id: dummyUuid, name: 'Test 2' }),
      deleteAutomationAction: () => deleteAutomationAction({ id: dummyUuid }),
      pauseAutomationAction: () => pauseAutomationAction({ id: dummyUuid }),
      resumeAutomationAction: () => resumeAutomationAction({ id: dummyUuid }),
      cancelPendingRunsAction: () => cancelPendingRunsAction({ id: dummyUuid }),
      cancelAutomationRunAction: () => cancelAutomationRunAction({ runId: dummyUuid }),
      retryAutomationRunAction: () => retryAutomationRunAction({ runId: dummyUuid }),
      simulateAutomationRuleAction: () =>
        simulateAutomationRuleAction({
          triggerType: 'document_signed',
          triggerConfig: {},
          actionsJson: [{ type: 'create_task', title: 'Prep' }],
        }),
      listAutomationRunsAction: () => listAutomationRunsAction({}),
      listEmailMessagesAction: () => listEmailMessagesAction({}),
    };

    const exportedNames = Object.entries(automationActions)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k)
      .sort();
    expect(Object.keys(calls).sort()).toEqual(exportedNames);

    for (const [name, fn] of Object.entries(calls)) {
      const res = await fn();
      expect(res.success, `${name} must fail when unauthenticated`).toBe(false);
      expect(res.code, `${name} must return UNAUTHENTICATED`).toBe('UNAUTHENTICATED');
    }
  });

  it('AC-2: rejects self-loops and multi-rule cycles across create/update/resume with CYCLE_DETECTED and enforces runtime loop guard', async () => {
    // 1. Self-loop rejected on create
    const selfLoopRes = await createAutomationAction({
      name: 'Self Loop',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageBookedId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageBookedId }],
    });
    expect(selfLoopRes.success).toBe(false);
    if (!selfLoopRes.success) {
      expect(selfLoopRes.code).toBe('CYCLE_DETECTED');
      expect(selfLoopRes.cycleStagePath).toEqual([stageBookedId, stageBookedId]);
    }

    // 2. Non-existent stage reference rejected with NOT_FOUND
    const missingStageRes = await createAutomationAction({
      name: 'Missing Stage',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: '01920000-0000-7000-8000-999999999999' },
      actionsJson: [{ type: 'create_task', title: 'Task' }],
    });
    expect(missingStageRes.success).toBe(false);
    if (!missingStageRes.success) {
      expect(missingStageRes.code).toBe('NOT_FOUND');
    }

    // 3. Create enabled A -> B
    const ruleAB = await createAutomationAction({
      name: 'Inquiry -> Booked',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageInquiryId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageBookedId }],
    });
    expect(ruleAB.success).toBe(true);

    // 4. Creating enabled B -> A fails closed with CYCLE_DETECTED
    const enabledBA = await createAutomationAction({
      name: 'Booked -> Inquiry',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageBookedId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageInquiryId }],
    });
    expect(enabledBA.success).toBe(false);
    if (!enabledBA.success) {
      expect(enabledBA.code).toBe('CYCLE_DETECTED');
      expect(enabledBA.cycleStagePath).toEqual([stageInquiryId, stageBookedId, stageInquiryId]);
    }

    // 5. Creating disabled B -> A succeeds (GDPR Art. 25 disabled by default), but enabling via update/resume fails with CYCLE_DETECTED
    const disabledBA = await createAutomationAction({
      name: 'Disabled Booked -> Inquiry',
      isEnabled: false,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageBookedId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageInquiryId }],
    });
    expect(disabledBA.success).toBe(true);
    if (!disabledBA.success) throw new Error('Expected disabled rule creation');

    const updateEnableRes = await updateAutomationAction({
      id: disabledBA.data.id,
      isEnabled: true,
    });
    expect(updateEnableRes.success).toBe(false);
    if (!updateEnableRes.success) {
      expect(updateEnableRes.code).toBe('CYCLE_DETECTED');
    }

    const resumeRes = await resumeAutomationAction({ id: disabledBA.data.id });
    expect(resumeRes.success).toBe(false);
    if (!resumeRes.success) {
      expect(resumeRes.code).toBe('CYCLE_DETECTED');
    }

    // 6. Runtime loop guard: executeClaimedAutomationRun stops visited rule & chainDepth > 3
    if (!ruleAB.success) throw new Error('Expected ruleAB');
    const [insertedVisitedRun] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: ruleAB.data.id,
        automationNameSnapshot: ruleAB.data.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        triggerEntityId: stageInquiryId,
        dedupeKey: `test-visited-${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 1,
        visitedAutomationIds: [ruleAB.data.id],
      })
      .returning();
    if (!insertedVisitedRun) throw new Error('Expected run');

    const visitedExec = await executeClaimedAutomationRun(dbClient, insertedVisitedRun);
    expect(visitedExec.status).toBe('skipped');
    expect(visitedExec.skipReason).toBe('loop_guard');

    const depth4Exec = await executeClaimedAutomationRun(dbClient, {
      ...insertedVisitedRun,
      id: generateUuidV7(),
      chainDepth: 4,
      visitedAutomationIds: [],
    });
    expect(depth4Exec.status).toBe('skipped');
    expect(depth4Exec.skipReason).toBe('loop_guard');

    // 7. Cascading move_stage chain stops when chain_depth > 3
    await dbClient.delete(workflowAutomations);
    const r1 = await createAutomationAction({
      name: 'Chain 1',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageInquiryId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageBookedId }],
    });
    const r2 = await createAutomationAction({
      name: 'Chain 2',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageBookedId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageInProgressId }],
    });
    const r3 = await createAutomationAction({
      name: 'Chain 3',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageInProgressId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageReviewId }],
    });
    const r4 = await createAutomationAction({
      name: 'Chain 4',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageReviewId },
      actionsJson: [{ type: 'move_stage', targetStageId: stageCompletedId }],
    });
    expect(r1.success && r2.success && r3.success && r4.success).toBe(true);
    if (!r1.success || !r2.success || !r3.success || !r4.success)
      throw new Error('Expected chain rules');

    // Trigger depth 0 on r1, then execute r1 -> triggers r2(depth 1) -> r3(depth 2) -> r4(depth 3) -> if r5 at depth 4, blocked!
    const r5 = await createAutomationAction({
      name: 'Chain 5',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageCompletedId },
      actionsJson: [{ type: 'create_task', title: 'Should never be created' }],
    });
    expect(r5.success).toBe(true);
    if (!r5.success) throw new Error('Expected r5');

    await dbClient
      .update(projects)
      .set({ stageId: stageInquiryId })
      .where(eq(projects.id, projectId));

    const trigger0 = await handleDomainTriggerEvent(dbClient, {
      type: 'stage_changed',
      projectId,
      fromStageId: stageArchivedId,
      toStageId: stageInquiryId,
      transitionId: generateUuidV7(),
    });
    expect(trigger0.createdRunIds.length).toBe(1);

    // Step through depths 0, 1, 2, 3
    for (let step = 0; step <= 3; step += 1) {
      const [nextPending] = await dbClient
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.status, 'pending'))
        .limit(1);
      if (!nextPending) break;
      await executeClaimedAutomationRun(dbClient, nextPending);
    }

    // r5 was triggered at chainDepth 4 -> recorded as skipped with skipReason: 'loop_guard' and zero tasks created
    const [r5Run] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, r5.data.id));
    expect(r5Run?.status).toBe('skipped');
    expect(r5Run?.skipReason).toBe('loop_guard');

    const createdTasks = await dbClient
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.projectId, projectId));
    expect(createdTasks.length).toBe(0);
  });

  it('AC-3: pause moves scheduled->held, resume restores <=24h runs and skips >24h stale_window runs, cancel & retry work (A5)', async () => {
    const ruleRes = await createAutomationAction({
      name: 'Shoot Prep Reminder',
      isEnabled: true,
      triggerType: 'days_before_shoot',
      triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
      actionsJson: [{ type: 'create_task', title: 'Confirm timeline' }],
    });
    expect(ruleRes.success).toBe(true);
    if (!ruleRes.success) throw new Error('Expected rule');
    const ruleId = ruleRes.data.id;

    const baseNow = new Date('2027-03-20T10:00:00.000Z');
    const futureScheduledFor = new Date('2027-03-25T08:00:00.000Z'); // still future at resume
    const staleScheduledFor = new Date('2027-03-21T08:00:00.000Z'); // >24h overdue at resume time 2027-03-23T10:00Z

    const [runFuture] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: ruleId,
        automationNameSnapshot: ruleRes.data.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `future-${generateUuidV7()}`,
        status: 'scheduled',
        scheduledFor: futureScheduledFor,
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
        createdAt: baseNow,
        updatedAt: baseNow,
      })
      .returning();
    const [runStale] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: ruleId,
        automationNameSnapshot: ruleRes.data.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `stale-${generateUuidV7()}`,
        status: 'scheduled',
        scheduledFor: staleScheduledFor,
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
        createdAt: baseNow,
        updatedAt: baseNow,
      })
      .returning();
    if (!runFuture || !runStale) throw new Error('Expected runs');

    // 1. Pause -> scheduled transitions to held
    const pauseRes = await pauseAutomationAction({ id: ruleId });
    expect(pauseRes.success).toBe(true);
    if (!pauseRes.success) throw new Error('Expected pause success');
    expect(pauseRes.data.heldRunCount).toBe(2);
    expect(pauseRes.data.automation.isEnabled).toBe(false);
    expect(pauseRes.data.automation.pausedAt).not.toBeNull();

    const [heldFuture] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runFuture.id));
    const [heldStale] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runStale.id));
    expect(heldFuture?.status).toBe('held');
    expect(heldStale?.status).toBe('held');

    // 2. Resume at 2027-03-23T10:00:00Z -> runStale (>24h overdue) becomes skipped(stale_window), runFuture returns to scheduled
    const resumeTime = new Date('2027-03-23T10:00:00.000Z');
    const resumeRes = await resumeAutomationService(
      ruleId,
      { auth: { user: ownerUser as never, authType: 'session', scopes: [] }, client: dbClient },
      dbClient,
      resumeTime,
    );
    expect(resumeRes.automation.isEnabled).toBe(true);
    expect(resumeRes.automation.pausedAt).toBeNull();
    expect(resumeRes.resumedRunCount).toBe(1);
    expect(resumeRes.staleSkippedCount).toBe(1);

    const [afterFuture] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runFuture.id));
    const [afterStale] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runStale.id));
    expect(afterFuture?.status).toBe('scheduled');
    expect(afterStale?.status).toBe('skipped');
    expect(afterStale?.skipReason).toBe('stale_window');

    // 3. Add a held run and invoke cancelPendingRunsAction -> cancels both scheduled and held
    const [extraHeld] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: ruleId,
        automationNameSnapshot: ruleRes.data.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `extra-held-${generateUuidV7()}`,
        status: 'held',
        scheduledFor: futureScheduledFor,
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      })
      .returning();
    if (!extraHeld) throw new Error('Expected extra held');

    const cancelAllRes = await cancelPendingRunsAction({ id: ruleId });
    expect(cancelAllRes.success).toBe(true);
    if (!cancelAllRes.success) throw new Error('Expected cancel all');
    expect(cancelAllRes.data.cancelledRunCount).toBe(2);

    // 4. Individual cancelAutomationRunAction & retryAutomationRunAction
    const [failedRun] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: ruleId,
        automationNameSnapshot: ruleRes.data.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `failed-${generateUuidV7()}`,
        status: 'failed',
        attempts: 5,
        errorCode: 'SMTP_TIMEOUT',
        errorSummary: 'Timed out',
        scheduledFor: futureScheduledFor,
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      })
      .returning();
    if (!failedRun) throw new Error('Expected failed run');

    const retryRes = await retryAutomationRunAction({ runId: failedRun.id });
    expect(retryRes.success).toBe(true);
    if (!retryRes.success) throw new Error('Expected retry');
    expect(retryRes.data.status).toBe('pending');
    expect(retryRes.data.attempts).toBe(0);
    expect(retryRes.data.errorCode).toBeNull();

    const cancelOneRes = await cancelAutomationRunAction({ runId: failedRun.id });
    expect(cancelOneRes.success).toBe(true);
    if (cancelOneRes.success) {
      expect(cancelOneRes.data.status).toBe('cancelled');
    }

    // Cannot retry non-failed run
    const invalidRetry = await retryAutomationRunAction({ runId: failedRun.id });
    expect(invalidRetry.success).toBe(false);
    if (!invalidRetry.success) {
      expect(invalidRetry.code).toBe('INVALID_STATE');
    }
  });

  it('AC-4: simulateAutomationRuleAction evaluates DST schedule, consent suppression, and EN/DE previews with ZERO DB writes', async () => {
    // Create a Berlin shoot crossing DST (2027-03-29 14:00 CEST = 12:00Z)
    await dbClient.insert(shoots).values({
      projectId,
      title: 'Wedding Ceremony',
      startsAt: new Date('2027-03-29T12:00:00.000Z'),
      timezone: 'Europe/Berlin',
    });

    // Grant marketing consent ONLY to secondary contact (Liam), NOT primary contact (Emma)
    await dbClient.insert(consentRecords).values({
      contactId: secondaryContactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2027-01-01',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUser.id,
    });

    const countRows = async () => {
      const [runsC] = await dbClient.select({ c: count() }).from(automationRuns);
      const [outboxC] = await dbClient.select({ c: count() }).from(emailOutbox);
      const [msgC] = await dbClient.select({ c: count() }).from(emailMessages);
      const [taskC] = await dbClient.select({ c: count() }).from(projectTasks);
      const [auditC] = await dbClient.select({ c: count() }).from(auditEvents);
      return {
        runs: runsC?.c ?? 0,
        outbox: outboxC?.c ?? 0,
        messages: msgC?.c ?? 0,
        tasks: taskC?.c ?? 0,
        audits: auditC?.c ?? 0,
      };
    };

    const beforeCounts = await countRows();

    // 1. Dry-run on real project with marketing template and all_contacts
    const simReal = await simulateAutomationRuleAction({
      name: 'Dry Run Marketing',
      triggerType: 'days_before_shoot',
      triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
      actionsJson: [
        { type: 'send_email', templateId: marketingTemplateId, recipientMode: 'all_contacts' },
        { type: 'create_task', title: 'Follow up', dueOffsetDays: -1 },
      ],
      projectId,
    });

    expect(simReal.success).toBe(true);
    if (!simReal.success) throw new Error('Expected simulation success');

    // 2027-03-26 09:00 CET -> 08:00:00Z
    expect(simReal.data.scheduledForUtc).toBe('2027-03-26T08:00:00.000Z');
    expect(simReal.data.scheduledForLocal).toBe('2027-03-26 09:00 (Europe/Berlin)');
    expect(simReal.data.shootTimezone).toBe('Europe/Berlin');
    expect(simReal.data.cycleDetected).toBe(false);

    const emailAction = simReal.data.actionsPreview[0];
    expect(emailAction?.type).toBe('send_email');
    if (emailAction?.type === 'send_email') {
      expect(emailAction.recipients.length).toBe(2);
      const emmaDiag = emailAction.recipients.find((r) => r.contactId === primaryContactId);
      const liamDiag = emailAction.recipients.find((r) => r.contactId === secondaryContactId);
      expect(emmaDiag?.consentStatus).toBe('missing');
      expect(emmaDiag?.wouldSend).toBe(false);
      expect(emmaDiag?.suppressionReason).toBe('missing_marketing_consent');
      expect(liamDiag?.consentStatus).toBe('granted');
      expect(liamDiag?.wouldSend).toBe(true);

      // Dual-mode EN/DE previews preserve '&' in plain-text/subject and escape in HTML + include opt-out footer
      expect(emailAction.en?.subject).toBe('Special offer for Emma & Liam');
      expect(emailAction.en?.text).toContain('Hello Emma & Liam');
      expect(emailAction.en?.text).toContain('opt out');
      expect(emailAction.en?.html).toContain('Emma &amp; Liam');
      expect(emailAction.de?.subject).toBe('Besonderes Angebot für Emma & Liam');
      expect(emailAction.de?.text).toContain('Hallo Emma & Liam');
      expect(emailAction.de?.text).toContain('antworten Sie einfach');
    }

    // 2. Dry-run on synthetic sample (no projectId)
    const simSynthetic = await simulateAutomationRuleAction({
      triggerType: 'days_before_shoot',
      triggerConfig: { offsetDays: 2, sendTimeLocal: '10:30' },
      actionsJson: [
        {
          type: 'send_email',
          templateId: transactionalTemplateId,
          recipientMode: 'primary_contact',
        },
      ],
    });
    expect(simSynthetic.success).toBe(true);
    if (simSynthetic.success) {
      expect(simSynthetic.data.wouldExecute).toBe(true);
      expect(simSynthetic.data.scheduledForUtc).not.toBeNull();
    }

    // Zero writes invariant across all tables
    const afterCounts = await countRows();
    expect(afterCounts).toEqual(beforeCounts);
  });

  it('AC-5: dedupe_key prevents duplicate event/shoot runs, A3 requires signed status, shoot reschedule reconciles, and execution writes zero-PII outbox + metadata email_messages', async () => {
    const docRule = await createAutomationAction({
      name: 'On Contract Signed',
      isEnabled: true,
      triggerType: 'document_signed',
      triggerConfig: { contractTemplateId: null },
      actionsJson: [
        { type: 'send_email', templateId: marketingTemplateId, recipientMode: 'all_contacts' },
        { type: 'create_task', title: 'Prepare welcome pack', dueOffsetDays: 1 },
      ],
    });
    expect(docRule.success).toBe(true);
    if (!docRule.success) throw new Error('Expected docRule');

    const contractId = generateUuidV7();

    // 1. A3: partial signed_by_client MUST NOT fire document_signed
    const partialRes = await handleDomainTriggerEvent(dbClient, {
      type: 'document_signed',
      projectId,
      contractId,
      contractStatus: 'signed_by_client',
    });
    expect(partialRes.matchedCount).toBe(0);
    expect(partialRes.createdRunIds.length).toBe(0);

    // 2. Full 'signed' fires once; duplicate call is ignored by dedupe_key
    const signed1 = await handleDomainTriggerEvent(dbClient, {
      type: 'document_signed',
      projectId,
      contractId,
      contractStatus: 'signed',
    });
    const signed2 = await handleDomainTriggerEvent(dbClient, {
      type: 'document_signed',
      projectId,
      contractId,
      contractStatus: 'signed',
    });
    expect(signed1.createdRunIds.length).toBe(1);
    expect(signed2.createdRunIds.length).toBe(0);

    // Grant marketing consent to Liam (secondary), leave Emma (primary) without consent
    await dbClient.insert(consentRecords).values({
      contactId: secondaryContactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-01-01',
      method: 'email',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUser.id,
    });

    // Execute the pending run
    const signedRunId = signed1.createdRunIds[0];
    if (!signedRunId) throw new Error('Expected signedRunId');
    const [pendingRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, signedRunId));
    if (!pendingRun) throw new Error('Expected pendingRun');

    const execRes = await executeClaimedAutomationRun(dbClient, pendingRun);
    expect(execRes.status).toBe('succeeded');

    // Verify project_task created
    const tasks = await dbClient
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.projectId, projectId));
    expect(tasks.length).toBe(1);
    expect(tasks[0]?.title).toBe('Prepare welcome pack');

    // Verify email_messages: Emma suppressed (missing_marketing_consent), Liam queued
    const msgs = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.automationRunId, pendingRun.id));
    expect(msgs.length).toBe(2);
    const emmaMsg = msgs.find((m) => m.contactId === primaryContactId);
    const liamMsg = msgs.find((m) => m.contactId === secondaryContactId);
    expect(emmaMsg?.status).toBe('suppressed');
    expect(emmaMsg?.suppressionReason).toBe('missing_marketing_consent');
    expect(liamMsg?.status).toBe('queued');

    // Verify email_outbox: zero copied PII (recipient is null, payload has only IDs/enums)
    const outboxRows = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.automationRunId, pendingRun.id));
    expect(outboxRows.length).toBe(1);
    expect(outboxRows[0]?.kind).toBe('automation_email');
    expect(outboxRows[0]?.recipient).toBeNull();
    expect(outboxRows[0]?.payload).toEqual({
      actionIndex: 0,
      recipientMode: 'all_contacts',
      contactId: secondaryContactId,
      emailMessageId: liamMsg?.id,
    });

    // Verify listAutomationRunsAction & listEmailMessagesAction return non-PII metadata + display names
    const runsList = await listAutomationRunsAction({ projectId });
    expect(runsList.success).toBe(true);
    if (runsList.success) {
      expect(runsList.data.total).toBe(1);
      expect(runsList.data.items[0]?.clientDisplayName).toBe('Emma & Liam');
      expect(runsList.data.items[0]?.projectTitle).toBe('Berlin Botanical Wedding');
    }

    const msgList = await listEmailMessagesAction({ projectId });
    expect(msgList.success).toBe(true);
    if (msgList.success) {
      expect(msgList.data.total).toBe(2);
      expect(msgList.data.items[0]?.templateName).toBe('Anniversary Offer');
      // Ensure zero plaintext email addresses or body properties leak
      expect(JSON.stringify(msgList.data)).not.toContain('emma@example.com');
      expect(JSON.stringify(msgList.data)).not.toContain('liam@example.com');
    }

    // 3. Shoot scheduling & reschedule reconciliation
    const shootRule = await createAutomationAction({
      name: 'Shoot 3d Reminder',
      isEnabled: true,
      triggerType: 'days_before_shoot',
      triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
      actionsJson: [
        {
          type: 'send_email',
          templateId: transactionalTemplateId,
          recipientMode: 'primary_contact',
        },
      ],
    });
    expect(shootRule.success).toBe(true);
    if (!shootRule.success) throw new Error('Expected shootRule');

    const initialShootDate = new Date('2027-03-29T12:00:00.000Z');
    const [shoot] = await dbClient
      .insert(shoots)
      .values({
        projectId,
        title: 'Main Shoot',
        startsAt: initialShootDate,
        timezone: 'Europe/Berlin',
      })
      .returning();
    if (!shoot) throw new Error('Expected shoot');

    const schedNow = new Date('2027-03-01T10:00:00.000Z');
    const sched1 = await scheduleShootDateAutomations(dbClient, shoot.id, schedNow);
    const sched2 = await scheduleShootDateAutomations(dbClient, shoot.id, schedNow);
    expect(sched1.scheduledCount).toBe(1);
    expect(sched2.scheduledCount).toBe(0); // deduped

    // Past-due (>24h ago) shoot is skipped when scheduling
    const oldShootDate = new Date('2027-02-01T12:00:00.000Z');
    const [oldShoot] = await dbClient
      .insert(shoots)
      .values({
        projectId,
        title: 'Old Shoot',
        startsAt: oldShootDate,
        timezone: 'Europe/Berlin',
      })
      .returning();
    if (oldShoot) {
      // Even if primaryShootOnly were false, wait: oldShoot is earlier so it becomes primary
      const pastDueRes = await scheduleShootDateAutomations(dbClient, oldShoot.id, schedNow);
      expect(pastDueRes.skippedPastDueCount).toBe(1);
      await dbClient.delete(shoots).where(eq(shoots.id, oldShoot.id));
    }

    // Reschedule shoot -> old scheduled run cancelled, new scheduled run created
    const newShootDate = new Date('2027-04-10T12:00:00.000Z');
    await dbClient.update(shoots).set({ startsAt: newShootDate }).where(eq(shoots.id, shoot.id));

    const reconcileRes = await reconcileShootDateAutomations(dbClient, shoot.id, schedNow);
    expect(reconcileRes.cancelledCount).toBe(1);
    expect(reconcileRes.scheduledCount).toBe(1);

    const shootRuns = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.shootId, shoot.id));
    expect(shootRuns.filter((r) => r.status === 'cancelled').length).toBe(1);
    const activeShootRun = shootRuns.find((r) => r.status === 'scheduled');
    expect(activeShootRun?.scheduledFor.toISOString()).toBe('2027-04-07T07:00:00.000Z');

    if (!activeShootRun) throw new Error('Expected activeShootRun');

    // JIT check: paused rule skips run
    await pauseAutomationAction({ id: shootRule.data.id });
    const [heldRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, activeShootRun.id));
    if (!heldRun) throw new Error('Expected heldRun');
    const jitPaused = await executeClaimedAutomationRun(dbClient, heldRun);
    expect(jitPaused.status).toBe('skipped');
    expect(jitPaused.skipReason).toBe('automation_paused');

    // Resume, reschedule shoot to create a fresh scheduled run, then cancel all project scheduled runs
    await resumeAutomationAction({ id: shootRule.data.id });
    await dbClient
      .update(shoots)
      .set({ startsAt: new Date('2027-04-20T12:00:00.000Z') })
      .where(eq(shoots.id, shoot.id));
    const afterReconcile = await reconcileShootDateAutomations(dbClient, shoot.id, schedNow);
    expect(afterReconcile.scheduledCount).toBe(1);

    const cancelProjRes = await cancelProjectScheduledRuns(dbClient, projectId, schedNow);
    expect(cancelProjRes.cancelledCount).toBe(1);

    // Get & list & delete automation
    const fetched = await getAutomationAction({ id: shootRule.data.id });
    expect(fetched.success).toBe(true);
    const listed = await listAutomationsAction({ triggerType: 'days_before_shoot' });
    expect(listed.success).toBe(true);
    if (listed.success) {
      expect(listed.data.length).toBe(1);
    }
    const deleted = await deleteAutomationAction({ id: shootRule.data.id });
    expect(deleted.success).toBe(true);
  });

  it('AC-2/AC-3/AC-4/AC-5/AC-6: handles FORBIDDEN non-owner role, validation/reference errors, questionnaire_completed, owner/redacted/de emails, withdrawn consent, and JIT edge cases', async () => {
    // 1. Non-owner role -> FORBIDDEN across actions
    const [clientUser] = await dbClient
      .insert(user)
      .values({
        name: 'Client User',
        email: 'client-user@example.org',
        emailVerified: true,
        role: 'client',
      })
      .returning();
    if (!clientUser) throw new Error('Expected client user');
    const clientSession = await createSession(clientUser.id, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, clientSession.token);

    const forbiddenRes = await listAutomationsAction({});
    expect(forbiddenRes.success).toBe(false);
    if (!forbiddenRes.success) expect(forbiddenRes.code).toBe('FORBIDDEN');

    // Restore owner session
    const ownerSession = await createSession(ownerUser.id, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSession.token);

    const expectFailureCode = (
      res: { success: boolean; code?: string },
      expectedCode: string,
    ): void => {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe(expectedCode);
      }
    };

    // 2. VALIDATION_FAILED across actions
    const dummyId = '01920000-0000-7000-8000-999999999999';
    expectFailureCode(await listAutomationsAction({ bad: 1 }), 'VALIDATION_FAILED');
    expectFailureCode(await getAutomationAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await createAutomationAction({ name: '' }), 'VALIDATION_FAILED');
    expectFailureCode(await updateAutomationAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await deleteAutomationAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await pauseAutomationAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await resumeAutomationAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await cancelPendingRunsAction({ id: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await cancelAutomationRunAction({ runId: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await retryAutomationRunAction({ runId: 'bad' }), 'VALIDATION_FAILED');
    expectFailureCode(await simulateAutomationRuleAction({}), 'VALIDATION_FAILED');
    expectFailureCode(await listAutomationRunsAction({ limit: 999 }), 'VALIDATION_FAILED');
    expectFailureCode(await listEmailMessagesAction({ limit: 999 }), 'VALIDATION_FAILED');

    // 3. NOT_FOUND for missing email template, contract template, questionnaire template, task stage, and missing run/automation
    expectFailureCode(await getAutomationAction({ id: dummyId }), 'NOT_FOUND');
    expectFailureCode(await cancelAutomationRunAction({ runId: dummyId }), 'NOT_FOUND');
    expectFailureCode(await retryAutomationRunAction({ runId: dummyId }), 'NOT_FOUND');
    expectFailureCode(
      await createAutomationAction({
        name: 'Bad Email Tpl',
        triggerType: 'document_signed',
        triggerConfig: {},
        actionsJson: [{ type: 'send_email', templateId: dummyId, recipientMode: 'owner' }],
      }),
      'NOT_FOUND',
    );
    expectFailureCode(
      await createAutomationAction({
        name: 'Bad Contract Tpl',
        triggerType: 'document_signed',
        triggerConfig: { contractTemplateId: dummyId },
        actionsJson: [{ type: 'create_task', title: 'Task' }],
      }),
      'NOT_FOUND',
    );
    expectFailureCode(
      await createAutomationAction({
        name: 'Bad Quest Tpl',
        triggerType: 'questionnaire_completed',
        triggerConfig: { questionnaireTemplateId: dummyId },
        actionsJson: [{ type: 'create_task', title: 'Task' }],
      }),
      'NOT_FOUND',
    );
    expectFailureCode(
      await createAutomationAction({
        name: 'Bad Task Stage',
        triggerType: 'document_signed',
        triggerConfig: {},
        actionsJson: [{ type: 'create_task', title: 'Task', stageId: dummyId }],
      }),
      'NOT_FOUND',
    );

    // Create valid contract & questionnaire templates to test template-filtered triggers
    const [ctTpl] = await dbClient
      .insert(contractTemplates)
      .values({
        name: 'Wedding Contract',
        slug: 'wedding-contract-tpl',
        contentEn: 'Body EN',
        contentDe: 'Body DE',
      })
      .returning();
    const [qTpl] = await dbClient
      .insert(questionnaireTemplates)
      .values({
        name: 'Wedding Quest',
        slug: 'wedding-quest-tpl',
        titleEn: 'Quest EN',
        titleDe: 'Quest DE',
        schemaJson: { version: 1, fields: [] },
      })
      .returning();
    if (!ctTpl || !qTpl) throw new Error('Expected templates');

    // 4. questionnaire_completed trigger + updateAutomationAction toggling isEnabled and updating fields
    const qRuleRes = await createAutomationAction({
      name: 'Quest Completed Rule',
      description: 'Notify owner on questionnaire',
      isEnabled: false,
      projectTypeFilter: 'wedding',
      triggerType: 'questionnaire_completed',
      triggerConfig: { questionnaireTemplateId: qTpl.id },
      actionsJson: [
        { type: 'send_email', templateId: transactionalTemplateId, recipientMode: 'owner' },
      ],
    });
    expect(qRuleRes.success).toBe(true);
    if (!qRuleRes.success) throw new Error('Expected qRule');

    // Update all fields & enable via updateAutomationAction
    const updatedQRule = await updateAutomationAction({
      id: qRuleRes.data.id,
      name: 'Quest Completed Updated',
      description: 'Updated desc',
      projectTypeFilter: null,
      triggerType: 'questionnaire_completed',
      triggerConfig: { questionnaireTemplateId: qTpl.id },
      actionsJson: [
        { type: 'send_email', templateId: transactionalTemplateId, recipientMode: 'owner' },
      ],
      isEnabled: true,
    });
    expect(updatedQRule.success).toBe(true);

    // Non-completed questionnaire status -> 0 matches; mismatched template -> 0 matches; valid match -> 1 run
    expect(
      (
        await handleDomainTriggerEvent(dbClient, {
          type: 'questionnaire_completed',
          projectId,
          questionnaireId: generateUuidV7(),
          questionnaireStatus: 'in_progress',
          questionnaireTemplateId: qTpl.id,
        })
      ).createdRunIds.length,
    ).toBe(0);
    expect(
      (
        await handleDomainTriggerEvent(dbClient, {
          type: 'questionnaire_completed',
          projectId,
          questionnaireId: generateUuidV7(),
          questionnaireStatus: 'completed',
          questionnaireTemplateId: dummyId,
        })
      ).createdRunIds.length,
    ).toBe(0);

    const questId = generateUuidV7();
    const qTrigger = await handleDomainTriggerEvent(dbClient, {
      type: 'questionnaire_completed',
      projectId,
      questionnaireId: questId,
      questionnaireStatus: 'completed',
      questionnaireTemplateId: qTpl.id,
    });
    expect(qTrigger.createdRunIds.length).toBe(1);

    // Execute owner email run -> queued in email_messages + email_outbox
    const qRunId = qTrigger.createdRunIds[0];
    if (!qRunId) throw new Error('Expected qRunId');
    const [qRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, qRunId));
    if (!qRun) throw new Error('Expected qRun');
    const qExec = await executeClaimedAutomationRun(dbClient, qRun);
    expect(qExec.status).toBe('succeeded');

    // Toggle off and back on via updateAutomationAction (exercises scheduled->held and stale->skipped branches)
    await updateAutomationAction({ id: qRuleRes.data.id, isEnabled: false });
    await updateAutomationAction({ id: qRuleRes.data.id, isEnabled: true });

    // 5. Simulate saved rule (days_after_shoot) and invalid states / diagnostics
    const daysAfterRule = await createAutomationAction({
      name: 'Post Shoot Marketing DE',
      isEnabled: true,
      triggerType: 'days_after_shoot',
      triggerConfig: { offsetDays: 2, sendTimeLocal: '10:00', primaryShootOnly: true },
      actionsJson: [
        { type: 'send_email', templateId: marketingTemplateId, recipientMode: 'primary_contact' },
        { type: 'move_stage', targetStageId: stageCompletedId },
      ],
    });
    expect(daysAfterRule.success).toBe(true);
    if (!daysAfterRule.success) throw new Error('Expected daysAfterRule');

    // Simulate saved rule when project has NO shoot yet -> skipReasons includes 'no_shoot_scheduled'
    const simNoShoot = await simulateAutomationRuleAction({
      automationId: daysAfterRule.data.id,
      projectId,
    });
    expect(simNoShoot.success).toBe(true);
    if (simNoShoot.success) {
      expect(simNoShoot.data.skipReasons).toContain('no_shoot_scheduled');
    }

    // 6. Withdrawn consent & @redacted.local email & German locale & injected onMoveStage
    await dbClient.update(clients).set({ preferredLocale: 'de' }).where(eq(clients.id, clientId));

    // Grant then withdraw marketing consent for primary contact
    await dbClient.insert(consentRecords).values([
      {
        contactId: primaryContactId,
        purpose: 'marketing',
        status: 'granted',
        effectiveOn: '2026-01-01',
        method: 'email',
        recordedByActorType: 'owner',
        recordedByActorId: ownerUser.id,
      },
      {
        contactId: primaryContactId,
        purpose: 'marketing',
        status: 'withdrawn',
        effectiveOn: '2026-02-01',
        method: 'email',
        recordedByActorType: 'owner',
        recordedByActorId: ownerUser.id,
      },
    ]);

    const [shootRow] = await dbClient
      .insert(shoots)
      .values({
        projectId,
        title: 'Main Shoot',
        startsAt: new Date('2027-05-10T12:00:00.000Z'),
        timezone: 'Europe/Berlin',
      })
      .returning();
    if (!shootRow) throw new Error('Expected shootRow');

    await scheduleShootDateAutomations(dbClient, shootRow.id, new Date('2027-05-01T10:00:00.000Z'));
    const [afterRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, daysAfterRule.data.id));
    if (!afterRun) throw new Error('Expected afterRun');

    let moveStageHookCalled = false;
    const afterExec = await executeClaimedAutomationRun(dbClient, afterRun, {
      onMoveStage: (ctx) => {
        moveStageHookCalled = true;
        expect(ctx.chainDepth).toBe(1);
        expect(ctx.visitedAutomationIds).toContain(daysAfterRule.data.id);
        return Promise.resolve();
      },
    });
    expect(moveStageHookCalled).toBe(true);
    expect(afterExec.status).toBe('succeeded');

    // @redacted.local contact -> suppressed no_recipient_email
    await dbClient
      .update(clientContacts)
      .set({ email: 'anon@redacted.local' })
      .where(eq(clientContacts.id, primaryContactId));

    const redactedRule = await createAutomationAction({
      name: 'Redacted Check',
      isEnabled: true,
      triggerType: 'document_signed',
      triggerConfig: { contractTemplateId: ctTpl.id },
      actionsJson: [
        {
          type: 'send_email',
          templateId: transactionalTemplateId,
          recipientMode: 'primary_contact',
        },
      ],
    });
    if (!redactedRule.success) throw new Error('Expected redactedRule');

    const [redactedRun] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: redactedRule.data.id,
        automationNameSnapshot: redactedRule.data.name,
        projectId,
        clientId,
        triggerType: 'document_signed',
        dedupeKey: `redacted-${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      })
      .returning();
    if (!redactedRun) throw new Error('Expected redactedRun');

    const redactedExec = await executeClaimedAutomationRun(dbClient, redactedRun);
    expect(redactedExec.status).toBe('skipped');
    expect(redactedExec.skipReason).toBe('no_recipient_email');

    // Shoot rescheduled JIT check
    const mismatchedRun: typeof afterRun = {
      ...afterRun,
      id: generateUuidV7(),
      shootStartsAtSnapshot: new Date('2027-05-09T12:00:00.000Z'),
    };
    const reschedJit = await executeClaimedAutomationRun(dbClient, mismatchedRun);
    expect(reschedJit.status).toBe('skipped');
    expect(reschedJit.skipReason).toBe('shoot_rescheduled');

    // Archived project JIT check
    await dbClient
      .update(projects)
      .set({ stageId: stageArchivedId })
      .where(eq(projects.id, projectId));
    const archivedJit = await executeClaimedAutomationRun(dbClient, {
      ...redactedRun,
      id: generateUuidV7(),
    });
    expect(archivedJit.status).toBe('skipped');
    expect(archivedJit.skipReason).toBe('project_archived');

    // Query filters on listAutomationsAction, listAutomationRunsAction, listEmailMessagesAction
    const filteredAutos = await listAutomationsAction({
      isEnabled: true,
      projectTypeFilter: 'wedding',
    });
    expect(filteredAutos.success).toBe(true);

    const filteredRuns = await listAutomationRunsAction({
      automationId: qRuleRes.data.id,
      clientId,
      status: 'succeeded',
      triggerType: 'questionnaire_completed',
    });
    expect(filteredRuns.success).toBe(true);
    if (filteredRuns.success) {
      expect(filteredRuns.data.total).toBe(1);
    }

    const filteredMsgs = await listEmailMessagesAction({
      clientId,
      automationRunId: qRun.id,
      emailTemplateId: transactionalTemplateId,
      category: 'transactional',
      status: 'queued',
    });
    expect(filteredMsgs.success).toBe(true);
    if (filteredMsgs.success) {
      expect(filteredMsgs.data.total).toBe(1);
    }

    // 7. Merge data enrichment (addresses, shoot location, contract, questionnaire) + simulation diagnostics + inactive template JIT
    await dbClient.insert(clientAddresses).values({
      clientId,
      type: 'postal',
      line1: 'Unter den Linden 1',
      postalCode: '10117',
      city: 'Berlin',
      countryCode: 'DE',
    });
    await dbClient.insert(shootLocations).values({
      shootId: shootRow.id,
      name: 'Charlottenburg Palace',
      addressLine1: 'Spandauer Damm 10',
      postalCode: '14059',
      city: 'Berlin',
      countryCode: 'DE',
      order: 1,
    });
    await dbClient.insert(contracts).values({
      projectId,
      clientId,
      contractNumber: 'CTR-2027-0099',
      title: 'Wedding Agreement',
      renderedBody: 'Agreement',
      mergeValuesSnapshot: {},
      canonicalBodySha256: 'a'.repeat(64),
      tokenHash: 'b'.repeat(64),
    });
    await dbClient.insert(questionnaires).values({
      projectId,
      clientId,
      title: 'Timeline Questionnaire',
      schemaSnapshot: { version: 1, fields: [] },
      schemaSha256: 'c'.repeat(64),
      tokenHash: 'd'.repeat(64),
    });

    const [inactiveTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'inactive-tpl',
        name: 'Inactive Tpl',
        category: 'transactional',
        subjectEn: 'S {{contract.number}}',
        subjectDe: 'S {{questionnaire.title}}',
        bodyEn: 'Loc {{shoot.location}} {{client.city}}',
        bodyDe: 'Ort {{shoot.location}} {{client.city}}',
        includeHtmlPart: false,
        isActive: false,
      })
      .returning();
    if (!inactiveTpl) throw new Error('Expected inactiveTpl');

    const simDiagnostics = await simulateAutomationRuleAction({
      name: 'Diag Rule',
      isEnabled: false,
      projectTypeFilter: 'commercial',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageBookedId },
      actionsJson: [
        { type: 'send_email', templateId: inactiveTpl.id, recipientMode: 'primary_contact' },
        { type: 'send_email', templateId: dummyId, recipientMode: 'owner' },
        { type: 'move_stage', targetStageId: stageBookedId },
      ],
      projectId,
      chainDepth: 4,
    });
    expect(simDiagnostics.success).toBe(true);
    if (simDiagnostics.success) {
      expect(simDiagnostics.data.wouldExecute).toBe(false);
      expect(simDiagnostics.data.cycleDetected).toBe(true);
      expect(simDiagnostics.data.loopGuardBlocked).toBe(true);
      expect(simDiagnostics.data.skipReasons).toEqual(
        expect.arrayContaining([
          'cycle_detected',
          'loop_guard',
          'project_archived',
          'project_type_mismatch',
          'automation_disabled',
          'template_inactive',
          'template_not_found',
        ]),
      );
    }

    // Unarchive project to test inactive template execution
    await dbClient
      .update(projects)
      .set({ stageId: stageBookedId })
      .where(eq(projects.id, projectId));

    const inactiveRule = await createAutomationAction({
      name: 'Inactive Template Rule',
      isEnabled: true,
      triggerType: 'document_signed',
      triggerConfig: {},
      actionsJson: [
        { type: 'send_email', templateId: inactiveTpl.id, recipientMode: 'primary_contact' },
      ],
    });
    if (!inactiveRule.success) throw new Error('Expected inactiveRule');

    const [inactiveRun] = await dbClient
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: inactiveRule.data.id,
        automationNameSnapshot: inactiveRule.data.name,
        projectId,
        clientId,
        triggerType: 'document_signed',
        dedupeKey: `inactive-${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      })
      .returning();
    if (!inactiveRun) throw new Error('Expected inactiveRun');
    const inactiveExec = await executeClaimedAutomationRun(dbClient, inactiveRun);
    expect(inactiveExec.status).toBe('skipped');
    expect(inactiveExec.skipReason).toBe('template_inactive');

    // Service default parameter calls
    const ownerAuth = { user: ownerUser as never, authType: 'session' as const, scopes: [] };
    expect(
      (await listAutomationsService(undefined, { auth: ownerAuth, client: dbClient }, dbClient))
        .length,
    ).toBeGreaterThan(0);
    expect(
      (await listAutomationRunsService(undefined, { auth: ownerAuth, client: dbClient }, dbClient))
        .total,
    ).toBeGreaterThan(0);
    expect(
      (await listEmailMessagesService(undefined, { auth: ownerAuth, client: dbClient }, dbClient))
        .total,
    ).toBeGreaterThan(0);

    // TASK-0103: getPendingAutomationRunCounts counts scheduled + held runs per rule
    await dbClient.insert(automationRuns).values([
      {
        id: generateUuidV7(),
        automationId: inactiveRule.data.id,
        automationNameSnapshot: inactiveRule.data.name,
        projectId,
        clientId,
        triggerType: 'document_signed',
        dedupeKey: `sched-${generateUuidV7()}`,
        status: 'scheduled',
        scheduledFor: new Date(Date.now() + 3600_000),
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      },
      {
        id: generateUuidV7(),
        automationId: inactiveRule.data.id,
        automationNameSnapshot: inactiveRule.data.name,
        projectId,
        clientId,
        triggerType: 'document_signed',
        dedupeKey: `held-${generateUuidV7()}`,
        status: 'held',
        scheduledFor: new Date(Date.now() + 7200_000),
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
      },
    ]);
    const rawCounts = await getPendingAutomationRunCounts(dbClient);
    expect(rawCounts[inactiveRule.data.id]).toBe(2);
    const serviceCounts = await getPendingAutomationRunCountsService(
      { auth: ownerAuth, client: dbClient },
      dbClient,
    );
    expect(serviceCounts[inactiveRule.data.id]).toBe(2);

    // TASK-0104: listAutomationProjectOptionsService returns non-PII project options
    const projectOptions = await listAutomationProjectOptionsService(
      { auth: ownerAuth, client: dbClient },
      dbClient,
    );
    expect(projectOptions.length).toBeGreaterThan(0);
    const firstOption = projectOptions[0];
    expect(typeof firstOption?.id).toBe('string');
    expect(typeof firstOption?.title).toBe('string');
    expect(typeof firstOption?.projectTypeKey).toBe('string');
    expect(typeof firstOption?.clientDisplayName).toBe('string');
    expect(typeof firstOption?.stageCategory).toBe('string');
  });
});
