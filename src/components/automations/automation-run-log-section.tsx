'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  History,
  MailCheck,
  RotateCcw,
  Search,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/formatters';
import type { AutomationRun, WorkflowAutomation } from '@/server/db/schema/automations';
import {
  cancelAutomationRunAction,
  retryAutomationRunAction,
  type AutomationActionResult,
} from '@/server/automations/actions';
import {
  EMAIL_DELIVERY_CATEGORY_FILTERS,
  EMAIL_DELIVERY_STATUS_FILTERS,
  RUN_LOG_STATUS_FILTERS,
  canCancelAutomationRun,
  canRetryAutomationRun,
  countAutomationRunsByStatus,
  createAutomationRunLogController,
  filterAutomationRuns,
  filterEmailMessages,
  formatSanitizedErrorClass,
  formatSkipOrSuppressionReason,
  getAutomationLogStatusMeta,
  getEmailCategoryBadgeClass,
  type AutomationLogTab,
  type AutomationProjectOption,
  type AutomationRunListItem,
  type AutomationRunLogStatusFilter,
  type EmailMessageListItem,
  type EmailMessageLogCategoryFilter,
  type EmailMessageLogStatusFilter,
} from './automation-log-helpers';

export interface AutomationRunLogSectionProps {
  initialRuns: readonly AutomationRunListItem[];
  initialEmailMessages: readonly EmailMessageListItem[];
  automations: readonly Pick<WorkflowAutomation, 'id' | 'name'>[];
  projects: readonly AutomationProjectOption[];
  locale: string;
  studioTimezone: string;
  initialTab?: AutomationLogTab;
  initialStatusFilter?: AutomationRunLogStatusFilter;
  initialCancelTarget?: AutomationRunListItem | null;
  cancelRunAction?: (input: { runId: string }) => Promise<AutomationActionResult<AutomationRun>>;
  retryRunAction?: (input: { runId: string }) => Promise<AutomationActionResult<AutomationRun>>;
}

