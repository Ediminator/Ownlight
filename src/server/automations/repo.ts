import 'server-only';
import { eq, and, asc, desc, inArray, lt, gte, sql } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  workflowAutomations,
  automationRuns,
  emailMessages,
  emailTemplates,
  type WorkflowAutomation,
  type AutomationRun,
  type AutomationTriggerType,
  type AutomationTriggerConfig,
  type AutomationActionConfig,
  type AutomationActionResult,
  type AutomationRunStatus,
  type EmailMessageRecipientRole,
  type EmailTemplateCategory,
  type EmailMessageLocale,
  type EmailMessageStatus,
} from '@/server/db/schema/automations';
import { clients } from '@/server/db/schema/clients';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { contractTemplates } from '@/server/db/schema/contracts';
import { questionnaireTemplates } from '@/server/db/schema/questionnaires';
import { audit } from '@/server/audit';
import { generateUuidV7 } from '@/lib/id';
import { detectStageAutomationCycle, type StageCycleRuleInput } from './cycle-guard';
import {
  createAutomationSchema,
  updateAutomationSchema,
  parseTriggerConfigForType,
  type CreateAutomationInput,
  type UpdateAutomationInput,
  type ListAutomationsInput,
  type ListAutomationRunsOutput,
  type ListEmailMessagesOutput,
} from './schema';

export const STALE_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;

export class AutomationNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Workflow automation not found') {
    super(message);
    this.name = 'AutomationNotFoundError';
  }
}

export class AutomationRunNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Automation run not found') {
    super(message);
    this.name = 'AutomationRunNotFoundError';
  }
}

export class AutomationCycleDetectedError extends Error {
  public readonly code = 'CYCLE_DETECTED';
  public readonly statusCode = 400;
  public readonly cycleStagePath: string[];
  public readonly cycleAutomationIds: string[];

  constructor(
    cycleStagePath: string[],
    cycleAutomationIds: string[],
    message = 'Automation would create a stage transition cycle',
  ) {
    super(message);
    this.name = 'AutomationCycleDetectedError';
    this.cycleStagePath = cycleStagePath;
    this.cycleAutomationIds = cycleAutomationIds;
  }
}

export class AutomationReferenceNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;
  public readonly field: string;

  constructor(message: string, field: string) {
    super(message);
    this.name = 'AutomationReferenceNotFoundError';
    this.field = field;
  }
}

export class AutomationInvalidStateError extends Error {
  public readonly code = 'INVALID_STATE';
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'AutomationInvalidStateError';
  }
}

