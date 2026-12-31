import 'server-only';
import type { DbClient } from '@/server/db/client';
import type { WorkflowAutomation, AutomationRun } from '@/server/db/schema/automations';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import {
  listAutomations,
  getAutomationById,
  createAutomationInDb,
  updateAutomationInDb,
  deleteAutomationInDb,
  pauseAutomationInDb,
  resumeAutomationInDb,
  cancelPendingRunsForAutomationInDb,
  cancelAutomationRunInDb,
  retryAutomationRunInDb,
  listAutomationRuns,
  listEmailMessages,
  listAutomationProjectOptions,
  getPendingAutomationRunCounts,
  type AutomationRunListItem,
  type EmailMessageListItem,
  type AutomationProjectOption,
  type PauseAutomationResult,
  type ResumeAutomationResult,
  type CancelPendingRunsResult,
} from './repo';
import { simulateAutomationRule, type SimulateAutomationRuleResult } from './engine';
import {
  listAutomationsSchema,
  createAutomationSchema,
  updateAutomationSchema,
  listAutomationRunsSchema,
  listEmailMessagesSchema,
  simulateAutomationRuleSchema,
  type ListAutomationsInput,
  type CreateAutomationInput,
  type UpdateAutomationInput,
  type ListAutomationRunsInput,
  type ListEmailMessagesInput,
  type SimulateAutomationRuleInput,
} from './schema';

export async function listAutomationsService(
  rawInput: ListAutomationsInput = {},
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<WorkflowAutomation[]> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = listAutomationsSchema.parse(rawInput);
  return listAutomations(parsed, client);
}

export async function getAutomationService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<WorkflowAutomation> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return getAutomationById(id, client);
}

export async function createAutomationService(
  rawInput: CreateAutomationInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<WorkflowAutomation> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = createAutomationSchema.parse(rawInput);
  return createAutomationInDb(parsed, auth.user.id, client);
}

export async function updateAutomationService(
  id: string,
  rawInput: UpdateAutomationInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<WorkflowAutomation> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = updateAutomationSchema.parse(rawInput);
  return updateAutomationInDb(id, parsed, auth.user.id, client, now);
}

export async function deleteAutomationService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<{ id: string; cancelledRunCount: number }> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return deleteAutomationInDb(id, auth.user.id, client);
}

export async function pauseAutomationService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<PauseAutomationResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return pauseAutomationInDb(id, auth.user.id, client, now);
}

export async function resumeAutomationService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<ResumeAutomationResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return resumeAutomationInDb(id, auth.user.id, client, now);
}

export async function cancelPendingRunsService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<CancelPendingRunsResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return cancelPendingRunsForAutomationInDb(id, auth.user.id, client, now);
}

export async function cancelAutomationRunService(
  runId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<AutomationRun> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return cancelAutomationRunInDb(runId, auth.user.id, client, now);
}

export async function retryAutomationRunService(
  runId: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
  now?: Date,
): Promise<AutomationRun> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return retryAutomationRunInDb(runId, auth.user.id, client, now);
}

export async function simulateAutomationRuleService(
  rawInput: SimulateAutomationRuleInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SimulateAutomationRuleResult> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = simulateAutomationRuleSchema.parse(rawInput);
  return simulateAutomationRule(client, parsed);
}

export async function listAutomationRunsService(
  rawInput: ListAutomationRunsInput = {},
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<{ items: AutomationRunListItem[]; total: number }> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = listAutomationRunsSchema.parse(rawInput);
  return listAutomationRuns(parsed, client);
}

export async function listEmailMessagesService(
  rawInput: ListEmailMessagesInput = {},
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<{ items: EmailMessageListItem[]; total: number }> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = listEmailMessagesSchema.parse(rawInput);
  return listEmailMessages(parsed, client);
}

export async function getPendingAutomationRunCountsService(
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Record<string, number>> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return getPendingAutomationRunCounts(client);
}

export async function listAutomationProjectOptionsService(
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<AutomationProjectOption[]> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return listAutomationProjectOptions(client);
}
