import { eq, and, or, inArray, asc, desc, isNotNull, count, sql } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { clients } from '@/server/db/schema/clients';
import { proposals, type ProposalStatus } from '@/server/db/schema/proposals';
import { contracts, type ContractStatus } from '@/server/db/schema/contracts';
import {
  questionnaires,
  questionnaireFiles,
  type QuestionnaireLocale,
  type QuestionnaireStatus,
} from '@/server/db/schema/questionnaires';
import { portalLinks, portalMessages } from '@/server/db/schema/portal';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { automationRuns } from '@/server/db/schema/automations';
import {
  handleDomainTriggerEvent,
  scheduleShootDateAutomations,
  reconcileShootDateAutomations,
  cancelProjectScheduledRuns,
} from '@/server/automations/engine';
import { decryptContractOutboxToken, hashContractToken } from '@/server/contracts/token';
import { PORTAL_TOKEN_PURPOSE, decryptPortalToken } from '@/server/portal/token';
import { createQuestionnaireErasureStorageDeleter } from '@/server/questionnaires/storage';
import { getClientById } from '@/server/clients/repo';
import {
  shoots,
  type Project,
  type PipelineStage,
  type Shoot,
  type ShootLocation,
  type ShootTimelineItem,
  type ProjectParticipant,
  type ProjectTask,
} from '@/server/db/schema/projects';
import {
  getInitialPipelineStage,
  getPipelineStageById,
  getPipelineStages,
  getStageTaskTemplates,
} from './stages';
import * as repo from './repo';
import {
  type CreateProjectInput,
  type UpdateProjectInput,
  type TransitionStageInput,
  type CreateShootInput,
  type UpdateShootInput,
  type DeleteShootInput,
  type CreateShootLocationInput,
  type UpdateShootLocationInput,
  type DeleteShootLocationInput,
  type CreateShootTimelineItemInput,
  type UpdateShootTimelineItemInput,
  type DeleteShootTimelineItemInput,
  type CreateProjectParticipantInput,
  type DeleteProjectParticipantInput,
  type CreateProjectTaskInput,
  type ToggleProjectTaskInput,
  type DeleteProjectTaskInput,
} from './schema';
import { recordTimelineEvent } from '@/server/timeline/service';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';

export type ServiceResult<T> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

// --- Project Operations ---