export interface AutomationRunListItem {
  id: string;
  automationId: string;
  automationNameSnapshot: string;
  projectId: string;
  projectTitle: string | null;
  clientId: string;
  clientDisplayName: string | null;
  shootId: string | null;
  triggerType: AutomationTriggerType;
  triggerEntityId: string | null;
  status: AutomationRunStatus;
  scheduledFor: Date;
  chainId: string;
  chainDepth: number;
  actionsResult: AutomationActionResult[];
  skipReason: string | null;
  errorCode: string | null;
  attempts: number;
  executedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmailMessageListItem {
  id: string;
  clientId: string;
  clientDisplayName: string | null;
  contactId: string | null;
  projectId: string | null;
  projectTitle: string | null;
  emailTemplateId: string | null;
  templateName: string | null;
  templateVersion: number | null;
  automationRunId: string | null;
  recipientRole: EmailMessageRecipientRole;
  category: EmailTemplateCategory;
  locale: EmailMessageLocale;
  subjectPreview: string | null;
  status: EmailMessageStatus;
  suppressionReason: string | null;
  errorClass: string | null;
  sentAt: Date | null;
  createdAt: Date;
}

export interface AutomationProjectOption {
  id: string;
  title: string;
  projectTypeKey: string;
  clientDisplayName: string;
  stageCategory: string;
}

export interface PauseAutomationResult {
  automation: WorkflowAutomation;
  heldRunCount: number;
}

export interface ResumeAutomationResult {
  automation: WorkflowAutomation;
  resumedRunCount: number;
  staleSkippedCount: number;
}

export interface CancelPendingRunsResult {
  automationId: string;
  cancelledRunCount: number;
}

/**
 * Verifies all foreign-key / JSONB references (`pipeline_stages`, `email_templates`,
 * `contract_templates`, `questionnaire_templates`) exist before persisting a rule.
 */
export async function verifyAutomationReferencesExist(
  triggerType: AutomationTriggerType,
  triggerConfig: AutomationTriggerConfig,
  actionsJson: readonly AutomationActionConfig[],
  client: DbClient = defaultDb,
): Promise<void> {
  const stageIds = new Set<string>();
  const emailTemplateIds = new Set<string>();
  let contractTemplateId: string | null = null;
  let questionnaireTemplateId: string | null = null;

  if (triggerType === 'stage_changed') {
    const cfg = triggerConfig as { fromStageId?: string | null; toStageId: string };
    stageIds.add(cfg.toStageId);
    if (cfg.fromStageId) {
      stageIds.add(cfg.fromStageId);
    }
  } else if (triggerType === 'document_signed') {
    const cfg = triggerConfig as { contractTemplateId?: string | null };
    if (cfg.contractTemplateId) {
      contractTemplateId = cfg.contractTemplateId;
    }
  } else if (triggerType === 'questionnaire_completed') {
    const cfg = triggerConfig as { questionnaireTemplateId?: string | null };
    if (cfg.questionnaireTemplateId) {
      questionnaireTemplateId = cfg.questionnaireTemplateId;
    }
  }

  for (const action of actionsJson) {
    if (action.type === 'send_email') {
      emailTemplateIds.add(action.templateId);
    } else if (action.type === 'create_task') {
      if (action.stageId) {
        stageIds.add(action.stageId);
      }
    } else {
      stageIds.add(action.targetStageId);
    }
  }

  if (stageIds.size > 0) {
    const ids = Array.from(stageIds);
    const foundStages = await client
      .select({ id: pipelineStages.id })
      .from(pipelineStages)
      .where(inArray(pipelineStages.id, ids));
    const foundSet = new Set(foundStages.map((s) => s.id));
    for (const id of ids) {
      if (!foundSet.has(id)) {
        throw new AutomationReferenceNotFoundError(`Pipeline stage not found: ${id}`, 'stageId');
      }
    }
  }

  if (emailTemplateIds.size > 0) {
    const ids = Array.from(emailTemplateIds);
    const foundTemplates = await client
      .select({ id: emailTemplates.id })
      .from(emailTemplates)
      .where(inArray(emailTemplates.id, ids));
    const foundSet = new Set(foundTemplates.map((t) => t.id));
    for (const id of ids) {
      if (!foundSet.has(id)) {
        throw new AutomationReferenceNotFoundError(
          `Email template not found: ${id}`,
          'actionsJson',
        );
      }
    }
  }

  if (contractTemplateId) {
    const [tpl] = await client
      .select({ id: contractTemplates.id })
      .from(contractTemplates)
      .where(eq(contractTemplates.id, contractTemplateId))
      .limit(1);
    if (!tpl) {
      throw new AutomationReferenceNotFoundError(
        `Contract template not found: ${contractTemplateId}`,
        'triggerConfig.contractTemplateId',
      );
    }
  }

  if (questionnaireTemplateId) {
    const [tpl] = await client
      .select({ id: questionnaireTemplates.id })
      .from(questionnaireTemplates)
      .where(eq(questionnaireTemplates.id, questionnaireTemplateId))
      .limit(1);
    if (!tpl) {
      throw new AutomationReferenceNotFoundError(
        `Questionnaire template not found: ${questionnaireTemplateId}`,
        'triggerConfig.questionnaireTemplateId',
      );
    }
  }
}

export async function listAutomations(
  filters: ListAutomationsInput = {},
  client: DbClient = defaultDb,
): Promise<WorkflowAutomation[]> {
  const conditions = [];
  if (filters.triggerType !== undefined) {
    conditions.push(eq(workflowAutomations.triggerType, filters.triggerType));
  }
  if (filters.isEnabled !== undefined) {
    conditions.push(eq(workflowAutomations.isEnabled, filters.isEnabled));
  }
  if (filters.projectTypeFilter !== undefined) {
    conditions.push(eq(workflowAutomations.projectTypeFilter, filters.projectTypeFilter));
  }

  const query = client.select().from(workflowAutomations);
  if (conditions.length > 0) {
    return query
      .where(and(...conditions))
      .orderBy(asc(workflowAutomations.name), asc(workflowAutomations.createdAt));
  }

  return query.orderBy(asc(workflowAutomations.name), asc(workflowAutomations.createdAt));
}

/**
 * Counts pending (`scheduled` + `held`) automation runs grouped by `automationId`.
 */
export async function getPendingAutomationRunCounts(
  client: DbClient = defaultDb,
): Promise<Record<string, number>> {
  const rows = await client
    .select({
      automationId: automationRuns.automationId,
      count: sql<number>`count(*)::int`,
    })
    .from(automationRuns)
    .where(inArray(automationRuns.status, ['scheduled', 'held']))
    .groupBy(automationRuns.automationId);

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.automationId] = row.count;
  }
  return counts;
}