export function AutomationRunLogSection({
  initialRuns,
  initialEmailMessages,
  automations,
  projects,
  locale,
  studioTimezone,
  initialTab = 'runs',
  initialStatusFilter = 'all',
  initialCancelTarget = null,
  cancelRunAction = cancelAutomationRunAction,
  retryRunAction = retryAutomationRunAction,
}: AutomationRunLogSectionProps) {
  const t = useTranslations('automations');
  const router = useRouter();

  const [runs, setRuns] = React.useState<AutomationRunListItem[]>(() => [...initialRuns]);
  const [prevInitialRuns, setPrevInitialRuns] = React.useState(initialRuns);
  if (initialRuns !== prevInitialRuns) {
    setPrevInitialRuns(initialRuns);
    setRuns([...initialRuns]);
  }
  const [activeTab, setActiveTab] = React.useState<AutomationLogTab>(initialTab);
  const [statusFilter, setStatusFilter] =
    React.useState<AutomationRunLogStatusFilter>(initialStatusFilter);
  const [deliveryStatusFilter, setDeliveryStatusFilter] =
    React.useState<EmailMessageLogStatusFilter>('all');
  const [deliveryCategoryFilter, setDeliveryCategoryFilter] =
    React.useState<EmailMessageLogCategoryFilter>('all');
  const [ruleFilter, setRuleFilter] = React.useState('');
  const [projectFilter, setProjectFilter] = React.useState('');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [cancelTarget, setCancelTarget] = React.useState<AutomationRunListItem | null>(
    initialCancelTarget,
  );
  const [cancelTriggerTestId, setCancelTriggerTestId] = React.useState<string | null>(null);
  const [mutatingRunId, setMutatingRunId] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const controller = createAutomationRunLogController({
    runs,
    setRuns,
    activeTab,
    setActiveTab,
    setStatusFilter,
    setDeliveryStatusFilter,
    setDeliveryCategoryFilter,
    setRuleFilter,
    setProjectFilter,
    setSearchQuery,
    cancelTarget,
    setCancelTarget,
    cancelTriggerTestId,
    setCancelTriggerTestId,
    setMutatingRunId,
    setStatusMessage,
    setErrorMessage,
    cancelRunAction,
    retryRunAction,
    router,
    t,
  });

  const runCounts = countAutomationRunsByStatus(runs);
  const runCountsMap = new Map<AutomationRunLogStatusFilter, number>(
    Object.entries(runCounts) as [AutomationRunLogStatusFilter, number][],
  );
  const filteredRuns = filterAutomationRuns(runs, {
    status: statusFilter,
    ruleId: ruleFilter,
    projectId: projectFilter,
    searchQuery,
  });
  const filteredMessages = filterEmailMessages(initialEmailMessages, {
    status: deliveryStatusFilter,
    category: deliveryCategoryFilter,
    projectId: projectFilter,
    searchQuery,
  });

  return (
    <section
      data-testid="automation-run-log-section"
      aria-labelledby="automation-run-log-heading"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-5 min-w-0 max-w-full"
    >
      {/* Header & Tabs */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <History className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="automation-run-log-heading"
              className="text-lg font-semibold tracking-tight text-foreground break-words"
            >
              {t('runLog.title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground max-w-3xl break-words">
            {t('runLog.description')}
          </p>
        </div>

        <div
          role="tablist"
          aria-label={t('runLog.tabsAria')}
          className="grid w-full grid-cols-2 sm:inline-flex sm:w-auto rounded-md border border-border bg-background p-0.5 self-start md:self-auto shrink-0 max-w-full"
        >
          <button
            type="button"
            id="run-log-tab-runs"
            role="tab"
            aria-selected={activeTab === 'runs'}
            aria-controls="run-log-tabpanel-runs"
            tabIndex={activeTab === 'runs' ? 0 : -1}
            data-testid="run-log-tab-runs"
            data-tab="runs"
            onClick={controller.handleTabClick}
            onKeyDown={controller.handleTabKeyDown}
            className={cn(
              'px-2.5 sm:px-3 py-1.5 text-xs font-medium text-center leading-tight rounded-sm min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              activeTab === 'runs'
                ? 'bg-primary text-primary-foreground'
                : 'text-foreground hover:bg-muted',
            )}
          >
            {t('runLog.runsTab', { count: runs.length })}
          </button>
          <button
            type="button"
            id="run-log-tab-deliveries"
            role="tab"
            aria-selected={activeTab === 'deliveries'}
            aria-controls="run-log-tabpanel-deliveries"
            tabIndex={activeTab === 'deliveries' ? 0 : -1}
            data-testid="run-log-tab-deliveries"
            data-tab="deliveries"
            onClick={controller.handleTabClick}
            onKeyDown={controller.handleTabKeyDown}
            className={cn(
              'px-2.5 sm:px-3 py-1.5 text-xs font-medium text-center leading-tight rounded-sm min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              activeTab === 'deliveries'
                ? 'bg-primary text-primary-foreground'
                : 'text-foreground hover:bg-muted',
            )}
          >
            {t('runLog.deliveriesTab', { count: initialEmailMessages.length })}
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMessage && (
        <div
          role="alert"
          data-testid="run-log-error-banner"
          className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="run-log-status-banner"
          className="flex items-center gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* In-Memory Filter Controls */}
      <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3 min-w-0">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 min-w-0">
          <div className="relative min-w-0">
            <Search
              className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label={t('runLog.searchLabel')}
              data-testid="run-log-search-input"
              value={searchQuery}
              onChange={controller.handleSearchChange}
              placeholder={t('runLog.searchPlaceholder')}
              className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
            />
          </div>

          {activeTab === 'runs' ? (
            <select
              aria-label={t('runLog.ruleFilterLabel')}
              data-testid="run-log-filter-rule"
              value={ruleFilter}
              onChange={controller.handleRuleFilterChange}
              className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
            >
              <option value="">{t('runLog.allRulesOption')}</option>
              {automations.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="grid grid-cols-2 gap-2 min-w-0">
              <select
                aria-label={t('runLog.deliveryStatusFilterLabel')}
                data-testid="delivery-log-filter-status"
                value={deliveryStatusFilter}
                onChange={controller.handleDeliveryStatusFilterChange}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
              >
                {EMAIL_DELIVERY_STATUS_FILTERS.map((st) => (
                  <option key={st} value={st}>
                    {t(`runLog.statuses.${st}`)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('runLog.categoryFilterLabel')}
                data-testid="delivery-log-filter-category"
                value={deliveryCategoryFilter}
                onChange={controller.handleDeliveryCategoryFilterChange}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
              >
                <option value="all">{t('runLog.allCategoriesOption')}</option>
                {EMAIL_DELIVERY_CATEGORY_FILTERS.filter((c) => c !== 'all').map((cat) => (
                  <option key={cat} value={cat}>
                    {t(`dryRun.categories.${cat}`)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <select
            aria-label={t('runLog.projectFilterLabel')}
            data-testid="run-log-filter-project"
            value={projectFilter}
            onChange={controller.handleProjectFilterChange}
            className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
          >
            <option value="">{t('runLog.allProjectsOption')}</option>
            {projects.map((proj) => (
              <option key={proj.id} value={proj.id}>
                {proj.title}
              </option>
            ))}
          </select>
        </div>

        {/* Status Filter Chips for Runs */}
        {activeTab === 'runs' && (
          <div
            role="group"
            aria-label={t('runLog.statusFilterLabel')}
            className="flex flex-wrap items-center gap-1.5 min-w-0"
          >
            {RUN_LOG_STATUS_FILTERS.map((st) => {
              const count = runCountsMap.get(st) ?? 0;
              return (
                <button
                  key={st}
                  type="button"
                  data-testid={`run-log-filter-status-${st}`}
                  data-status={st}
                  aria-pressed={statusFilter === st}
                  onClick={controller.handleStatusFilterClick}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium min-h-[36px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    statusFilter === st
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-foreground border-input hover:bg-muted',
                  )}
                >
                  {t(`runLog.statuses.${st}`)} ({String(count)})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Tab Panel 1: Automation Runs */}
      {activeTab === 'runs' && (
        <div
          id="run-log-tabpanel-runs"
          role="tabpanel"
          aria-labelledby="run-log-tab-runs"
          className="min-w-0"
        >
          {filteredRuns.length === 0 ? (
            <div
              data-testid="run-log-empty-runs"
              className="rounded-lg border border-dashed p-8 text-center bg-background space-y-2"
            >
              <History className="mx-auto h-9 w-9 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">{t('runLog.emptyRunsTitle')}</p>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                {t('runLog.emptyRunsDescription')}
              </p>
            </div>
          ) : (
            <ul data-testid="run-log-list" className="space-y-3 min-w-0">
              {filteredRuns.map((run) => {
                const statusMeta = getAutomationLogStatusMeta(run.status);
                const skipText = formatSkipOrSuppressionReason(run.skipReason, t);
                const errorClass = formatSanitizedErrorClass(run.errorCode, t);
                const showCancel = canCancelAutomationRun(run.status);
                const showRetry = canRetryAutomationRun(run.status);
                const isRowMutating = mutatingRunId === run.id;

                return (
                  <li
                    key={run.id}
                    data-testid={`run-log-item-${run.id}`}
                    className="rounded-lg border border-border bg-background p-3.5 sm:p-4 space-y-2.5 min-w-0"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 min-w-0">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-sm font-semibold text-foreground break-words">
                            {run.automationNameSnapshot}
                          </span>
                          <span
                            data-testid={`run-log-status-${run.id}`}
                            className={cn(
                              'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium shrink-0',
                              statusMeta.className,
                            )}
                          >
                            {t(statusMeta.labelKey)}
                          </span>
                          <span className="inline-flex items-center rounded border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground shrink-0">
                            {t(`triggers.${run.triggerType}`)}
                          </span>
                        </div>

                        <p className="text-xs text-muted-foreground break-words">
                          <span>{run.projectTitle ?? t('runLog.unknownProject')}</span>
                          {' · '}
                          <span>{run.clientDisplayName ?? t('runLog.unknownClient')}</span>
                        </p>
                      </div>

                      {(showCancel || showRetry) && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {showCancel && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-testid={`cancel-run-btn-${run.id}`}
                              data-run-id={run.id}
                              disabled={isRowMutating}
                              onClick={controller.handleCancelRunOpenClick}
                              className="min-h-[36px] min-w-[36px] gap-1.5"
                            >
                              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{t('runLog.cancelRunButton')}</span>
                            </Button>
                          )}

                          {showRetry && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-testid={`retry-run-btn-${run.id}`}
                              data-run-id={run.id}
                              disabled={isRowMutating}
                              onClick={controller.handleRetryRunClick}
                              className="min-h-[36px] min-w-[36px] gap-1.5"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {isRowMutating
                                  ? t('runLog.retryingButton')
                                  : t('runLog.retryRunButton')}
                              </span>
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Metadata & Diagnostic Badges */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border text-xs text-muted-foreground min-w-0">
                      <span>
                        {t('runLog.scheduledForLabel', {
                          date: formatDateTime(run.scheduledFor, locale, {
                            timeZone: studioTimezone,
                          }),
                        })}
                      </span>

                      {run.executedAt && (
                        <span>
                          {'· '}
                          {t('runLog.executedAtLabel', {
                            date: formatDateTime(run.executedAt, locale, {
                              timeZone: studioTimezone,
                            }),
                          })}
                        </span>
                      )}

                      {run.attempts > 0 && (
                        <span>
                          {'· '}
                          {t('runLog.attemptsLabel', { count: run.attempts })}
                        </span>
                      )}

                      {skipText && (
                        <span
                          data-testid={`run-log-skip-reason-${run.id}`}
                          className="inline-flex items-center rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:text-amber-200 break-words"
                        >
                          {skipText}
                        </span>
                      )}

                      {errorClass && (
                        <span
                          data-testid={`run-log-error-class-${run.id}`}
                          className="inline-flex items-center rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300 break-words"
                        >
                          {t('runLog.errors.label', { errorClass })}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Tab Panel 2: Metadata-Only Email Delivery Log */}
      {activeTab === 'deliveries' && (
        <div
          id="run-log-tabpanel-deliveries"
          role="tabpanel"
          aria-labelledby="run-log-tab-deliveries"
          className="min-w-0"
        >
          {filteredMessages.length === 0 ? (
            <div
              data-testid="run-log-empty-deliveries"
              className="rounded-lg border border-dashed p-8 text-center bg-background space-y-2"
            >
              <MailCheck className="mx-auto h-9 w-9 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">
                {t('runLog.emptyDeliveriesTitle')}
              </p>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                {t('runLog.emptyDeliveriesDescription')}
              </p>
            </div>
          ) : (
            <ul data-testid="delivery-log-list" className="space-y-3 min-w-0">
              {filteredMessages.map((msg) => {
                const statusMeta = getAutomationLogStatusMeta(msg.status);
                const suppressionText = formatSkipOrSuppressionReason(msg.suppressionReason, t);
                const errorClass = formatSanitizedErrorClass(msg.errorClass, t);
                const roleKey =
                  msg.recipientRole === 'contact' ? 'all_contacts' : msg.recipientRole;

                return (
                  <li
                    key={msg.id}
                    data-testid={`delivery-log-item-${msg.id}`}
                    className="rounded-lg border border-border bg-background p-3.5 sm:p-4 space-y-2 min-w-0"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold text-foreground break-words">
                        {msg.templateName ?? t('runLog.unknownTemplate')}
                      </span>
                      {msg.templateVersion !== null && (
                        <span
                          data-testid={`delivery-log-version-${msg.id}`}
                          className="inline-flex items-center rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] font-mono text-foreground shrink-0"
                        >
                          {t('runLog.templateVersionBadge', { version: msg.templateVersion })}
                        </span>
                      )}
                      <span
                        data-testid={`delivery-log-category-${msg.id}`}
                        className={cn(
                          'inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium shrink-0',
                          getEmailCategoryBadgeClass(msg.category),
                        )}
                      >
                        {t(`dryRun.categories.${msg.category}`)}
                      </span>
                      <span className="inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 text-[11px] font-medium uppercase text-foreground shrink-0">
                        {msg.locale}
                      </span>
                      <span
                        data-testid={`delivery-log-status-${msg.id}`}
                        className={cn(
                          'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium shrink-0',
                          statusMeta.className,
                        )}
                      >
                        {t(statusMeta.labelKey)}
                      </span>
                    </div>

                    {msg.subjectPreview && (
                      <p className="text-xs font-medium text-foreground break-words">
                        {msg.subjectPreview}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border text-xs text-muted-foreground min-w-0">
                      <span>{msg.projectTitle ?? t('runLog.unknownProject')}</span>
                      <span>· {msg.clientDisplayName ?? t('runLog.unknownClient')}</span>
                      <span>· {t(`recipientModes.${roleKey}`)}</span>
                      <span>
                        ·{' '}
                        {msg.sentAt
                          ? t('runLog.sentAtLabel', {
                              date: formatDateTime(msg.sentAt, locale, {
                                timeZone: studioTimezone,
                              }),
                            })
                          : t('runLog.createdAtLabel', {
                              date: formatDateTime(msg.createdAt, locale, {
                                timeZone: studioTimezone,
                              }),
                            })}
                      </span>

                      {suppressionText && (
                        <span
                          data-testid={`delivery-log-suppression-${msg.id}`}
                          className="inline-flex items-center rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:text-amber-200 break-words"
                        >
                          {suppressionText}
                        </span>
                      )}

                      {errorClass && (
                        <span
                          data-testid={`delivery-log-error-class-${msg.id}`}
                          className="inline-flex items-center rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300 break-words"
                        >
                          {t('runLog.errors.label', { errorClass })}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Cancel Run Confirmation Dialog */}
      <Dialog open={Boolean(cancelTarget)} onOpenChange={controller.handleCancelDialogOpenChange}>
        <DialogContent
          data-testid="cancel-run-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-lg min-w-0 max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleCancelDialogCloseAutoFocus}
        >
          <DialogHeader className="pr-10 text-left min-w-0">
            <DialogTitle className="text-lg font-bold">
              {t('runLog.cancelDialog.title')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2 break-words">
              {t('runLog.cancelDialog.description', {
                name: cancelTarget?.automationNameSnapshot ?? '',
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:space-x-0 items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4 min-w-0">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-cancel-run-btn"
              onClick={controller.handleCloseCancelDialog}
              disabled={Boolean(mutatingRunId)}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('runLog.cancelDialog.keepButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-cancel-run-btn"
              onClick={controller.handleConfirmCancelRunClick}
              disabled={Boolean(mutatingRunId)}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {mutatingRunId
                ? t('runLog.cancelDialog.cancellingButton')
                : t('runLog.cancelDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