export async function createProject(
  input: CreateProjectInput,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ projectId: string; project: Project }>> {
  // 1. Verify client exists
  const [client] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, input.clientId))
    .limit(1);

  if (!client) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Client not found',
      fields: ['clientId'],
    };
  }

  // 2. Resolve pipeline stage
  let stageId = input.stageId;
  if (!stageId) {
    const initialStage = await getInitialPipelineStage(tx);
    if (!initialStage) {
      return {
        success: false,
        code: 'STAGE_NOT_FOUND',
        error: 'Initial pipeline stage not found',
      };
    }
    stageId = initialStage.id;
  } else {
    const stage = await getPipelineStageById(stageId, tx);
    if (!stage) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Pipeline stage not found',
        fields: ['stageId'],
      };
    }
  }

  const now = new Date();
  const projectId = generateUuidV7();

  // 3. Create project record
  const project = await repo.insertProject(
    {
      id: projectId,
      clientId: input.clientId,
      stageId,
      title: input.title,
      projectTypeKey: input.projectTypeKey ?? 'general',
      currency: input.currency ?? 'EUR',
      priceMinor: input.priceMinor ?? null,
      notes: input.notes ?? null,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  // 4. Instantiate default checklist tasks from stage_task_templates
  const templates = await getStageTaskTemplates(stageId, tx);
  for (const template of templates) {
    await repo.insertProjectTask(
      {
        id: generateUuidV7(),
        projectId: project.id,
        stageId,
        title: template.title,
        isCompleted: false,
        order: template.order,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    );
  }

  // 5. If optional shoot date provided, create primary shoot
  if (input.shootStartsAt) {
    const shootId = generateUuidV7();
    const tz = input.shootTimezone ?? 'Europe/Berlin';
    await repo.insertShoot(
      {
        id: shootId,
        projectId: project.id,
        title: 'Main Shoot',
        startsAt: input.shootStartsAt,
        timezone: tz,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    );

    await repo.updateProjectRecord(
      project.id,
      {
        primaryShootStartsAt: input.shootStartsAt,
        primaryShootTimezone: tz,
      },
      tx,
    );

    if (input.shootLocation && input.shootLocation.trim().length > 0) {
      await repo.insertShootLocation(
        {
          id: generateUuidV7(),
          shootId,
          name: input.shootLocation.trim(),
          order: 1,
          createdAt: now,
          updatedAt: now,
        },
        tx,
      );
    }

    await scheduleShootDateAutomations(tx, shootId, now);
  }

  // 6. Emit project.created timeline event on client timeline
  await recordTimelineEvent(tx, {
    clientId: project.clientId,
    type: 'project.created',
    occurredAt: now,
    actorType: 'owner',
    actorId,
    subjectType: 'project',
    subjectId: project.id,
    data: {
      project_id: project.id,
      project_type: project.projectTypeKey,
    },
  });

  // 7. Emit project.created audit log event
  await audit(
    {
      action: 'project.created',
      actorType: 'owner',
      actorId,
      targetType: 'project',
      targetId: project.id,
      outcome: 'success',
      metadata: {
        project_id: project.id,
        client_id: project.clientId,
        project_type: project.projectTypeKey,
        stage_id: project.stageId,
        lead_id: project.leadId ?? null,
      },
    },
    tx,
  );

  logger.info(
    { projectId: project.id, clientId: project.clientId },
    'Project created successfully',
  );

  return {
    success: true,
    data: {
      projectId: project.id,
      project,
    },
  };
}

export async function updateProject(
  input: UpdateProjectInput,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ project: Project }>> {
  const existing = await repo.findProjectById(input.projectId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  let targetStage: PipelineStage | null = null;
  if (input.stageId) {
    const stage = await getPipelineStageById(input.stageId, tx);
    if (!stage) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Pipeline stage not found',
        fields: ['stageId'],
      };
    }
    targetStage = stage;
  }

  const now = new Date();
  const changedFields: string[] = [];
  const updateData: Partial<typeof existing> = {
    lastActivityAt: now,
    updatedAt: now,
  };

  if (input.title !== undefined) {
    updateData.title = input.title;
    changedFields.push('title');
  }
  if (input.projectTypeKey !== undefined) {
    updateData.projectTypeKey = input.projectTypeKey;
    changedFields.push('projectTypeKey');
  }
  if (input.stageId !== undefined) {
    updateData.stageId = input.stageId;
    changedFields.push('stageId');
  }
  if (input.priceMinor !== undefined) {
    updateData.priceMinor = input.priceMinor;
    changedFields.push('priceMinor');
  }
  if (input.currency !== undefined) {
    updateData.currency = input.currency;
    changedFields.push('currency');
  }
  if (input.notes !== undefined) {
    updateData.notes = input.notes;
    changedFields.push('notes');
  }

  const updated = await repo.updateProjectRecord(input.projectId, updateData, tx);
  if (!updated) {
    return {
      success: false,
      code: 'UPDATE_FAILED',
      error: 'Failed to update project',
    };
  }

  // Update client lastActivityAt
  await tx
    .update(clients)
    .set({ lastActivityAt: now, updatedAt: now })
    .where(eq(clients.id, updated.clientId));

  // Audit event: project.updated
  await audit(
    {
      action: 'project.updated',
      actorType: 'owner',
      actorId,
      targetType: 'project',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        project_id: updated.id,
        changed_fields: changedFields,
      },
    },
    tx,
  );

  if (targetStage && updated.stageId !== existing.stageId) {
    if (targetStage.category === 'archived') {
      await cancelProjectScheduledRuns(tx, updated.id, now);
    } else {
      await handleDomainTriggerEvent(tx, {
        type: 'stage_changed',
        projectId: updated.id,
        fromStageId: existing.stageId,
        toStageId: updated.stageId,
        transitionId: generateUuidV7(),
        occurredAt: now,
      });
    }
  }

  return {
    success: true,
    data: { project: updated },
  };
}

export async function deleteProject(
  projectId: string,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ projectId: string }>> {
  const existing = await repo.findProjectById(projectId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  // Purge private questionnaire storage objects before SQL cascade deletes questionnaire_files
  const projectQuestionnaireFiles = await tx
    .select({ storageKey: questionnaireFiles.storageKey })
    .from(questionnaireFiles)
    .innerJoin(questionnaires, eq(questionnaireFiles.questionnaireId, questionnaires.id))
    .where(eq(questionnaires.projectId, projectId));

  if (projectQuestionnaireFiles.length > 0) {
    const deleteStorageAsset = createQuestionnaireErasureStorageDeleter();
    for (const file of projectQuestionnaireFiles) {
      await deleteStorageAsset(file.storageKey);
    }
  }

  const projectRunRows = await tx
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(eq(automationRuns.projectId, projectId));

  if (projectRunRows.length > 0) {
    await tx.delete(emailOutbox).where(
      inArray(
        emailOutbox.automationRunId,
        projectRunRows.map((r) => r.id),
      ),
    );
    await cancelProjectScheduledRuns(tx, projectId, new Date());
  }

  // Purge queued portal email_outbox rows referencing this project or its portal_links before cascading
  const projectPortalLinks = await tx
    .select({ id: portalLinks.id })
    .from(portalLinks)
    .where(eq(portalLinks.projectId, projectId));
  const portalLinkIds = projectPortalLinks.map((pl) => pl.id);

  const portalOutboxConditions = [
    sql`${emailOutbox.payload}->>'projectId' = ${projectId}`,
    ...(portalLinkIds.length > 0
      ? [inArray(sql`${emailOutbox.payload}->>'portalLinkId'`, portalLinkIds)]
      : []),
  ];
  await tx.delete(emailOutbox).where(or(...portalOutboxConditions));

  const deleted = await repo.deleteProjectRecord(projectId, tx);
  if (!deleted) {
    return {
      success: false,
      code: 'DELETE_FAILED',
      error: 'Failed to delete project',
    };
  }

  // Audit event: project.deleted
  await audit(
    {
      action: 'project.deleted',
      actorType: 'owner',
      actorId,
      targetType: 'project',
      targetId: projectId,
      outcome: 'success',
      metadata: {
        project_id: projectId,
        client_id: existing.clientId,
      },
    },
    tx,
  );

  return {
    success: true,
    data: { projectId },
  };
}

export interface TransitionStageChainContext {
  chainId: string;
  chainDepth: number;
  visitedAutomationIds: string[];
}

export interface TransitionProjectStageInTxParams {
  projectId: string;
  targetStageId: string;
  actorType: 'owner' | 'system';
  actorId: string | null;
  now?: Date;
  chainContext?: TransitionStageChainContext;
}

/**
 * Pure transactional pipeline stage transition helper with zero `next/headers` dependencies,
 * shared by `transitionProjectStage()` and the background `workflow-automations-worker`.
 */
export async function transitionProjectStageInTx(
  tx: DbClient,
  params: TransitionProjectStageInTxParams,
): Promise<
  ServiceResult<{
    projectId: string;
    stageId: string;
    stageKey: string;
    advisoryIncompleteTasks: {
      count: number;
      tasks: { id: string; title: string }[];
    };
  }>
> {
  // 1. Fetch project
  const project = await repo.findProjectById(params.projectId, tx);
  if (!project) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  // 2. Fetch target stage
  const toStage = await getPipelineStageById(params.targetStageId, tx);
  if (!toStage) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Target stage not found',
      fields: ['targetStageId'],
    };
  }

  if (params.actorType === 'system' && project.stageId === toStage.id) {
    return {
      success: true,
      data: {
        projectId: project.id,
        stageId: toStage.id,
        stageKey: toStage.key,
        advisoryIncompleteTasks: {
          count: 0,
          tasks: [],
        },
      },
    };
  }

  // 3. Fetch current stage
  const fromStage = await getPipelineStageById(project.stageId, tx);

  // 4. Inspect incomplete tasks for current stage
  const incompleteTasks = await repo.findIncompleteTasksByStage(project.id, project.stageId, tx);

  const now = params.now ?? new Date();

  // 5. Update project stage and activity timestamp
  await repo.updateProjectRecord(
    project.id,
    {
      stageId: toStage.id,
      lastActivityAt: now,
      updatedAt: now,
    },
    tx,
  );

  // 6. Update parent client activity timestamp
  await tx
    .update(clients)
    .set({
      lastActivityAt: now,
      updatedAt: now,
    })
    .where(eq(clients.id, project.clientId));

  // 7. Emit timeline event: project.stage_changed
  await recordTimelineEvent(tx, {
    clientId: project.clientId,
    type: 'project.stage_changed',
    occurredAt: now,
    actorType: params.actorType,
    actorId: params.actorId,
    subjectType: 'project',
    subjectId: project.id,
    data: {
      project_id: project.id,
      from_stage: fromStage?.key ?? 'unknown',
      to_stage: toStage.key,
    },
  });

  // 8. Emit audit log event: project.stage_changed
  await audit(
    {
      action: 'project.stage_changed',
      actorType: params.actorType,
      actorId: params.actorId,
      targetType: 'project',
      targetId: project.id,
      outcome: 'success',
      metadata: {
        project_id: project.id,
        from_stage_id: fromStage?.id ?? project.stageId,
        to_stage_id: toStage.id,
        from_stage: fromStage?.key ?? 'unknown',
        to_stage: toStage.key,
      },
    },
    tx,
  );

  if (project.stageId !== toStage.id) {
    if (toStage.category === 'archived') {
      await cancelProjectScheduledRuns(tx, project.id, now);
    } else {
      await handleDomainTriggerEvent(tx, {
        type: 'stage_changed',
        projectId: project.id,
        fromStageId: project.stageId,
        toStageId: toStage.id,
        transitionId: generateUuidV7(),
        occurredAt: now,
        ...(params.chainContext ?? {}),
      });
    }
  }

  return {
    success: true,
    data: {
      projectId: project.id,
      stageId: toStage.id,
      stageKey: toStage.key,
      advisoryIncompleteTasks: {
        count: incompleteTasks.length,
        tasks: incompleteTasks.map((t) => ({ id: t.id, title: t.title })),
      },
    },
  };
}