export async function getAutomationById(
  id: string,
  client: DbClient = defaultDb,
): Promise<WorkflowAutomation> {
  const [row] = await client
    .select()
    .from(workflowAutomations)
    .where(eq(workflowAutomations.id, id))
    .limit(1);

  if (!row) {
    throw new AutomationNotFoundError(`Workflow automation not found: ${id}`);
  }

  return row;
}

export async function listAllAutomationsForCycleCheck(
  client: DbClient = defaultDb,
): Promise<StageCycleRuleInput[]> {
  return client
    .select({
      id: workflowAutomations.id,
      name: workflowAutomations.name,
      isEnabled: workflowAutomations.isEnabled,
      triggerType: workflowAutomations.triggerType,
      triggerConfig: workflowAutomations.triggerConfig,
      actionsJson: workflowAutomations.actionsJson,
    })
    .from(workflowAutomations);
}

export async function createAutomationInDb(
  rawInput: CreateAutomationInput,
  actorId: string,
  client: DbClient = defaultDb,
): Promise<WorkflowAutomation> {
  const validated = createAutomationSchema.parse(rawInput);

  return client.transaction(async (tx) => {
    await verifyAutomationReferencesExist(
      validated.triggerType,
      validated.triggerConfig,
      validated.actionsJson,
      tx,
    );

    const newId = generateUuidV7();
    const existingRules = await listAllAutomationsForCycleCheck(tx);
    const cycleResult = detectStageAutomationCycle(existingRules, {
      id: newId,
      name: validated.name,
      isEnabled: validated.isEnabled,
      triggerType: validated.triggerType,
      triggerConfig: validated.triggerConfig,
      actionsJson: validated.actionsJson,
    });

    if (cycleResult.hasCycle) {
      throw new AutomationCycleDetectedError(
        cycleResult.cycleStagePath,
        cycleResult.cycleAutomationIds,
      );
    }

    const now = new Date();
    const [created] = await tx
      .insert(workflowAutomations)
      .values({
        id: newId,
        name: validated.name,
        description: validated.description ?? null,
        isEnabled: validated.isEnabled,
        triggerType: validated.triggerType,
        triggerConfig: validated.triggerConfig,
        projectTypeFilter: validated.projectTypeFilter ?? null,
        actionsJson: validated.actionsJson,
        isSystem: false,
        pausedAt: validated.isEnabled ? null : now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create workflow automation');
    }

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.created',
        targetType: 'workflow_automation',
        targetId: created.id,
        outcome: 'success',
        metadata: {
          automation_id: created.id,
          trigger_type: created.triggerType,
          project_type_filter: created.projectTypeFilter,
          action_count: created.actionsJson.length,
          is_enabled: created.isEnabled,
        },
      },
      tx,
    );

    return created;
  });
}

