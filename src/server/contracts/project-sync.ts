import 'server-only';
import { eq, asc, and, inArray } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { projects, pipelineStages, projectTasks } from '@/server/db/schema/projects';
import { clients } from '@/server/db/schema/clients';
import { audit } from '@/server/audit';
import { recordTimelineEvent } from '@/server/timeline/service';
import { generateUuidV7 } from '@/lib/id';
import { handleDomainTriggerEvent } from '@/server/automations/engine';

export interface SyncProjectOnContractSignedOptions {
  actorType?: 'owner' | 'token' | 'client' | 'system';
  actorId?: string | null;
}

export interface SyncProjectOnContractSignedResult {
  advanced: boolean;
  fromStageKey: string | null;
  toStageKey: string | null;
  completedTaskCount: number;
}

const CONTRACT_SIGNED_TASK_TITLES = new Set([
  'contract_signed',
  'contract signed',
  'countersign contract',
  'contract_countersigned',
  'sign contract',
  'vertrag unterzeichnet',
  'vertrag gegenzeichnen',
]);

/**
 * Advances project pipeline stage from 'inquiry' to 'booked' when a contract becomes fully 'signed'
 * and marks any 'contract_signed' / "Contract Signed" checklist item as completed (TASK-0068 / ADR-0019 §6.2).
 */
export async function syncProjectOnContractSigned(
  projectId: string,
  tx: DbClient = defaultDb,
  options?: SyncProjectOnContractSignedOptions,
): Promise<SyncProjectOnContractSignedResult> {
  const [project] = await tx
    .select({
      id: projects.id,
      clientId: projects.clientId,
      stageId: projects.stageId,
      stageKey: pipelineStages.key,
      stageCategory: pipelineStages.category,
    })
    .from(projects)
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    return {
      advanced: false,
      fromStageKey: null,
      toStageKey: null,
      completedTaskCount: 0,
    };
  }

  const now = new Date();
  let advanced = false;
  let toStageKey: string | null = project.stageKey;

  if (project.stageCategory === 'inquiry' || project.stageKey === 'inquiry') {
    const [bookedStage] = await tx
      .select({
        id: pipelineStages.id,
        key: pipelineStages.key,
      })
      .from(pipelineStages)
      .where(eq(pipelineStages.category, 'booked'))
      .orderBy(asc(pipelineStages.position))
      .limit(1);

    if (bookedStage && bookedStage.id !== project.stageId) {
      await tx
        .update(projects)
        .set({
          stageId: bookedStage.id,
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(projects.id, project.id));

      await tx
        .update(clients)
        .set({
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(clients.id, project.clientId));

      const actorType = options?.actorType ?? 'system';
      const actorId = options?.actorId ?? null;

      await recordTimelineEvent(tx, {
        clientId: project.clientId,
        type: 'project.stage_changed',
        occurredAt: now,
        actorType,
        actorId,
        subjectType: 'project',
        subjectId: project.id,
        data: {
          project_id: project.id,
          from_stage: project.stageKey,
          to_stage: bookedStage.key,
        },
      });

      await audit(
        {
          action: 'project.stage_changed',
          actorType,
          actorId: actorId ?? 'contract-signing-sync',
          targetType: 'project',
          targetId: project.id,
          outcome: 'success',
          metadata: {
            project_id: project.id,
            from_stage_id: project.stageId,
            to_stage_id: bookedStage.id,
            from_stage: project.stageKey,
            to_stage: bookedStage.key,
          },
        },
        tx,
      );

      advanced = true;
      toStageKey = bookedStage.key;

      await handleDomainTriggerEvent(tx, {
        type: 'stage_changed',
        projectId: project.id,
        fromStageId: project.stageId,
        toStageId: bookedStage.id,
        transitionId: generateUuidV7(),
        occurredAt: now,
      });
    }
  }

  // Mark any incomplete 'contract_signed' / "Contract Signed" checklist items completed
  const incompleteTasks = await tx
    .select({
      id: projectTasks.id,
      title: projectTasks.title,
    })
    .from(projectTasks)
    .where(and(eq(projectTasks.projectId, project.id), eq(projectTasks.isCompleted, false)));

  const matchingTaskIds = incompleteTasks
    .filter((t) => CONTRACT_SIGNED_TASK_TITLES.has(t.title.trim().toLowerCase()))
    .map((t) => t.id);

  if (matchingTaskIds.length > 0) {
    await tx
      .update(projectTasks)
      .set({
        isCompleted: true,
        completedAt: now,
        updatedAt: now,
      })
      .where(inArray(projectTasks.id, matchingTaskIds));
  }

  return {
    advanced,
    fromStageKey: project.stageKey,
    toStageKey,
    completedTaskCount: matchingTaskIds.length,
  };
}