export async function transitionProjectStage(
  input: TransitionStageInput,
  actorId: string,
  dbClient: DbClient = defaultDb,
  chainContext?: TransitionStageChainContext,
): Promise<
  ServiceResult<{
    projectId: string;
    stageId: string;
    stageKey: string;
    advisoryIncompleteTasks: {
      count: number;
      tasks: { id: string; title: string }[];
    };
  }>
> {
  return await dbClient.transaction(async (tx) => {
    return transitionProjectStageInTx(tx, {
      projectId: input.projectId,
      targetStageId: input.targetStageId,
      actorType: 'owner',
      actorId,
      chainContext,
    });
  });
}

// --- Shoot Operations ---

export async function createShoot(
  input: CreateShootInput,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ shootId: string; shoot: Shoot }>> {
  const project = await repo.findProjectById(input.projectId, tx);
  if (!project) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  const now = new Date();
  const shootId = generateUuidV7();
  const shoot = await repo.insertShoot(
    {
      id: shootId,
      projectId: input.projectId,
      title: input.title ?? 'Shoot',
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
      timezone: input.timezone ?? 'Europe/Berlin',
      notes: input.notes ?? null,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  if (input.location && input.location.trim().length > 0) {
    await repo.insertShootLocation(
      {
        id: generateUuidV7(),
        shootId: shoot.id,
        name: input.location.trim(),
        order: 1,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    );
  }

  // Recalculate denormalized primary shoot starts_at
  await repo.recalculatePrimaryShoot(project.id, tx);
  await repo.updateProjectRecord(project.id, { lastActivityAt: now }, tx);
  await scheduleShootDateAutomations(tx, shoot.id, now);

  // Emit shoot.scheduled timeline event
  await recordTimelineEvent(tx, {
    clientId: project.clientId,
    type: 'shoot.scheduled',
    occurredAt: now,
    actorType: 'owner',
    actorId,
    subjectType: 'shoot',
    subjectId: shoot.id,
    data: {
      project_id: project.id,
      shoot_id: shoot.id,
      starts_at: shoot.startsAt.toISOString(),
    },
  });

  // Emit shoot.created audit event
  await audit(
    {
      action: 'shoot.created',
      actorType: 'owner',
      actorId,
      targetType: 'shoot',
      targetId: shoot.id,
      outcome: 'success',
      metadata: {
        shoot_id: shoot.id,
        project_id: project.id,
        starts_at: shoot.startsAt.toISOString(),
      },
    },
    tx,
  );

  return {
    success: true,
    data: {
      shootId: shoot.id,
      shoot,
    },
  };
}

export async function updateShoot(
  input: UpdateShootInput,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ shoot: Shoot }>> {
  const existing = await repo.findShootById(input.shootId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot not found',
      fields: ['shootId'],
    };
  }

  const now = new Date();
  const changedFields: string[] = [];
  const updateData: Partial<typeof existing> = {
    updatedAt: now,
  };

  if (input.title !== undefined) {
    updateData.title = input.title;
    changedFields.push('title');
  }
  if (input.startsAt !== undefined) {
    updateData.startsAt = input.startsAt;
    changedFields.push('startsAt');
  }
  if (input.endsAt !== undefined) {
    updateData.endsAt = input.endsAt;
    changedFields.push('endsAt');
  }
  if (input.timezone !== undefined) {
    updateData.timezone = input.timezone;
    changedFields.push('timezone');
  }
  if (input.notes !== undefined) {
    updateData.notes = input.notes;
    changedFields.push('notes');
  }

  const updated = await repo.updateShootRecord(input.shootId, updateData, tx);
  if (!updated) {
    return {
      success: false,
      code: 'UPDATE_FAILED',
      error: 'Failed to update shoot',
    };
  }

  if (input.startsAt !== undefined || input.timezone !== undefined) {
    await repo.recalculatePrimaryShoot(existing.projectId, tx);
    await reconcileShootDateAutomations(tx, updated.id, now);
  }

  await repo.updateProjectRecord(existing.projectId, { lastActivityAt: now }, tx);

  // Emit shoot.updated audit event
  await audit(
    {
      action: 'shoot.updated',
      actorType: 'owner',
      actorId,
      targetType: 'shoot',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        shoot_id: updated.id,
        project_id: updated.projectId,
        changed_fields: changedFields,
      },
    },
    tx,
  );

  return {
    success: true,
    data: { shoot: updated },
  };
}

export async function deleteShoot(
  input: DeleteShootInput,
  actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ shootId: string }>> {
  const existing = await repo.findShootById(input.shootId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot not found',
      fields: ['shootId'],
    };
  }

  const shootRunRows = await tx
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(eq(automationRuns.shootId, input.shootId));

  if (shootRunRows.length > 0) {
    await tx.delete(emailOutbox).where(
      inArray(
        emailOutbox.automationRunId,
        shootRunRows.map((r) => r.id),
      ),
    );
    await tx
      .update(automationRuns)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(
          eq(automationRuns.shootId, input.shootId),
          inArray(automationRuns.status, ['scheduled', 'held']),
        ),
      );
  }

  const deleted = await repo.deleteShootRecord(input.shootId, tx);
  if (!deleted) {
    return {
      success: false,
      code: 'DELETE_FAILED',
      error: 'Failed to delete shoot',
    };
  }

  const now = new Date();
  await repo.recalculatePrimaryShoot(existing.projectId, tx);
  await repo.updateProjectRecord(existing.projectId, { lastActivityAt: now }, tx);
  await reconcileShootDateAutomations(tx, input.shootId, now);

  const [newPrimaryShoot] = await tx
    .select({ id: shoots.id })
    .from(shoots)
    .where(eq(shoots.projectId, existing.projectId))
    .orderBy(asc(shoots.startsAt), asc(shoots.id))
    .limit(1);
  if (newPrimaryShoot) {
    await scheduleShootDateAutomations(tx, newPrimaryShoot.id, now);
  }

  // Emit shoot.deleted audit event
  await audit(
    {
      action: 'shoot.deleted',
      actorType: 'owner',
      actorId,
      targetType: 'shoot',
      targetId: input.shootId,
      outcome: 'success',
      metadata: {
        shoot_id: input.shootId,
        project_id: existing.projectId,
      },
    },
    tx,
  );

  return {
    success: true,
    data: { shootId: input.shootId },
  };
}