export async function updateAutomationInDb(
  id: string,
  rawInput: UpdateAutomationInput,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<WorkflowAutomation> {
  const validated = updateAutomationSchema.parse(rawInput);

  return client.transaction(async (tx) => {
    const existing = await getAutomationById(id, tx);

    const nextTriggerType = validated.triggerType ?? existing.triggerType;
    const nextTriggerConfig =
      validated.triggerConfig !== undefined
        ? parseTriggerConfigForType(nextTriggerType, validated.triggerConfig)
        : existing.triggerConfig;
    const nextActions = validated.actionsJson ?? existing.actionsJson;
    const nextEnabled = validated.isEnabled ?? existing.isEnabled;
    const nextName = validated.name ?? existing.name;

    await verifyAutomationReferencesExist(nextTriggerType, nextTriggerConfig, nextActions, tx);

    const existingRules = await listAllAutomationsForCycleCheck(tx);
    const cycleResult = detectStageAutomationCycle(existingRules, {
      id: existing.id,
      name: nextName,
      isEnabled: nextEnabled,
      triggerType: nextTriggerType,
      triggerConfig: nextTriggerConfig,
      actionsJson: nextActions,
    });

    if (cycleResult.hasCycle) {
      throw new AutomationCycleDetectedError(
        cycleResult.cycleStagePath,
        cycleResult.cycleAutomationIds,
      );
    }

    const changedFields: string[] = [];
    const updatePayload: Partial<typeof workflowAutomations.$inferInsert> = {
      updatedAt: now,
    };

    if (validated.name !== undefined) {
      updatePayload.name = validated.name;
      changedFields.push('name');
    }
    if (validated.description !== undefined) {
      updatePayload.description = validated.description;
      changedFields.push('description');
    }
    if (validated.triggerType !== undefined) {
      updatePayload.triggerType = nextTriggerType;
      changedFields.push('triggerType');
    }
    if (validated.triggerConfig !== undefined) {
      updatePayload.triggerConfig = nextTriggerConfig;
      changedFields.push('triggerConfig');
    }
    if (validated.projectTypeFilter !== undefined) {
      updatePayload.projectTypeFilter = validated.projectTypeFilter;
      changedFields.push('projectTypeFilter');
    }
    if (validated.actionsJson !== undefined) {
      updatePayload.actionsJson = nextActions;
      changedFields.push('actionsJson');
    }
    if (validated.isEnabled !== undefined) {
      updatePayload.isEnabled = validated.isEnabled;
      changedFields.push('isEnabled');
      if (existing.isEnabled && !validated.isEnabled) {
        updatePayload.pausedAt = now;
      } else if (!existing.isEnabled && validated.isEnabled) {
        updatePayload.pausedAt = null;
      }
    }

    const [updated] = await tx
      .update(workflowAutomations)
      .set(updatePayload)
      .where(eq(workflowAutomations.id, id))
      .returning();

    if (!updated) {
      throw new AutomationNotFoundError(`Workflow automation not found: ${id}`);
    }

    // Keep scheduled/held runs consistent if `isEnabled` toggled via update
    if (existing.isEnabled && !updated.isEnabled) {
      await tx
        .update(automationRuns)
        .set({ status: 'held', updatedAt: now })
        .where(and(eq(automationRuns.automationId, id), eq(automationRuns.status, 'scheduled')));
    } else if (!existing.isEnabled && updated.isEnabled) {
      const staleCutoff = new Date(now.getTime() - STALE_RUN_WINDOW_MS);
      await tx
        .update(automationRuns)
        .set({
          status: 'skipped',
          skipReason: 'stale_window',
          executedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(automationRuns.automationId, id),
            eq(automationRuns.status, 'held'),
            lt(automationRuns.scheduledFor, staleCutoff),
          ),
        );
      await tx
        .update(automationRuns)
        .set({ status: 'scheduled', updatedAt: now })
        .where(
          and(
            eq(automationRuns.automationId, id),
            eq(automationRuns.status, 'held'),
            gte(automationRuns.scheduledFor, staleCutoff),
          ),
        );
    }

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.updated',
        targetType: 'workflow_automation',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          automation_id: updated.id,
          trigger_type: updated.triggerType,
          changed_fields: changedFields,
          action_count: updated.actionsJson.length,
          is_enabled: updated.isEnabled,
        },
      },
      tx,
    );

    return updated;
  });
}

export async function deleteAutomationInDb(
  id: string,
  actorId: string,
  client: DbClient = defaultDb,
): Promise<{ id: string; cancelledRunCount: number }> {
  return client.transaction(async (tx) => {
    const existing = await getAutomationById(id, tx);

    const pendingRuns = await tx
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, id),
          inArray(automationRuns.status, ['scheduled', 'held', 'pending']),
        ),
      );

    await tx.delete(workflowAutomations).where(eq(workflowAutomations.id, id));

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.deleted',
        targetType: 'workflow_automation',
        targetId: id,
        outcome: 'success',
        metadata: {
          automation_id: id,
          trigger_type: existing.triggerType,
          cancelled_run_count: pendingRuns.length,
        },
      },
      tx,
    );

    return {
      id,
      cancelledRunCount: pendingRuns.length,
    };
  });
}

/**
 * Pauses an automation (A5): sets `isEnabled = false`, `pausedAt = now`, and
 * atomically transitions `'scheduled'` runs for that rule to `'held'`.
 */
