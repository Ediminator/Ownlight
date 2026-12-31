import type * as React from 'react';
import type {
  AutomationRun,
  AutomationRunStatus,
  EmailMessageStatus,
  EmailTemplateCategory,
  WorkflowAutomation,
} from '@/server/db/schema/automations';
import type {
  AutomationProjectOption,
  AutomationRunListItem,
  EmailMessageListItem,
} from '@/server/automations/repo';
import type { SimulateAutomationRuleResult } from '@/server/automations/engine';
import type { AutomationActionResult } from '@/server/automations/actions';
import type { SimulateAutomationRuleInput } from '@/server/automations/schema';
import {
  mapAutomationErrorCodeToKey,
  restoreAutomationFocusByTestId,
  type AutomationLocale,
  type TranslationFunction,
} from './automations-helpers';

export type { AutomationProjectOption, AutomationRunListItem, EmailMessageListItem };

export const RUN_LOG_STATUS_FILTERS = [
  'all',
  'scheduled',
  'held',
  'succeeded',
  'skipped',
  'failed',
  'cancelled',
] as const;

export type AutomationRunLogStatusFilter = (typeof RUN_LOG_STATUS_FILTERS)[number];

export const EMAIL_DELIVERY_STATUS_FILTERS = [
  'all',
  'queued',
  'sent',
  'suppressed',
  'failed',
] as const;

export type EmailMessageLogStatusFilter = (typeof EMAIL_DELIVERY_STATUS_FILTERS)[number];

export const EMAIL_DELIVERY_CATEGORY_FILTERS = ['all', 'transactional', 'marketing'] as const;

export type EmailMessageLogCategoryFilter = (typeof EMAIL_DELIVERY_CATEGORY_FILTERS)[number];

export type AutomationLogTab = 'runs' | 'deliveries';

export type AnyAutomationLogStatus = AutomationRunStatus | EmailMessageStatus;

export interface AutomationLogStatusBadgeMeta {
  status: AnyAutomationLogStatus;
  labelKey: string;
  className: string;
}