// --- Shoot Locations Operations ---

export async function createShootLocation(
  input: CreateShootLocationInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ locationId: string; location: ShootLocation }>> {
  const shoot = await repo.findShootById(input.shootId, tx);
  if (!shoot) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot not found',
      fields: ['shootId'],
    };
  }

  const now = new Date();
  const location = await repo.insertShootLocation(
    {
      id: generateUuidV7(),
      shootId: input.shootId,
      name: input.name,
      addressLine1: input.addressLine1 ?? null,
      addressLine2: input.addressLine2 ?? null,
      postalCode: input.postalCode ?? null,
      city: input.city ?? null,
      countryCode: input.countryCode ?? null,
      notes: input.notes ?? null,
      order: input.order ?? 1,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  return {
    success: true,
    data: {
      locationId: location.id,
      location,
    },
  };
}

export async function updateShootLocation(
  input: UpdateShootLocationInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ location: ShootLocation }>> {
  const existing = await repo.findShootLocationById(input.locationId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot location not found',
      fields: ['locationId'],
    };
  }

  const updateData: Partial<typeof existing> = {};
  if (input.name !== undefined) updateData.name = input.name;
  if (input.addressLine1 !== undefined) updateData.addressLine1 = input.addressLine1;
  if (input.addressLine2 !== undefined) updateData.addressLine2 = input.addressLine2;
  if (input.postalCode !== undefined) updateData.postalCode = input.postalCode;
  if (input.city !== undefined) updateData.city = input.city;
  if (input.countryCode !== undefined) updateData.countryCode = input.countryCode;
  if (input.notes !== undefined) updateData.notes = input.notes;
  if (input.order !== undefined) updateData.order = input.order;

  const updated = await repo.updateShootLocationRecord(input.locationId, updateData, tx);
  if (!updated) {
    return {
      success: false,
      code: 'UPDATE_FAILED',
      error: 'Failed to update shoot location',
    };
  }

  return {
    success: true,
    data: { location: updated },
  };
}

export async function deleteShootLocation(
  input: DeleteShootLocationInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ locationId: string }>> {
  const existing = await repo.findShootLocationById(input.locationId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot location not found',
      fields: ['locationId'],
    };
  }

  await repo.deleteShootLocationRecord(input.locationId, tx);

  return {
    success: true,
    data: { locationId: input.locationId },
  };
}

// --- Shoot Timeline Item Operations ---

export async function createShootTimelineItem(
  input: CreateShootTimelineItemInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ itemId: string; item: ShootTimelineItem }>> {
  const shoot = await repo.findShootById(input.shootId, tx);
  if (!shoot) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot not found',
      fields: ['shootId'],
    };
  }

  if (input.locationId) {
    const location = await repo.findShootLocationById(input.locationId, tx);
    if (!location) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Shoot location not found',
        fields: ['locationId'],
      };
    }
  }

  const now = new Date();
  const item = await repo.insertShootTimelineItem(
    {
      id: generateUuidV7(),
      shootId: input.shootId,
      locationId: input.locationId ?? null,
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
      title: input.title,
      description: input.description ?? null,
      order: input.order ?? 1,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  return {
    success: true,
    data: {
      itemId: item.id,
      item,
    },
  };
}

export async function updateShootTimelineItem(
  input: UpdateShootTimelineItemInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ item: ShootTimelineItem }>> {
  const existing = await repo.findShootTimelineItemById(input.itemId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot timeline item not found',
      fields: ['itemId'],
    };
  }

  if (input.locationId) {
    const location = await repo.findShootLocationById(input.locationId, tx);
    if (!location) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Shoot location not found',
        fields: ['locationId'],
      };
    }
  }

  const updateData: Partial<typeof existing> = {};
  if (input.locationId !== undefined) updateData.locationId = input.locationId;
  if (input.startsAt !== undefined) updateData.startsAt = input.startsAt;
  if (input.endsAt !== undefined) updateData.endsAt = input.endsAt;
  if (input.title !== undefined) updateData.title = input.title;
  if (input.description !== undefined) updateData.description = input.description;
  if (input.order !== undefined) updateData.order = input.order;

  const updated = await repo.updateShootTimelineItemRecord(input.itemId, updateData, tx);
  if (!updated) {
    return {
      success: false,
      code: 'UPDATE_FAILED',
      error: 'Failed to update shoot timeline item',
    };
  }

  return {
    success: true,
    data: { item: updated },
  };
}

export async function deleteShootTimelineItem(
  input: DeleteShootTimelineItemInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ itemId: string }>> {
  const existing = await repo.findShootTimelineItemById(input.itemId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Shoot timeline item not found',
      fields: ['itemId'],
    };
  }

  await repo.deleteShootTimelineItemRecord(input.itemId, tx);

  return {
    success: true,
    data: { itemId: input.itemId },
  };
}