export async function pauseAutomationInDb(
  id: string,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<PauseAutomationResult> {
  return client.transaction(async (tx) => {
    await getAutomationById(id, tx);

    const [updated] = await tx
      .update(workflowAutomations)
      .set({
        isEnabled: false,
        pausedAt: now,
        updatedAt: now,
      })
      .where(eq(workflowAutomations.id, id))
      .returning();

    if (!updated) {
      throw new AutomationNotFoundError(`Workflow automation not found: ${id}`);
    }

    const heldRuns = await tx
      .update(automationRuns)
      .set({
        status: 'held',
        updatedAt: now,
      })
      .where(and(eq(automationRuns.automationId, id), eq(automationRuns.status, 'scheduled')))
      .returning({ id: automationRuns.id });

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.paused',
        targetType: 'workflow_automation',
        targetId: id,
        outcome: 'success',
        metadata: {
          automation_id: id,
          trigger_type: updated.triggerType,
          held_run_count: heldRuns.length,
        },
      },
      tx,
    );

    return {
      automation: updated,
      heldRunCount: heldRuns.length,
    };
  });
}

/**
 * Resumes an automation (A5):
 * 1. Re-validates static stage cycle guard before enabling.
 * 2. Sets `isEnabled = true`, `pausedAt = null`.
 * 3. Marks `'held'` runs >24h overdue (`scheduledFor < now - 24h`) as `'skipped'` (`skipReason: 'stale_window'`).
 * 4. Restores `'held'` runs within window (`scheduledFor >= now - 24h`) back to `'scheduled'`.
 */
export async function resumeAutomationInDb(
  id: string,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<ResumeAutomationResult> {
  return client.transaction(async (tx) => {
    const existing = await getAutomationById(id, tx);

    const allRules = await listAllAutomationsForCycleCheck(tx);
    const cycleCheck = detectStageAutomationCycle(allRules, {
      id: existing.id,
      name: existing.name,
      isEnabled: true,
      triggerType: existing.triggerType,
      triggerConfig: existing.triggerConfig,
      actionsJson: existing.actionsJson,
    });

    if (cycleCheck.hasCycle) {
      throw new AutomationCycleDetectedError(
        cycleCheck.cycleStagePath,
        cycleCheck.cycleAutomationIds,
      );
    }

    const [updated] = await tx
      .update(workflowAutomations)
      .set({
        isEnabled: true,
        pausedAt: null,
        updatedAt: now,
      })
      .where(eq(workflowAutomations.id, id))
      .returning();

    if (!updated) {
      throw new AutomationNotFoundError(`Workflow automation not found: ${id}`);
    }

    const staleCutoff = new Date(now.getTime() - STALE_RUN_WINDOW_MS);

    const staleRuns = await tx
      .update(automationRuns)
      .set({
        status: 'skipped',
        skipReason: 'stale_window',
        executedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(automationRuns.automationId, id),
          eq(automationRuns.status, 'held'),
          lt(automationRuns.scheduledFor, staleCutoff),
        ),
      )
      .returning({
        id: automationRuns.id,
        projectId: automationRuns.projectId,
        clientId: automationRuns.clientId,
        chainDepth: automationRuns.chainDepth,
      });

    for (const stale of staleRuns) {
      await audit(
        {
          actorType: 'owner',
          actorId,
          action: 'automation.skipped',
          targetType: 'automation_run',
          targetId: stale.id,
          outcome: 'success',
          metadata: {
            automation_id: id,
            automation_run_id: stale.id,
            project_id: stale.projectId,
            client_id: stale.clientId,
            trigger_type: updated.triggerType,
            skip_reason: 'stale_window',
            chain_depth: stale.chainDepth,
          },
        },
        tx,
      );
    }

    const resumedRuns = await tx
      .update(automationRuns)
      .set({
        status: 'scheduled',
        updatedAt: now,
      })
      .where(
        and(
          eq(automationRuns.automationId, id),
          eq(automationRuns.status, 'held'),
          gte(automationRuns.scheduledFor, staleCutoff),
        ),
      )
      .returning({ id: automationRuns.id });

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.enabled',
        targetType: 'workflow_automation',
        targetId: id,
        outcome: 'success',
        metadata: {
          automation_id: id,
          trigger_type: updated.triggerType,
          resumed_run_count: resumedRuns.length,
        },
      },
      tx,
    );

    return {
      automation: updated,
      resumedRunCount: resumedRuns.length,
      staleSkippedCount: staleRuns.length,
    };
  });
}

/**
 * Explicitly cancels all `'scheduled'` and `'held'` runs for an automation (A5).
 */
