'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import type { WorkflowAutomation, AutomationRun } from '@/server/db/schema/automations';
import {
  AutomationNotFoundError,
  AutomationRunNotFoundError,
  AutomationCycleDetectedError,
  AutomationReferenceNotFoundError,
  AutomationInvalidStateError,
  type AutomationRunListItem,
  type EmailMessageListItem,
  type PauseAutomationResult,
  type ResumeAutomationResult,
  type CancelPendingRunsResult,
} from './repo';
import type { SimulateAutomationRuleResult } from './engine';
import {
  listAutomationsService,
  getAutomationService,
  createAutomationService,
  updateAutomationService,
  deleteAutomationService,
  pauseAutomationService,
  resumeAutomationService,
  cancelPendingRunsService,
  cancelAutomationRunService,
  retryAutomationRunService,
  simulateAutomationRuleService,
  listAutomationRunsService,
  listEmailMessagesService,
} from './service';
import {
  listAutomationsSchema,
  createAutomationSchema,
  updateAutomationActionSchema,
  automationIdInputSchema,
  cancelAutomationRunSchema,
  retryAutomationRunSchema,
  simulateAutomationRuleSchema,
  listAutomationRunsSchema,
  listEmailMessagesSchema,
} from './schema';

export type AutomationActionResult<T = unknown> =
  | { success: true; data: T }
  | {
      success: false;
      code: string;
      error: string;
      fields?: string[];
      cycleStagePath?: string[];
    };

function safeRevalidateAutomations(): void {
  const paths = ['/automations', '/en/automations', '/de/automations'];
  for (const path of paths) {
    try {
      revalidatePath(path);
    } catch {
      // Ignore outside Next.js request context (unit/integration tests)
    }
  }
}

function mapAuthError(err: unknown): { success: false; code: string; error: string } {
  if (err instanceof ForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
  }
  return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
}

function formatValidationIssues(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: error.issues[0]?.message ?? 'Validation failed',
    fields: error.issues.map((issue) => issue.path.join('.')),
  };
}

function mapAutomationError(
  error: unknown,
  logContext: string,
  automationId?: string,
): {
  success: false;
  code: string;
  error: string;
  fields?: string[];
  cycleStagePath?: string[];
} {
  if (error instanceof AutomationCycleDetectedError) {
    return {
      success: false,
      code: 'CYCLE_DETECTED',
      error: error.message,
      fields: ['triggerConfig', 'actionsJson'],
      cycleStagePath: error.cycleStagePath,
    };
  }
  if (error instanceof AutomationReferenceNotFoundError) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: error.message,
      fields: [error.field],
    };
  }
  if (error instanceof AutomationNotFoundError || error instanceof AutomationRunNotFoundError) {
    return {
      success: false,
      code: 'NOT_FOUND',
      error: error.message,
    };
  }
  if (error instanceof AutomationInvalidStateError) {
    return {
      success: false,
      code: 'INVALID_STATE',
      error: error.message,
    };
  }

  const msg = error instanceof Error ? error.message : logContext;
  logger.error({ automationId, error: msg }, logContext);
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: logContext,
  };
}

export async function listAutomationsAction(
  rawInput: unknown = {},
): Promise<AutomationActionResult<WorkflowAutomation[]>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = listAutomationsSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const items = await listAutomationsService(parsed.data, { auth, client: defaultDb }, defaultDb);
    return { success: true, data: items };
  } catch (error) {
    return mapAutomationError(error, 'Failed to list workflow automations');
  }
}

export async function getAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<WorkflowAutomation>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = automationIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const item = await getAutomationService(parsed.data.id, { auth, client: defaultDb }, defaultDb);
    return { success: true, data: item };
  } catch (error) {
    return mapAutomationError(error, 'Failed to load workflow automation', parsed.data.id);
  }
}

export async function createAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<WorkflowAutomation>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = createAutomationSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const created = await createAutomationService(
      parsed.data,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: created.id,
        triggerType: created.triggerType,
        isEnabled: created.isEnabled,
        outcome: 'created',
      },
      'Workflow automation created',
    );
    safeRevalidateAutomations();
    return { success: true, data: created };
  } catch (error) {
    return mapAutomationError(error, 'Failed to create workflow automation');
  }
}