// --- Project Participants Operations ---

export async function createProjectParticipant(
  input: CreateProjectParticipantInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ participantId: string; participant: ProjectParticipant }>> {
  const project = await repo.findProjectById(input.projectId, tx);
  if (!project) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  const now = new Date();
  const participant = await repo.insertProjectParticipant(
    {
      id: generateUuidV7(),
      projectId: input.projectId,
      contactId: input.contactId ?? null,
      name: input.name ?? null,
      email: input.email ?? null,
      phone: input.phone ?? null,
      role: input.role,
      isPrimary: input.isPrimary ?? false,
      notes: input.notes ?? null,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  return {
    success: true,
    data: {
      participantId: participant.id,
      participant,
    },
  };
}

export async function deleteProjectParticipant(
  input: DeleteProjectParticipantInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ participantId: string }>> {
  const existing = await repo.findProjectParticipantById(input.participantId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project participant not found',
      fields: ['participantId'],
    };
  }

  await repo.deleteProjectParticipantRecord(input.participantId, tx);

  return {
    success: true,
    data: { participantId: input.participantId },
  };
}

// --- Project Tasks Operations ---

export async function createProjectTask(
  input: CreateProjectTaskInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ taskId: string; task: ProjectTask }>> {
  const project = await repo.findProjectById(input.projectId, tx);
  if (!project) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project not found',
      fields: ['projectId'],
    };
  }

  if (input.stageId) {
    const stage = await getPipelineStageById(input.stageId, tx);
    if (!stage) {
      return {
        success: false,
        code: 'NOT_FOUND',
        error: 'Pipeline stage not found',
        fields: ['stageId'],
      };
    }
  }

  const now = new Date();
  const task = await repo.insertProjectTask(
    {
      id: generateUuidV7(),
      projectId: input.projectId,
      stageId: input.stageId ?? null,
      title: input.title,
      isCompleted: false,
      dueDate: input.dueDate ?? null,
      order: input.order ?? 1,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  );

  return {
    success: true,
    data: {
      taskId: task.id,
      task,
    },
  };
}

export async function toggleProjectTask(
  input: ToggleProjectTaskInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ task: ProjectTask }>> {
  const existing = await repo.findProjectTaskById(input.taskId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project task not found',
      fields: ['taskId'],
    };
  }

  const now = new Date();
  const newCompleted = !existing.isCompleted;
  const completedAt = newCompleted ? now : null;

  const updated = await repo.updateProjectTaskRecord(
    input.taskId,
    {
      isCompleted: newCompleted,
      completedAt,
      updatedAt: now,
    },
    tx,
  );

  if (!updated) {
    return {
      success: false,
      code: 'UPDATE_FAILED',
      error: 'Failed to toggle project task',
    };
  }

  return {
    success: true,
    data: { task: updated },
  };
}

export async function deleteProjectTask(
  input: DeleteProjectTaskInput,
  _actorId: string,
  tx: DbClient = defaultDb,
): Promise<ServiceResult<{ taskId: string }>> {
  const existing = await repo.findProjectTaskById(input.taskId, tx);
  if (!existing) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: 'Project task not found',
      fields: ['taskId'],
    };
  }

  await repo.deleteProjectTaskRecord(input.taskId, tx);

  return {
    success: true,
    data: { taskId: input.taskId },
  };
}

// --- Kanban Board Operations (TASK-0036) ---

export interface KanbanProject {
  id: string;
  title: string;
  clientId: string;
  clientDisplayName: string;
  stageId: string;
  stageKey: string;
  projectTypeKey: string;
  primaryShootStartsAt: string | null;
  primaryShootTimezone: string | null;
  primaryShootLocationName: string | null;
  currency: string;
  priceMinor: number | null;
  taskCount: number;
  completedTaskCount: number;
  incompleteTasks: {
    id: string;
    title: string;
    stageId: string | null;
  }[];
  lastActivityAt: string;
}

export interface KanbanBoardData {
  stages: PipelineStage[];
  projects: KanbanProject[];
}

export async function getKanbanBoardData(tx: DbClient = defaultDb): Promise<KanbanBoardData> {
  const [stages, projectRows, allTasks, locationRows] = await Promise.all([
    getPipelineStages(tx),
    repo.findKanbanProjects(tx),
    repo.findAllProjectTasks(tx),
    repo.findAllPrimaryShootLocations(tx),
  ]);

  const stageMap = new Map<string, PipelineStage>(stages.map((s) => [s.id, s]));

  const locationMap = new Map<string, string>();
  for (const loc of locationRows) {
    if (!locationMap.has(loc.projectId)) {
      locationMap.set(loc.projectId, loc.locationName);
    }
  }

  const tasksByProject = new Map<string, typeof allTasks>();
  for (const t of allTasks) {
    let list = tasksByProject.get(t.projectId);
    if (!list) {
      list = [];
      tasksByProject.set(t.projectId, list);
    }
    list.push(t);
  }

  const kanbanProjects: KanbanProject[] = projectRows.map((p) => {
    const pTasks = tasksByProject.get(p.id) ?? [];
    const taskCount = pTasks.length;
    const completedTaskCount = pTasks.filter((t) => t.isCompleted).length;
    const incompleteTasks = pTasks
      .filter((t) => !t.isCompleted)
      .map((t) => ({
        id: t.id,
        title: t.title,
        stageId: t.stageId,
      }));

    const stage = stageMap.get(p.stageId);

    return {
      id: p.id,
      title: p.title,
      clientId: p.clientId,
      clientDisplayName: p.clientDisplayName,
      stageId: p.stageId,
      stageKey: stage?.key ?? 'inquiry',
      projectTypeKey: p.projectTypeKey,
      primaryShootStartsAt: p.primaryShootStartsAt ? p.primaryShootStartsAt.toISOString() : null,
      primaryShootTimezone: p.primaryShootTimezone,
      primaryShootLocationName: locationMap.get(p.id) ?? null,
      currency: p.currency,
      priceMinor: p.priceMinor,
      taskCount,
      completedTaskCount,
      incompleteTasks,
      lastActivityAt: p.lastActivityAt.toISOString(),
    };
  });

  return {
    stages,
    projects: kanbanProjects,
  };
}

export interface ProjectDetailShootLocation extends ShootLocation {
  shootTitle?: string;
}

