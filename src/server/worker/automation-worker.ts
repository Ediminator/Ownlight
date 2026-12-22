import 'server-only';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { automationRuns, type AutomationRunStatus } from '@/server/db/schema/automations';
import { audit } from '@/server/audit';
import { logger as defaultLogger } from '@/server/log';
import { recordTimelineEvent } from '@/server/timeline/service';
import {
  calculateNextAttemptDate,
  isTerminalRetry,
  type BackoffOptions,
} from '@/server/jobs/backoff';
import { sanitizeOutboxError } from '@/server/email/outbox';
import {
  executeClaimedAutomationRun,
  reconcileAllEnabledDateAutomations,
  type MoveStageHandlerContext,
} from '@/server/automations/engine';
import { AutomationReferenceNotFoundError } from '@/server/automations/repo';
import { transitionProjectStageInTx } from '@/server/projects/service';

export interface AutomationWorkerTickOptions {
  dbClient?: DbClient;
  signal?: AbortSignal;
  logger?: typeof defaultLogger;
  batchSize?: number;
  now?: Date;
  backoffOptions?: BackoffOptions;
  onMoveStage?: (ctx: MoveStageHandlerContext) => Promise<void>;
}

export interface AutomationWorkerTickResult {
  reconciledShoots: number;
  reconciledScheduledCount: number;
  claimedCount: number;
  succeededCount: number;
  skippedCount: number;
  failedCount: number;
  retriedCount: number;
}

async function defaultWorkerMoveStageHandler(ctx: MoveStageHandlerContext): Promise<void> {
  const result = await transitionProjectStageInTx(ctx.tx, {
    projectId: ctx.projectId,
    targetStageId: ctx.targetStageId,
    actorType: 'system',
    actorId: null,
    chainContext: {
      chainId: ctx.chainId,
      chainDepth: ctx.chainDepth,
      visitedAutomationIds: ctx.visitedAutomationIds,
    },
  });

  if (!result.success) {
    if (result.code === 'NOT_FOUND') {
      throw new AutomationReferenceNotFoundError(result.error, 'targetStageId');
    }
    throw new Error(result.error);
  }
}

/**
 * Background worker tick for workflow automations (`workflow-automations-worker`, TASK-0100 / AC-3, AC-4, AC-5).
 * 1. Reconciles eligible `days_before_shoot` / `days_after_shoot` runs for enabled rules.
 * 2. Claims due `scheduled` and `pending` runs in batches (default 20) with `FOR UPDATE SKIP LOCKED`.
 * 3. Executes JIT checks and actions (`send_email`, `create_task`, `move_stage`), isolating errors per run.
 */