export async function cancelPendingRunsForAutomationInDb(
  id: string,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<CancelPendingRunsResult> {
  return client.transaction(async (tx) => {
    await getAutomationById(id, tx);

    const cancelled = await tx
      .update(automationRuns)
      .set({
        status: 'cancelled',
        updatedAt: now,
      })
      .where(
        and(
          eq(automationRuns.automationId, id),
          inArray(automationRuns.status, ['scheduled', 'held']),
        ),
      )
      .returning({
        id: automationRuns.id,
        projectId: automationRuns.projectId,
        clientId: automationRuns.clientId,
      });

    for (const run of cancelled) {
      await audit(
        {
          actorType: 'owner',
          actorId,
          action: 'automation.run_cancelled',
          targetType: 'automation_run',
          targetId: run.id,
          outcome: 'success',
          metadata: {
            automation_id: id,
            automation_run_id: run.id,
            project_id: run.projectId,
            client_id: run.clientId,
            reason: 'owner_cancelled_pending',
          },
        },
        tx,
      );
    }

    return {
      automationId: id,
      cancelledRunCount: cancelled.length,
    };
  });
}

export async function cancelAutomationRunInDb(
  runId: string,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<AutomationRun> {
  return client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runId))
      .limit(1);

    if (!existing) {
      throw new AutomationRunNotFoundError(`Automation run not found: ${runId}`);
    }

    if (
      existing.status !== 'scheduled' &&
      existing.status !== 'held' &&
      existing.status !== 'pending'
    ) {
      throw new AutomationInvalidStateError(
        `Cannot cancel automation run in status '${existing.status}'`,
      );
    }

    const [updated] = await tx
      .update(automationRuns)
      .set({
        status: 'cancelled',
        updatedAt: now,
      })
      .where(eq(automationRuns.id, runId))
      .returning();

    if (!updated) {
      throw new AutomationRunNotFoundError(`Automation run not found: ${runId}`);
    }

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.run_cancelled',
        targetType: 'automation_run',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          automation_id: updated.automationId,
          automation_run_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          reason: 'owner_cancelled',
        },
      },
      tx,
    );

    return updated;
  });
}

export async function retryAutomationRunInDb(
  runId: string,
  actorId: string,
  client: DbClient = defaultDb,
  now: Date = new Date(),
): Promise<AutomationRun> {
  return client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, runId))
      .limit(1);

    if (!existing) {
      throw new AutomationRunNotFoundError(`Automation run not found: ${runId}`);
    }

    if (existing.status !== 'failed') {
      throw new AutomationInvalidStateError(
        `Only failed automation runs can be retried (current status: '${existing.status}')`,
      );
    }

    const [updated] = await tx
      .update(automationRuns)
      .set({
        status: 'pending',
        attempts: 0,
        errorCode: null,
        errorSummary: null,
        scheduledFor: now,
        updatedAt: now,
      })
      .where(eq(automationRuns.id, runId))
      .returning();

    if (!updated) {
      throw new AutomationRunNotFoundError(`Automation run not found: ${runId}`);
    }

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'automation.run_retried',
        targetType: 'automation_run',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          automation_id: updated.automationId,
          automation_run_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          attempts: 0,
        },
      },
      tx,
    );

    return updated;
  });
}

/**
 * Lists automation runs using explicit non-PII column projection + client/project display names.
 * Zero email bodies, zero email addresses, zero `dedupeKey`, zero raw `errorSummary`.
 */