export interface ProjectDetailTimelineItem extends ShootTimelineItem {
  shootTitle?: string;
  locationName?: string | null;
}

export interface ProjectDetailParticipant extends ProjectParticipant {
  contactDisplayName?: string | null;
}

export interface ProjectDetailProposal {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  status: ProposalStatus;
  version: number;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  pricesIncludeTax: boolean;
  isKleinunternehmer: boolean;
  taxNotice?: string | null;
  validUntil: Date | null;
  sentAt: Date | null;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  tokenRevokedAt: Date | null;
  tokenHash: string;
  publicUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectDetailContract {
  id: string;
  projectId: string;
  clientId: string;
  contractNumber: string;
  title: string;
  locale: string;
  status: ContractStatus;
  validUntil: Date | null;
  sentAt: Date | null;
  remindedAt: Date | null;
  reminderCount: number;
  clientSignedAt: Date | null;
  clientSignerName: string | null;
  studioSignedAt: Date | null;
  tokenRevokedAt: Date | null;
  publicUrl: string | null;
  pdfAvailable: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectDetailQuestionnaire {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  status: QuestionnaireStatus;
  locale: QuestionnaireLocale;
  dueAt: Date | null;
  validUntil: Date | null;
  sentAt: Date | null;
  remindedAt: Date | null;
  reminderCount: number;
  submittedAt: Date | null;
  reopenedAt: Date | null;
  timelineSyncedAt: Date | null;
  hasTimelineGroup: boolean;
  fileCount: number;
  tokenRevokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PortalLinkStatus = 'active' | 'expired' | 'revoked' | 'disabled' | 'not_created';

export interface ProjectDetailPortalLink {
  id: string;
  projectId: string;
  clientId: string;
  isEnabled: boolean;
  magicLinkEnabled: boolean;
  status: Exclude<PortalLinkStatus, 'not_created'>;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastAccessedAt: Date | null;
  lastInvitedAt: Date | null;
  portalUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectDetailPortalMessage {
  id: string;
  projectId: string;
  clientId: string;
  authorRole: 'owner' | 'client';
  contactId: string | null;
  body: string;
  readByOwnerAt: Date | null;
  readByClientAt: Date | null;
  createdAt: Date;
}

export interface ProjectDetailData {
  project: Project;
  client: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
  };
  stages: PipelineStage[];
  currentStage: PipelineStage | null;
  shoots: Shoot[];
  locations: ProjectDetailShootLocation[];
  timelineItems: ProjectDetailTimelineItem[];
  participants: ProjectDetailParticipant[];
  tasks: ProjectTask[];
  clientContacts: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    isPrimary: boolean;
  }[];
  proposals?: ProjectDetailProposal[];
  contracts?: ProjectDetailContract[];
  questionnaires?: ProjectDetailQuestionnaire[];
  portalLink?: ProjectDetailPortalLink | null;
  portalMessages?: ProjectDetailPortalMessage[];
  unreadPortalMessagesCount?: number;
}

export async function getProjectDetail(
  projectId: string,
  tx: DbClient = defaultDb,
): Promise<ProjectDetailData | null> {
  const project = await repo.findProjectById(projectId, tx);
  if (!project) return null;

  const [
    stages,
    clientData,
    shoots,
    participants,
    tasks,
    proposalRows,
    contractRows,
    questionnaireRows,
    portalLinkRows,
    portalMessageRows,
  ] = await Promise.all([
    getPipelineStages(tx),
    getClientById(project.clientId, tx),
    repo.findShootsByProjectId(projectId, tx),
    repo.findParticipantsByProjectId(projectId, tx),
    repo.findTasksByProjectId(projectId, tx),
    tx
      .select()
      .from(proposals)
      .where(eq(proposals.projectId, projectId))
      .orderBy(desc(proposals.createdAt)),
    tx
      .select({
        id: contracts.id,
        projectId: contracts.projectId,
        clientId: contracts.clientId,
        contractNumber: contracts.contractNumber,
        title: contracts.title,
        locale: contracts.locale,
        status: contracts.status,
        validUntil: contracts.validUntil,
        sentAt: contracts.sentAt,
        remindedAt: contracts.remindedAt,
        reminderCount: contracts.reminderCount,
        clientSignedAt: contracts.clientSignedAt,
        clientSignerName: contracts.clientSignerName,
        studioSignedAt: contracts.studioSignedAt,
        tokenHash: contracts.tokenHash,
        tokenRevokedAt: contracts.tokenRevokedAt,
        pdfStorageKey: contracts.pdfStorageKey,
        pdfSha256: contracts.pdfSha256,
        createdAt: contracts.createdAt,
        updatedAt: contracts.updatedAt,
      })
      .from(contracts)
      .where(eq(contracts.projectId, projectId))
      .orderBy(desc(contracts.createdAt)),
    tx
      .select({
        id: questionnaires.id,
        projectId: questionnaires.projectId,
        clientId: questionnaires.clientId,
        title: questionnaires.title,
        status: questionnaires.status,
        locale: questionnaires.locale,
        schemaSnapshot: questionnaires.schemaSnapshot,
        dueAt: questionnaires.dueAt,
        validUntil: questionnaires.validUntil,
        sentAt: questionnaires.sentAt,
        remindedAt: questionnaires.remindedAt,
        reminderCount: questionnaires.reminderCount,
        submittedAt: questionnaires.submittedAt,
        reopenedAt: questionnaires.reopenedAt,
        timelineSyncedAt: questionnaires.timelineSyncedAt,
        tokenRevokedAt: questionnaires.tokenRevokedAt,
        createdAt: questionnaires.createdAt,
        updatedAt: questionnaires.updatedAt,
      })
      .from(questionnaires)
      .where(eq(questionnaires.projectId, projectId))
      .orderBy(desc(questionnaires.createdAt)),
    tx
      .select({
        id: portalLinks.id,
        projectId: portalLinks.projectId,
        clientId: portalLinks.clientId,
        isEnabled: portalLinks.isEnabled,
        magicLinkEnabled: portalLinks.magicLinkEnabled,
        tokenEncrypted: portalLinks.tokenEncrypted,
        expiresAt: portalLinks.expiresAt,
        revokedAt: portalLinks.revokedAt,
        lastAccessedAt: portalLinks.lastAccessedAt,
        lastInvitedAt: portalLinks.lastInvitedAt,
        createdAt: portalLinks.createdAt,
        updatedAt: portalLinks.updatedAt,
      })
      .from(portalLinks)
      .where(eq(portalLinks.projectId, projectId))
      .limit(1),
    tx
      .select({
        id: portalMessages.id,
        projectId: portalMessages.projectId,
        clientId: portalMessages.clientId,
        authorRole: portalMessages.authorRole,
        contactId: portalMessages.contactId,
        body: portalMessages.body,
        readByOwnerAt: portalMessages.readByOwnerAt,
        readByClientAt: portalMessages.readByClientAt,
        createdAt: portalMessages.createdAt,
      })
      .from(portalMessages)
      .where(eq(portalMessages.projectId, projectId))
      .orderBy(asc(portalMessages.createdAt), asc(portalMessages.id)),
  ]);

  if (!clientData) return null;

  const currentStage = stages.find((s) => s.id === project.stageId) ?? null;

  const locationsArrays = await Promise.all(
    shoots.map(async (s) => {
      const locs = await repo.findLocationsByShootId(s.id, tx);
      return locs.map((l) => ({
        ...l,
        shootTitle: s.title,
      }));
    }),
  );
  const allLocations: ProjectDetailShootLocation[] = locationsArrays.flat();
  const locationMap = new Map<string, string>(allLocations.map((l) => [l.id, l.name]));

  const timelineArrays = await Promise.all(
    shoots.map(async (s) => {
      const items = await repo.findTimelineItemsByShootId(s.id, tx);
      return items.map((ti) => ({
        ...ti,
        shootTitle: s.title,
        locationName: ti.locationId ? (locationMap.get(ti.locationId) ?? null) : null,
      }));
    }),
  );
  const allTimelineItems: ProjectDetailTimelineItem[] = timelineArrays.flat().sort((a, b) => {
    const timeDiff = new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.order - b.order;
  });

  const contactMap = new Map<string, string>();
  for (const c of clientData.contacts) {
    const fullName =
      [c.givenName, c.familyName].filter(Boolean).join(' ') || clientData.client.displayName;
    contactMap.set(c.id, fullName);
  }

  const enhancedParticipants: ProjectDetailParticipant[] = participants.map((p) => ({
    ...p,
    contactDisplayName: p.contactId ? (contactMap.get(p.contactId) ?? p.name) : p.name,
  }));

  const clientContacts = clientData.contacts.map((c) => ({
    id: c.id,
    displayName:
      [c.givenName, c.familyName].filter(Boolean).join(' ') || clientData.client.displayName,
    email: c.email,
    phone: c.phone,
    isPrimary: c.isPrimary,
  }));

  const primaryContact = clientData.contacts.find((c) => c.isPrimary) ?? clientData.contacts[0];

  // Resolve public link for sent proposals via email_outbox records
  let enhancedProposals: ProjectDetailProposal[] = [];
  if (proposalRows.length > 0) {
    const proposalIds = proposalRows.map((p) => p.id);
    const outboxRows = await tx
      .select({
        proposalId: emailOutbox.proposalId,
        payload: emailOutbox.payload,
        createdAt: emailOutbox.createdAt,
      })
      .from(emailOutbox)
      .where(
        and(inArray(emailOutbox.proposalId, proposalIds), eq(emailOutbox.kind, 'proposal_sent')),
      )
      .orderBy(desc(emailOutbox.createdAt));

    const proposalLinkMap = new Map<string, string>();
    for (const row of outboxRows) {
      if (row.proposalId && !proposalLinkMap.has(row.proposalId)) {
        const payload = row.payload as { token?: string; tokenUrl?: string } | null;
        if (payload?.tokenUrl) {
          proposalLinkMap.set(row.proposalId, payload.tokenUrl);
        } else if (payload?.token) {
          proposalLinkMap.set(row.proposalId, `/p/${payload.token}`);
        }
      }
    }

    enhancedProposals = proposalRows.map((p) => ({
      ...p,
      publicUrl: p.tokenRevokedAt ? null : (proposalLinkMap.get(p.id) ?? null),
    }));
  }

  // Resolve public signing link for active sent contracts via encrypted outbox payloads
  let enhancedContracts: ProjectDetailContract[] = [];
  if (contractRows.length > 0) {
    const sentContracts = contractRows.filter((c) => c.status === 'sent' && !c.tokenRevokedAt);
    const contractLinkMap = new Map<string, string>();

    if (sentContracts.length > 0) {
      const sentIds = sentContracts.map((c) => c.id);
      const tokenHashByContractId = new Map<string, string>(
        sentContracts.map((c) => [c.id, c.tokenHash]),
      );

      const contractOutboxRows = await tx
        .select({
          contractId: emailOutbox.contractId,
          payload: emailOutbox.payload,
        })
        .from(emailOutbox)
        .where(and(inArray(emailOutbox.contractId, sentIds), isNotNull(emailOutbox.payload)))
        .orderBy(desc(emailOutbox.createdAt));

      for (const row of contractOutboxRows) {
        if (!row.contractId || contractLinkMap.has(row.contractId)) continue;
        const expectedHash = tokenHashByContractId.get(row.contractId);
        const payload = row.payload as { encryptedToken?: unknown } | null;
        if (
          expectedHash &&
          typeof payload?.encryptedToken === 'string' &&
          payload.encryptedToken.length > 0
        ) {
          try {
            const plain = await decryptContractOutboxToken(payload.encryptedToken);
            if (hashContractToken(plain) === expectedHash) {
              contractLinkMap.set(row.contractId, `/c/${plain}`);
            }
          } catch {
            // Ignore stale or unreadable outbox ciphertexts
          }
        }
      }
    }

    enhancedContracts = contractRows.map((c) => ({
      id: c.id,
      projectId: c.projectId,
      clientId: c.clientId,
      contractNumber: c.contractNumber,
      title: c.title,
      locale: c.locale,
      status: c.status,
      validUntil: c.validUntil,
      sentAt: c.sentAt,
      remindedAt: c.remindedAt,
      reminderCount: c.reminderCount,
      clientSignedAt: c.clientSignedAt,
      clientSignerName: c.clientSignerName,
      studioSignedAt: c.studioSignedAt,
      tokenRevokedAt: c.tokenRevokedAt,
      publicUrl:
        c.status === 'sent' && !c.tokenRevokedAt ? (contractLinkMap.get(c.id) ?? null) : null,
      pdfAvailable: c.status === 'signed' && Boolean(c.pdfStorageKey && c.pdfSha256),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  }

  // Summarize questionnaires without raw answers, tokenHash, tokenEncrypted, or internalNotes
  let enhancedQuestionnaires: ProjectDetailQuestionnaire[] = [];
  if (questionnaireRows.length > 0) {
    const qIds = questionnaireRows.map((q) => q.id);
    const fileCountRows = await tx
      .select({
        questionnaireId: questionnaireFiles.questionnaireId,
        fileCount: count(questionnaireFiles.id),
      })
      .from(questionnaireFiles)
      .where(inArray(questionnaireFiles.questionnaireId, qIds))
      .groupBy(questionnaireFiles.questionnaireId);

    const fileCountMap = new Map<string, number>();
    for (const row of fileCountRows) {
      fileCountMap.set(row.questionnaireId, row.fileCount);
    }

    enhancedQuestionnaires = questionnaireRows.map((q) => {
      const hasTimelineGroup = q.schemaSnapshot.fields.some(
        (f) => f.type === 'repeatable_group' && f.presetKind === 'timeline',
      );

      return {
        id: q.id,
        projectId: q.projectId,
        clientId: q.clientId,
        title: q.title,
        status: q.status,
        locale: q.locale,
        dueAt: q.dueAt,
        validUntil: q.validUntil,
        sentAt: q.sentAt,
        remindedAt: q.remindedAt,
        reminderCount: q.reminderCount,
        submittedAt: q.submittedAt,
        reopenedAt: q.reopenedAt,
        timelineSyncedAt: q.timelineSyncedAt,
        hasTimelineGroup,
        fileCount: fileCountMap.get(q.id) ?? 0,
        tokenRevokedAt: q.tokenRevokedAt,
        createdAt: q.createdAt,
        updatedAt: q.updatedAt,
      };
    });
  }

  let resolvedPortalLink: ProjectDetailPortalLink | null = null;
  const portalRow = portalLinkRows[0];
  if (portalRow) {
    const now = new Date();
    let linkStatus: ProjectDetailPortalLink['status'] = 'active';
    if (portalRow.revokedAt !== null) {
      linkStatus = 'revoked';
    } else if (!portalRow.isEnabled) {
      linkStatus = 'disabled';
    } else if (portalRow.expiresAt !== null && portalRow.expiresAt.getTime() <= now.getTime()) {
      linkStatus = 'expired';
    }

    let portalUrl: string | null = null;
    if (linkStatus === 'active' && portalRow.tokenEncrypted) {
      try {
        const plainToken = await decryptPortalToken(portalRow.tokenEncrypted, PORTAL_TOKEN_PURPOSE);
        portalUrl = `/portal/${plainToken}`;
      } catch (err) {
        logger.warn(
          {
            portalLinkId: portalRow.id,
            errorClass: err instanceof Error ? err.name : 'UnknownError',
          },
          'Failed to decrypt active portal token in getProjectDetail',
        );
        portalUrl = null;
      }
    }

    resolvedPortalLink = {
      id: portalRow.id,
      projectId: portalRow.projectId,
      clientId: portalRow.clientId,
      isEnabled: portalRow.isEnabled,
      magicLinkEnabled: portalRow.magicLinkEnabled,
      status: linkStatus,
      expiresAt: portalRow.expiresAt,
      revokedAt: portalRow.revokedAt,
      lastAccessedAt: portalRow.lastAccessedAt,
      lastInvitedAt: portalRow.lastInvitedAt,
      portalUrl,
      createdAt: portalRow.createdAt,
      updatedAt: portalRow.updatedAt,
    };
  }

  const unreadPortalMessagesCount = portalMessageRows.filter(
    (m) => m.authorRole === 'client' && m.readByOwnerAt === null,
  ).length;

  return {
    project,
    client: {
      id: clientData.client.id,
      displayName: clientData.client.displayName,
      email: primaryContact?.email ?? null,
      phone: primaryContact?.phone ?? null,
    },
    stages,
    currentStage,
    shoots,
    locations: allLocations,
    timelineItems: allTimelineItems,
    participants: enhancedParticipants,
    tasks,
    clientContacts,
    proposals: enhancedProposals,
    contracts: enhancedContracts,
    questionnaires: enhancedQuestionnaires,
    portalLink: resolvedPortalLink,
    portalMessages: portalMessageRows,
    unreadPortalMessagesCount,
  };
}

export interface ClientProjectSummary {
  id: string;
  title: string;
  projectTypeKey: string;
  stageId: string;
  stageKey: string;
  stageName: string;
  stageColor: string;
  primaryShootStartsAt: string | null;
  primaryShootTimezone: string | null;
  currency: string;
  priceMinor: number | null;
  taskCount: number;
  completedTaskCount: number;
  createdAt: string;
}

export async function getProjectsForClient(
  clientId: string,
  tx: DbClient = defaultDb,
): Promise<ClientProjectSummary[]> {
  const [stages, clientProjects, allTasks] = await Promise.all([
    getPipelineStages(tx),
    repo.findProjectsByClientId(clientId, tx),
    repo.findAllProjectTasks(tx),
  ]);

  const stageMap = new Map<string, PipelineStage>(stages.map((s) => [s.id, s]));

  const tasksByProject = new Map<string, typeof allTasks>();
  for (const t of allTasks) {
    let list = tasksByProject.get(t.projectId);
    if (!list) {
      list = [];
      tasksByProject.set(t.projectId, list);
    }
    list.push(t);
  }

  return clientProjects.map((p) => {
    const stage = stageMap.get(p.stageId);
    const pTasks = tasksByProject.get(p.id) ?? [];
    const taskCount = pTasks.length;
    const completedTaskCount = pTasks.filter((t) => t.isCompleted).length;

    return {
      id: p.id,
      title: p.title,
      projectTypeKey: p.projectTypeKey,
      stageId: p.stageId,
      stageKey: stage?.key ?? 'inquiry',
      stageName: stage?.name ?? 'Inquiry',
      stageColor: stage?.color ?? 'neutral',
      primaryShootStartsAt: p.primaryShootStartsAt ? p.primaryShootStartsAt.toISOString() : null,
      primaryShootTimezone: p.primaryShootTimezone,
      currency: p.currency,
      priceMinor: p.priceMinor,
      taskCount,
      completedTaskCount,
      createdAt: p.createdAt.toISOString(),
    };
  });
}