const STATUS_CLASS_MAP = new Map<AnyAutomationLogStatus, string>([
  ['scheduled', 'bg-blue-500/10 text-blue-800 dark:text-blue-300 border-blue-500/25'],
  ['held', 'bg-amber-500/10 text-amber-900 dark:text-amber-300 border-amber-500/25'],
  ['pending', 'bg-sky-500/10 text-sky-800 dark:text-sky-300 border-sky-500/25'],
  ['processing', 'bg-indigo-500/10 text-indigo-800 dark:text-indigo-300 border-indigo-500/25'],
  ['queued', 'bg-slate-500/10 text-slate-800 dark:text-slate-300 border-slate-500/25'],
  ['succeeded', 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/25'],
  ['sent', 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/25'],
  ['skipped', 'bg-amber-500/10 text-amber-900 dark:text-amber-300 border-amber-500/25'],
  ['suppressed', 'bg-amber-500/10 text-amber-900 dark:text-amber-300 border-amber-500/25'],
  ['cancelled', 'bg-muted text-muted-foreground border-border'],
  [
    'failed',
    'bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800',
  ],
]);

/**
 * Maps an automation run or email delivery status to an accessible badge label key and styles.
 */
export function getAutomationLogStatusMeta(
  status: AnyAutomationLogStatus,
): AutomationLogStatusBadgeMeta {
  return {
    status,
    labelKey: `runLog.statuses.${status}`,
    className: STATUS_CLASS_MAP.get(status) ?? 'bg-muted text-muted-foreground border-border',
  };
}

const KNOWN_REASON_KEYS = new Set<string>([
  'automation_paused',
  'automation_disabled',
  'missing_marketing_consent',
  'project_archived',
  'project_type_mismatch',
  'shoot_rescheduled',
  'no_shoot_scheduled',
  'loop_guard',
  'cycle_detected',
  'stale_window',
  'no_recipient_email',
  'template_inactive',
  'template_not_found',
  'run_not_active',
  'client_erased',
]);

/**
 * Maps a backend `skipReason` or `suppressionReason` enum to a localized string.
 * Unrecognized values fall back to `runLog.reasons.unknown` (never rendering raw text).
 */
export function formatSkipOrSuppressionReason(
  reason: string | null | undefined,
  t: TranslationFunction,
): string | null {
  if (!reason) {
    return null;
  }
  const normalized = reason.trim();
  if (!normalized) {
    return null;
  }
  if (KNOWN_REASON_KEYS.has(normalized)) {
    return t(`runLog.reasons.${normalized}`);
  }
  return t('runLog.reasons.unknown');
}

const SAFE_ERROR_CLASS_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/;

/**
 * Validates and formats a sanitized `errorCode` / `errorClass` token.
 * Rejects multi-word messages, email addresses, or stack traces, falling back
 * to a generic localized error class string.
 */
export function formatSanitizedErrorClass(
  errorCodeOrClass: string | null | undefined,
  t: TranslationFunction,
): string | null {
  if (!errorCodeOrClass) {
    return null;
  }
  const trimmed = errorCodeOrClass.trim();
  if (!trimmed) {
    return null;
  }
  if (SAFE_ERROR_CLASS_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return t('runLog.errors.genericClass');
}

export function canCancelAutomationRun(status: AutomationRunStatus): boolean {
  return status === 'scheduled' || status === 'held' || status === 'pending';
}

export function canRetryAutomationRun(status: AutomationRunStatus): boolean {
  return status === 'failed';
}

export interface AutomationRunFilterOptions {
  status?: AutomationRunLogStatusFilter;
  ruleId?: string;
  projectId?: string;
  searchQuery?: string;
}

/**
 * Filters `automation_runs` rows purely in memory without writing search terms or PII to URLs.
 */
export function filterAutomationRuns(
  runs: readonly AutomationRunListItem[],
  options: AutomationRunFilterOptions = {},
): AutomationRunListItem[] {
  const { status = 'all', ruleId = '', projectId = '', searchQuery = '' } = options;
  const query = searchQuery.trim().toLowerCase();

  return runs.filter((run) => {
    if (status !== 'all' && run.status !== status) {
      return false;
    }
    if (ruleId && run.automationId !== ruleId) {
      return false;
    }
    if (projectId && run.projectId !== projectId) {
      return false;
    }
    if (query) {
      const haystacks = [
        run.automationNameSnapshot,
        run.projectTitle ?? '',
        run.clientDisplayName ?? '',
        run.skipReason ?? '',
        run.errorCode ?? '',
      ];
      if (!haystacks.some((val) => val.toLowerCase().includes(query))) {
        return false;
      }
    }
    return true;
  });
}

export interface EmailMessageFilterOptions {
  status?: EmailMessageLogStatusFilter;
  category?: EmailMessageLogCategoryFilter;
  projectId?: string;
  automationRunId?: string;
  searchQuery?: string;
}

/**
 * Filters metadata-only `email_messages` rows purely in memory.
 */
export function filterEmailMessages(
  messages: readonly EmailMessageListItem[],
  options: EmailMessageFilterOptions = {},
): EmailMessageListItem[] {
  const {
    status = 'all',
    category = 'all',
    projectId = '',
    automationRunId = '',
    searchQuery = '',
  } = options;
  const query = searchQuery.trim().toLowerCase();

  return messages.filter((msg) => {
    if (status !== 'all' && msg.status !== status) {
      return false;
    }
    if (category !== 'all' && msg.category !== category) {
      return false;
    }
    if (projectId && msg.projectId !== projectId) {
      return false;
    }
    if (automationRunId && msg.automationRunId !== automationRunId) {
      return false;
    }
    if (query) {
      const haystacks = [
        msg.templateName ?? '',
        msg.projectTitle ?? '',
        msg.clientDisplayName ?? '',
        msg.subjectPreview ?? '',
        msg.suppressionReason ?? '',
        msg.errorClass ?? '',
      ];
      if (!haystacks.some((val) => val.toLowerCase().includes(query))) {
        return false;
      }
    }
    return true;
  });
}

export type AutomationRunStatusCounts = Record<AutomationRunLogStatusFilter, number>;

/**
 * Counts automation runs across the UI status filter tabs.
 */
export function countAutomationRunsByStatus(
  runs: readonly AutomationRunListItem[],
): AutomationRunStatusCounts {
  const counts: AutomationRunStatusCounts = {
    all: runs.length,
    scheduled: 0,
    held: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
  };

  for (const run of runs) {
    if (run.status === 'scheduled') counts.scheduled += 1;
    else if (run.status === 'held') counts.held += 1;
    else if (run.status === 'succeeded') counts.succeeded += 1;
    else if (run.status === 'skipped') counts.skipped += 1;
    else if (run.status === 'failed') counts.failed += 1;
    else if (run.status === 'cancelled') counts.cancelled += 1;
  }

  return counts;
}

export function getEmailCategoryBadgeClass(category: EmailTemplateCategory): string {
  return category === 'marketing'
    ? 'bg-purple-500/10 text-purple-800 dark:text-purple-300 border-purple-500/25'
    : 'bg-muted text-foreground border-border';
}

export interface AutomationDryRunControllerDeps {
  automation: WorkflowAutomation | null;
  selectedProjectId: string;
  setSelectedProjectId: React.Dispatch<React.SetStateAction<string>>;
  previewLocale: AutomationLocale;
  setPreviewLocale: React.Dispatch<React.SetStateAction<AutomationLocale>>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setResult: React.Dispatch<React.SetStateAction<SimulateAutomationRuleResult | null>>;
  simulateAction: (
    input: SimulateAutomationRuleInput,
  ) => Promise<AutomationActionResult<SimulateAutomationRuleResult>>;
  t: TranslationFunction;
}

function focusSiblingTab(currentTarget: HTMLButtonElement, selector: string): void {
  const tablist = currentTarget.closest('[role="tablist"]');
  tablist?.querySelector<HTMLButtonElement>(selector)?.focus();
}

/**
 * Pure controller factory for `AutomationDryRunModal`.
 */
export function createAutomationDryRunController(deps: AutomationDryRunControllerDeps) {
  const runSimulation = async (projectIdOverride?: string) => {
    if (!deps.automation) {
      return;
    }
    const targetProjectId = projectIdOverride ?? deps.selectedProjectId;
    deps.setIsLoading(true);
    deps.setErrorMessage(null);

    try {
      const res = await deps.simulateAction({
        automationId: deps.automation.id,
        projectId: targetProjectId || null,
      });

      if (res.success) {
        deps.setResult(res.data);
      } else {
        deps.setErrorMessage(deps.t(mapAutomationErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setErrorMessage(deps.t('dryRun.errorLoad'));
    } finally {
      deps.setIsLoading(false);
    }
  };

  const handleProjectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextProjectId = e.target.value;
    deps.setSelectedProjectId(nextProjectId);
    void runSimulation(nextProjectId);
  };

  const handleRunClick = () => {
    void runSimulation();
  };

  const handleLocaleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const locale = e.currentTarget.dataset.locale === 'de' ? 'de' : 'en';
    deps.setPreviewLocale(locale);
  };

  const handleLocaleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    let nextLocale: AutomationLocale | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const currentLocale = e.currentTarget.dataset.locale ?? deps.previewLocale;
      nextLocale = currentLocale === 'en' ? 'de' : 'en';
    } else if (e.key === 'Home') {
      nextLocale = 'en';
    } else if (e.key === 'End') {
      nextLocale = 'de';
    }
    if (nextLocale) {
      e.preventDefault();
      deps.setPreviewLocale(nextLocale);
      focusSiblingTab(e.currentTarget, `[role="tab"][data-locale="${nextLocale}"]`);
    }
  };

  return {
    runSimulation,
    handleProjectChange,
    handleRunClick,
    handleLocaleClick,
    handleLocaleTabKeyDown,
  };
}

/**
 * Pure helper executing the initial dry-run simulation on modal mount when no
 * preloaded result was supplied, guarding against stale updates after unmount.
 */
export function startInitialDryRunEffect(deps: {
  automationId: string;
  initialProjectId: string;
  simulateAction: (
    input: SimulateAutomationRuleInput,
  ) => Promise<AutomationActionResult<SimulateAutomationRuleResult>>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setResult: React.Dispatch<React.SetStateAction<SimulateAutomationRuleResult | null>>;
  t: TranslationFunction;
}): () => void {
  let cancelled = false;
  deps.setIsLoading(true);
  deps.setErrorMessage(null);

  void deps
    .simulateAction({
      automationId: deps.automationId,
      projectId: deps.initialProjectId || null,
    })
    .then((res) => {
      if (cancelled) return;
      if (res.success) {
        deps.setResult(res.data);
      } else {
        deps.setErrorMessage(deps.t(mapAutomationErrorCodeToKey(res.code)));
      }
    })
    .catch(() => {
      if (!cancelled) {
        deps.setErrorMessage(deps.t('dryRun.errorLoad'));
      }
    })
    .finally(() => {
      if (!cancelled) {
        deps.setIsLoading(false);
      }
    });

  return () => {
    cancelled = true;
  };
}

/**
 * Pure handler factory for `AutomationsWorkspace`.
 */
export function createAutomationsWorkspaceHandlers(deps: {
  setDryRunTarget: React.Dispatch<React.SetStateAction<WorkflowAutomation | null>>;
  setDryRunTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
}) {
  const handleDryRun = (automation: WorkflowAutomation) => {
    deps.setDryRunTriggerTestId(`dry-run-automation-${automation.id}`);
    deps.setDryRunTarget(automation);
  };

  const handleCloseDryRun = () => {
    deps.setDryRunTarget(null);
  };

  return {
    handleDryRun,
    handleCloseDryRun,
  };
}

export interface AutomationRunLogControllerDeps {
  runs: AutomationRunListItem[];
  setRuns: React.Dispatch<React.SetStateAction<AutomationRunListItem[]>>;
  activeTab: AutomationLogTab;
  setActiveTab: React.Dispatch<React.SetStateAction<AutomationLogTab>>;
  setStatusFilter: React.Dispatch<React.SetStateAction<AutomationRunLogStatusFilter>>;
  setDeliveryStatusFilter: React.Dispatch<React.SetStateAction<EmailMessageLogStatusFilter>>;
  setDeliveryCategoryFilter: React.Dispatch<React.SetStateAction<EmailMessageLogCategoryFilter>>;
  setRuleFilter: React.Dispatch<React.SetStateAction<string>>;
  setProjectFilter: React.Dispatch<React.SetStateAction<string>>;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  cancelTarget: AutomationRunListItem | null;
  setCancelTarget: React.Dispatch<React.SetStateAction<AutomationRunListItem | null>>;
  cancelTriggerTestId: string | null;
  setCancelTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  setMutatingRunId: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  cancelRunAction: (input: { runId: string }) => Promise<AutomationActionResult<AutomationRun>>;
  retryRunAction: (input: { runId: string }) => Promise<AutomationActionResult<AutomationRun>>;
  router: { refresh: () => void };
  t: TranslationFunction;
}

/**
 * Pure controller factory for `AutomationRunLogSection`.
 */
export function createAutomationRunLogController(deps: AutomationRunLogControllerDeps) {
  const findRunById = (id: string | undefined) =>
    id ? (deps.runs.find((item) => item.id === id) ?? null) : null;

  const handleTabClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nextTab = e.currentTarget.dataset.tab === 'deliveries' ? 'deliveries' : 'runs';
    deps.setActiveTab(nextTab);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    let nextTab: AutomationLogTab | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const currentTab = e.currentTarget.dataset.tab ?? deps.activeTab;
      nextTab = currentTab === 'runs' ? 'deliveries' : 'runs';
    } else if (e.key === 'Home') {
      nextTab = 'runs';
    } else if (e.key === 'End') {
      nextTab = 'deliveries';
    }
    if (nextTab) {
      e.preventDefault();
      deps.setActiveTab(nextTab);
      focusSiblingTab(e.currentTarget, `[role="tab"][data-tab="${nextTab}"]`);
    }
  };

  const handleStatusFilterClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const status = (e.currentTarget.dataset.status ?? 'all') as AutomationRunLogStatusFilter;
    deps.setStatusFilter(status);
  };

  const handleDeliveryStatusFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    deps.setDeliveryStatusFilter(e.target.value as EmailMessageLogStatusFilter);
  };

  const handleDeliveryCategoryFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    deps.setDeliveryCategoryFilter(e.target.value as EmailMessageLogCategoryFilter);
  };

  const handleRuleFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    deps.setRuleFilter(e.target.value);
  };

  const handleProjectFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    deps.setProjectFilter(e.target.value);
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setSearchQuery(e.target.value);
  };

  const handleCancelRunOpenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const run = findRunById(e.currentTarget.dataset.runId);
    if (!run) return;
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setCancelTriggerTestId(`cancel-run-btn-${run.id}`);
    deps.setCancelTarget(run);
  };

  const handleCloseCancelDialog = () => {
    deps.setCancelTarget(null);
  };

  const handleCancelDialogOpenChange = (open: boolean) => {
    if (!open) deps.setCancelTarget(null);
  };

  const handleCancelDialogCloseAutoFocus = (e: Event) => {
    restoreAutomationFocusByTestId(e, deps.cancelTriggerTestId);
  };

  const confirmCancelRun = async () => {
    const target = deps.cancelTarget;
    if (!target) return;
    deps.setMutatingRunId(target.id);
    deps.setErrorMessage(null);

    try {
      const res = await deps.cancelRunAction({ runId: target.id });
      if (res.success) {
        deps.setRuns((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? { ...item, status: res.data.status, updatedAt: res.data.updatedAt }
              : item,
          ),
        );
        deps.setStatusMessage(deps.t('runLog.cancelRunSuccess'));
        deps.router.refresh();
      } else {
        deps.setErrorMessage(deps.t(mapAutomationErrorCodeToKey(res.code)));
      }
      deps.setCancelTarget(null);
    } catch {
      deps.setCancelTarget(null);
      deps.setErrorMessage(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setMutatingRunId(null);
    }
  };

  const handleConfirmCancelRunClick = () => {
    void confirmCancelRun();
  };

  const retryRun = async (runId: string) => {
    deps.setMutatingRunId(runId);
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);

    try {
      const res = await deps.retryRunAction({ runId });
      if (res.success) {
        deps.setRuns((prev) =>
          prev.map((item) =>
            item.id === runId
              ? {
                  ...item,
                  status: res.data.status,
                  attempts: res.data.attempts,
                  errorCode: res.data.errorCode,
                  scheduledFor: res.data.scheduledFor,
                  updatedAt: res.data.updatedAt,
                }
              : item,
          ),
        );
        deps.setStatusMessage(deps.t('runLog.retryRunSuccess'));
        deps.router.refresh();
      } else {
        deps.setErrorMessage(deps.t(mapAutomationErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setErrorMessage(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setMutatingRunId(null);
    }
  };

  const handleRetryRunClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const runId = e.currentTarget.dataset.runId;
    if (!runId) return;
    void retryRun(runId);
  };

  return {
    handleTabClick,
    handleTabKeyDown,
    handleStatusFilterClick,
    handleDeliveryStatusFilterChange,
    handleDeliveryCategoryFilterChange,
    handleRuleFilterChange,
    handleProjectFilterChange,
    handleSearchChange,
    handleCancelRunOpenClick,
    handleCloseCancelDialog,
    handleCancelDialogOpenChange,
    handleCancelDialogCloseAutoFocus,
    confirmCancelRun,
    handleConfirmCancelRunClick,
    retryRun,
    handleRetryRunClick,
  };
}