export async function listAutomationRuns(
  filters: ListAutomationRunsOutput,
  client: DbClient = defaultDb,
): Promise<{ items: AutomationRunListItem[]; total: number }> {
  const conditions = [];
  if (filters.automationId) {
    conditions.push(eq(automationRuns.automationId, filters.automationId));
  }
  if (filters.projectId) {
    conditions.push(eq(automationRuns.projectId, filters.projectId));
  }
  if (filters.clientId) {
    conditions.push(eq(automationRuns.clientId, filters.clientId));
  }
  if (filters.status) {
    conditions.push(eq(automationRuns.status, filters.status));
  }
  if (filters.triggerType) {
    conditions.push(eq(automationRuns.triggerType, filters.triggerType));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRow] = await client
    .select({ count: sql<number>`count(*)::int` })
    .from(automationRuns)
    .where(whereClause);

  const items = await client
    .select({
      id: automationRuns.id,
      automationId: automationRuns.automationId,
      automationNameSnapshot: automationRuns.automationNameSnapshot,
      projectId: automationRuns.projectId,
      projectTitle: projects.title,
      clientId: automationRuns.clientId,
      clientDisplayName: clients.displayName,
      shootId: automationRuns.shootId,
      triggerType: automationRuns.triggerType,
      triggerEntityId: automationRuns.triggerEntityId,
      status: automationRuns.status,
      scheduledFor: automationRuns.scheduledFor,
      chainId: automationRuns.chainId,
      chainDepth: automationRuns.chainDepth,
      actionsResult: automationRuns.actionsResult,
      skipReason: automationRuns.skipReason,
      errorCode: automationRuns.errorCode,
      attempts: automationRuns.attempts,
      executedAt: automationRuns.executedAt,
      createdAt: automationRuns.createdAt,
      updatedAt: automationRuns.updatedAt,
    })
    .from(automationRuns)
    .leftJoin(projects, eq(automationRuns.projectId, projects.id))
    .leftJoin(clients, eq(automationRuns.clientId, clients.id))
    .where(whereClause)
    .orderBy(desc(automationRuns.scheduledFor), desc(automationRuns.createdAt))
    .limit(filters.limit)
    .offset(filters.offset);

  return {
    items,
    total: countRow?.count ?? 0,
  };
}

/**
 * Lists metadata-only email delivery logs using explicit column projection + display names.
 * Zero email bodies and zero plaintext recipient email addresses.
 */
export async function listEmailMessages(
  filters: ListEmailMessagesOutput,
  client: DbClient = defaultDb,
): Promise<{ items: EmailMessageListItem[]; total: number }> {
  const conditions = [];
  if (filters.clientId) {
    conditions.push(eq(emailMessages.clientId, filters.clientId));
  }
  if (filters.projectId) {
    conditions.push(eq(emailMessages.projectId, filters.projectId));
  }
  if (filters.automationRunId) {
    conditions.push(eq(emailMessages.automationRunId, filters.automationRunId));
  }
  if (filters.emailTemplateId) {
    conditions.push(eq(emailMessages.emailTemplateId, filters.emailTemplateId));
  }
  if (filters.category) {
    conditions.push(eq(emailMessages.category, filters.category));
  }
  if (filters.status) {
    conditions.push(eq(emailMessages.status, filters.status));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRow] = await client
    .select({ count: sql<number>`count(*)::int` })
    .from(emailMessages)
    .where(whereClause);

  const items = await client
    .select({
      id: emailMessages.id,
      clientId: emailMessages.clientId,
      clientDisplayName: clients.displayName,
      contactId: emailMessages.contactId,
      projectId: emailMessages.projectId,
      projectTitle: projects.title,
      emailTemplateId: emailMessages.emailTemplateId,
      templateName: emailTemplates.name,
      templateVersion: emailMessages.templateVersion,
      automationRunId: emailMessages.automationRunId,
      recipientRole: emailMessages.recipientRole,
      category: emailMessages.category,
      locale: emailMessages.locale,
      subjectPreview: emailMessages.subjectPreview,
      status: emailMessages.status,
      suppressionReason: emailMessages.suppressionReason,
      errorClass: emailMessages.errorClass,
      sentAt: emailMessages.sentAt,
      createdAt: emailMessages.createdAt,
    })
    .from(emailMessages)
    .leftJoin(clients, eq(emailMessages.clientId, clients.id))
    .leftJoin(projects, eq(emailMessages.projectId, projects.id))
    .leftJoin(emailTemplates, eq(emailMessages.emailTemplateId, emailTemplates.id))
    .where(whereClause)
    .orderBy(desc(emailMessages.createdAt))
    .limit(filters.limit)
    .offset(filters.offset);

  return {
    items,
    total: countRow?.count ?? 0,
  };
}

/**
 * Lists non-PII project options (`id`, `title`, `projectTypeKey`, `clientDisplayName`, `stageCategory`)
 * for the automation dry-run simulator and run-log project filter.
 */
export async function listAutomationProjectOptions(
  client: DbClient = defaultDb,
): Promise<AutomationProjectOption[]> {
  return client
    .select({
      id: projects.id,
      title: projects.title,
      projectTypeKey: projects.projectTypeKey,
      clientDisplayName: clients.displayName,
      stageCategory: pipelineStages.category,
    })
    .from(projects)
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .orderBy(asc(projects.title), asc(projects.id));
}