export async function runAutomationWorkerTick(
  options: AutomationWorkerTickOptions = {},
): Promise<AutomationWorkerTickResult> {
  const dbClient = options.dbClient ?? defaultDb;
  const log = options.logger ?? defaultLogger;
  const batchSize = options.batchSize ?? 20;
  const now = options.now ?? new Date();
  const moveStageHandler = options.onMoveStage ?? defaultWorkerMoveStageHandler;

  if (options.signal?.aborted) {
    return {
      reconciledShoots: 0,
      reconciledScheduledCount: 0,
      claimedCount: 0,
      succeededCount: 0,
      skippedCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  // 1. Reconcile date-based shoot triggers for enabled rules
  const reconcileResult = await reconcileAllEnabledDateAutomations(dbClient, now, {
    signal: options.signal,
  });

  if (options.signal?.aborted) {
    return {
      reconciledShoots: reconcileResult.shootCount,
      reconciledScheduledCount: reconcileResult.scheduledCount,
      claimedCount: 0,
      succeededCount: 0,
      skippedCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  // 2. Claim due scheduled/pending runs atomically with FOR UPDATE SKIP LOCKED
  const originalStatuses = new Map<string, AutomationRunStatus>();
  const claimedRuns = await dbClient.transaction(async (tx) => {
    const dueRuns = await tx
      .select()
      .from(automationRuns)
      .where(
        and(
          inArray(automationRuns.status, ['scheduled', 'pending']),
          lte(automationRuns.scheduledFor, now),
        ),
      )
      .orderBy(
        asc(automationRuns.scheduledFor),
        asc(automationRuns.createdAt),
        asc(automationRuns.id),
      )
      .limit(batchSize)
      .for('update', { skipLocked: true });

    if (dueRuns.length === 0) {
      return [];
    }

    for (const run of dueRuns) {
      originalStatuses.set(run.id, run.status);
    }

    const updatedRuns = await tx
      .update(automationRuns)
      .set({
        status: 'processing',
        updatedAt: now,
      })
      .where(
        inArray(
          automationRuns.id,
          dueRuns.map((r) => r.id),
        ),
      )
      .returning();

    const updatedById = new Map(updatedRuns.map((r) => [r.id, r]));
    return dueRuns
      .map((r) => updatedById.get(r.id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
  });

  let succeededCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let retriedCount = 0;

  for (const [i, run] of claimedRuns.entries()) {
    if (options.signal?.aborted) {
      // Restore remaining claimed runs so they are not orphaned in 'processing'
      const remaining = claimedRuns.slice(i);
      for (const rem of remaining) {
        const restoreStatus = originalStatuses.get(rem.id) ?? 'pending';
        await dbClient
          .update(automationRuns)
          .set({ status: restoreStatus, updatedAt: new Date() })
          .where(eq(automationRuns.id, rem.id));
      }
      break;
    }

    try {
      const execResult = await executeClaimedAutomationRun(dbClient, run, {
        now,
        onMoveStage: moveStageHandler,
      });

      if (execResult.status === 'succeeded') {
        succeededCount += 1;
      } else {
        skippedCount += 1;
      }
    } catch (err) {
      const newAttempts = run.attempts + 1;
      const isTerminal = isTerminalRetry(newAttempts);
      const nextAttemptAt = calculateNextAttemptDate(newAttempts, {
        ...options.backoffOptions,
        now,
      });

      const rawMsg = err instanceof Error ? err.message : String(err);
      const errorClass = (err instanceof Error ? err.constructor.name : 'AutomationError').slice(
        0,
        64,
      );
      const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

      log.warn(
        {
          automationId: run.automationId,
          runId: run.id,
          projectId: run.projectId,
          attempts: newAttempts,
          isTerminal,
          errorClass,
        },
        'Automation run execution failed',
      );

      if (isTerminal) {
        failedCount += 1;
        await dbClient.transaction(async (tx) => {
          await tx
            .update(automationRuns)
            .set({
              status: 'failed',
              attempts: newAttempts,
              errorCode: errorClass,
              errorSummary: sanitizedError,
              executedAt: now,
              updatedAt: now,
            })
            .where(eq(automationRuns.id, run.id));

          await recordTimelineEvent(tx, {
            clientId: run.clientId,
            type: 'automation.failed',
            occurredAt: now,
            actorType: 'system',
            actorId: null,
            subjectType: 'automation_run',
            subjectId: run.id,
            data: {
              automation_id: run.automationId,
              automation_run_id: run.id,
              trigger_type: run.triggerType,
            },
          });

          await audit(
            {
              actorType: 'system',
              actorId: null,
              action: 'automation.failed',
              targetType: 'automation_run',
              targetId: run.id,
              outcome: 'failure',
              metadata: {
                automation_id: run.automationId,
                automation_run_id: run.id,
                project_id: run.projectId,
                client_id: run.clientId,
                trigger_type: run.triggerType,
                error_code: errorClass,
                error_class: errorClass,
                attempts: newAttempts,
              },
            },
            tx,
          );
        });
      } else {
        retriedCount += 1;
        await dbClient
          .update(automationRuns)
          .set({
            status: 'pending',
            attempts: newAttempts,
            scheduledFor: nextAttemptAt,
            errorCode: errorClass,
            errorSummary: sanitizedError,
            updatedAt: now,
          })
          .where(eq(automationRuns.id, run.id));
      }
    }
  }

  return {
    reconciledShoots: reconcileResult.shootCount,
    reconciledScheduledCount: reconcileResult.scheduledCount,
    claimedCount: claimedRuns.length,
    succeededCount,
    skippedCount,
    failedCount,
    retriedCount,
  };
}