export async function updateAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<WorkflowAutomation>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = updateAutomationActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  const { id, ...updateData } = parsed.data;
  try {
    const updated = await updateAutomationService(
      id,
      updateData,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: updated.id,
        triggerType: updated.triggerType,
        isEnabled: updated.isEnabled,
        outcome: 'updated',
      },
      'Workflow automation updated',
    );
    safeRevalidateAutomations();
    return { success: true, data: updated };
  } catch (error) {
    return mapAutomationError(error, 'Failed to update workflow automation', id);
  }
}

export async function deleteAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<{ id: string; cancelledRunCount: number }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = automationIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await deleteAutomationService(
      parsed.data.id,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: res.id,
        cancelledRunCount: res.cancelledRunCount,
        outcome: 'deleted',
      },
      'Workflow automation deleted',
    );
    safeRevalidateAutomations();
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to delete workflow automation', parsed.data.id);
  }
}

export async function pauseAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<PauseAutomationResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = automationIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await pauseAutomationService(
      parsed.data.id,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: parsed.data.id,
        heldRunCount: res.heldRunCount,
        outcome: 'paused',
      },
      'Workflow automation paused',
    );
    safeRevalidateAutomations();
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to pause workflow automation', parsed.data.id);
  }
}

export async function resumeAutomationAction(
  rawInput: unknown,
): Promise<AutomationActionResult<ResumeAutomationResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = automationIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await resumeAutomationService(
      parsed.data.id,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: parsed.data.id,
        resumedRunCount: res.resumedRunCount,
        staleSkippedCount: res.staleSkippedCount,
        outcome: 'resumed',
      },
      'Workflow automation resumed',
    );
    safeRevalidateAutomations();
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to resume workflow automation', parsed.data.id);
  }
}

export async function cancelPendingRunsAction(
  rawInput: unknown,
): Promise<AutomationActionResult<CancelPendingRunsResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = automationIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await cancelPendingRunsService(
      parsed.data.id,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: parsed.data.id,
        cancelledRunCount: res.cancelledRunCount,
        outcome: 'cancelled_pending',
      },
      'Pending automation runs cancelled',
    );
    safeRevalidateAutomations();
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to cancel pending automation runs', parsed.data.id);
  }
}

export async function cancelAutomationRunAction(
  rawInput: unknown,
): Promise<AutomationActionResult<AutomationRun>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = cancelAutomationRunSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const updated = await cancelAutomationRunService(
      parsed.data.runId,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: updated.automationId,
        runId: updated.id,
        status: updated.status,
      },
      'Automation run cancelled',
    );
    safeRevalidateAutomations();
    return { success: true, data: updated };
  } catch (error) {
    return mapAutomationError(error, 'Failed to cancel automation run');
  }
}

export async function retryAutomationRunAction(
  rawInput: unknown,
): Promise<AutomationActionResult<AutomationRun>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = retryAutomationRunSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const updated = await retryAutomationRunService(
      parsed.data.runId,
      { auth, client: defaultDb },
      defaultDb,
    );
    logger.info(
      {
        automationId: updated.automationId,
        runId: updated.id,
        status: updated.status,
      },
      'Automation run retried',
    );
    safeRevalidateAutomations();
    return { success: true, data: updated };
  } catch (error) {
    return mapAutomationError(error, 'Failed to retry automation run');
  }
}

export async function simulateAutomationRuleAction(
  rawInput: unknown,
): Promise<AutomationActionResult<SimulateAutomationRuleResult>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = simulateAutomationRuleSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const result = await simulateAutomationRuleService(
      parsed.data,
      { auth, client: defaultDb },
      defaultDb,
    );
    return { success: true, data: result };
  } catch (error) {
    return mapAutomationError(
      error,
      'Failed to simulate workflow automation',
      parsed.data.automationId,
    );
  }
}

export async function listAutomationRunsAction(
  rawInput: unknown = {},
): Promise<AutomationActionResult<{ items: AutomationRunListItem[]; total: number }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = listAutomationRunsSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await listAutomationRunsService(
      parsed.data,
      { auth, client: defaultDb },
      defaultDb,
    );
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to list automation runs');
  }
}

export async function listEmailMessagesAction(
  rawInput: unknown = {},
): Promise<AutomationActionResult<{ items: EmailMessageListItem[]; total: number }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner();
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = listEmailMessagesSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const res = await listEmailMessagesService(parsed.data, { auth, client: defaultDb }, defaultDb);
    return { success: true, data: res };
  } catch (error) {
    return mapAutomationError(error, 'Failed to list email delivery messages');
  }
}
