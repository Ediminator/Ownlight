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
  Ban,
  CheckCircle2,
  FlaskConical,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Workflow,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import {
  cancelPendingRunsAction,
  createAutomationAction,
  deleteAutomationAction,
  pauseAutomationAction,
  resumeAutomationAction,
  updateAutomationAction,
  type AutomationActionResult,
} from '@/server/automations/actions';
import type {
  CreateAutomationInput,
  UpdateAutomationActionInput,
} from '@/server/automations/schema';
import type {
  CancelPendingRunsResult,
  PauseAutomationResult,
  ResumeAutomationResult,
} from '@/server/automations/repo';
import {
  createAutomationsListController,
  filterAutomations,
  formatActionSummary,
  formatTriggerSummary,
  type AutomationEmailTemplateOption,
  type AutomationStageOption,
  type AutomationStatusFilter,
  type AutomationTemplateOption,
} from './automations-helpers';
import { AutomationRuleModal } from './automation-rule-modal';

export interface AutomationsListProps {
  initialAutomations: WorkflowAutomation[];
  initialPendingCounts: Record<string, number>;
  stages: readonly AutomationStageOption[];
  emailTemplates: readonly AutomationEmailTemplateOption[];
  contractTemplates: readonly AutomationTemplateOption[];
  questionnaireTemplates: readonly AutomationTemplateOption[];
  initialSearchQuery?: string;
  initialStatusFilter?: AutomationStatusFilter;
  initialEditingRule?: WorkflowAutomation | null;
  initialIsModalOpen?: boolean;
  initialToggleTarget?: WorkflowAutomation | null;
  initialCancelPendingTarget?: WorkflowAutomation | null;
  initialDeleteTarget?: WorkflowAutomation | null;
  onDryRun?: (automation: WorkflowAutomation) => void;
  createAction?: (
    input: CreateAutomationInput,
  ) => Promise<AutomationActionResult<WorkflowAutomation>>;
  updateAction?: (
    input: UpdateAutomationActionInput,
  ) => Promise<AutomationActionResult<WorkflowAutomation>>;
  deleteAction?: (input: {
    id: string;
  }) => Promise<AutomationActionResult<{ id: string; cancelledRunCount: number }>>;
  pauseAction?: (input: { id: string }) => Promise<AutomationActionResult<PauseAutomationResult>>;
  resumeAction?: (input: { id: string }) => Promise<AutomationActionResult<ResumeAutomationResult>>;
  cancelPendingAction?: (input: {
    id: string;
  }) => Promise<AutomationActionResult<CancelPendingRunsResult>>;
}

export function AutomationsList({
  initialAutomations,
  initialPendingCounts,
  stages,
  emailTemplates,
  contractTemplates,
  questionnaireTemplates,
  initialSearchQuery = '',
  initialStatusFilter = 'all',
  initialEditingRule = null,
  initialIsModalOpen = false,
  initialToggleTarget = null,
  initialCancelPendingTarget = null,
  initialDeleteTarget = null,
  onDryRun,
  createAction = createAutomationAction,
  updateAction = updateAutomationAction,
  deleteAction = deleteAutomationAction,
  pauseAction = pauseAutomationAction,
  resumeAction = resumeAutomationAction,
  cancelPendingAction = cancelPendingRunsAction,
}: AutomationsListProps) {
  const t = useTranslations('automations');
  const router = useRouter();

  const [automations, setAutomations] = React.useState<WorkflowAutomation[]>(initialAutomations);
  const [pendingCounts, setPendingCounts] =
    React.useState<Record<string, number>>(initialPendingCounts);

  const [searchQuery, setSearchQuery] = React.useState(initialSearchQuery);
  const [statusFilter, setStatusFilter] =
    React.useState<AutomationStatusFilter>(initialStatusFilter);
  const [editingRule, setEditingRule] = React.useState<WorkflowAutomation | null>(
    initialEditingRule,
  );
  const [isModalOpen, setIsModalOpen] = React.useState(initialIsModalOpen);
  const [modalTriggerTestId, setModalTriggerTestId] = React.useState<string | null>(null);
  const [toggleTarget, setToggleTarget] = React.useState<WorkflowAutomation | null>(
    initialToggleTarget,
  );
  const [toggleTriggerTestId, setToggleTriggerTestId] = React.useState<string | null>(null);
  const [cancelPendingTarget, setCancelPendingTarget] = React.useState<WorkflowAutomation | null>(
    initialCancelPendingTarget,
  );
  const [cancelPendingTriggerTestId, setCancelPendingTriggerTestId] = React.useState<string | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = React.useState<WorkflowAutomation | null>(
    initialDeleteTarget,
  );
  const [deleteTriggerTestId, setDeleteTriggerTestId] = React.useState<string | null>(null);
  const [isMutating, setIsMutating] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const controller = createAutomationsListController({
    automations,
    setAutomations,
    setPendingCounts,
    stages,
    setSearchQuery,
    setStatusFilter,
    setEditingRule,
    setIsModalOpen,
    setModalTriggerTestId,
    toggleTarget,
    setToggleTarget,
    toggleTriggerTestId,
    setToggleTriggerTestId,
    cancelPendingTarget,
    setCancelPendingTarget,
    cancelPendingTriggerTestId,
    setCancelPendingTriggerTestId,
    deleteTarget,
    setDeleteTarget,
    deleteTriggerTestId,
    setDeleteTriggerTestId,
    setIsMutating,
    setStatusMessage,
    setErrorMessage,
    createAction,
    updateAction,
    deleteAction,
    pauseAction,
    resumeAction,
    cancelPendingAction,
    onDryRun,
    router,
    t,
  });

  const stagesById = new Map(stages.map((s) => [s.id, s.name]));
  const templatesById = new Map(emailTemplates.map((tpl) => [tpl.id, tpl.name]));
  const contractsById = new Map(contractTemplates.map((c) => [c.id, c.name]));
  const questionnairesById = new Map(questionnaireTemplates.map((q) => [q.id, q.name]));
  const pendingCountsMap = new Map<string, number>(
    Object.entries(pendingCounts).map(([k, v]) => [k, v]),
  );

  const filtered = filterAutomations(automations, { searchQuery, status: statusFilter });

  return (
    <section
      data-testid="automations-list-section"
      aria-labelledby="automations-list-heading"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-5 min-w-0 max-w-full"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Workflow className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="automations-list-heading"
              className="text-lg font-semibold tracking-tight text-foreground"
            >
              {t('list.title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground max-w-2xl">{t('list.description')}</p>
        </div>

        <Button
          type="button"
          onClick={controller.handleCreateClick}
          data-testid="create-automation-btn"
          className="inline-flex items-center gap-2 bg-primary text-primary-foreground min-h-[40px] w-full sm:w-auto shadow-sm shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{t('list.createButton')}</span>
        </Button>
      </div>

      {/* Feedback Banners */}
      {errorMessage && (
        <div
          role="alert"
          data-testid="automations-error-banner"
          className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="automations-status-banner"
          className="flex items-center gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Search & Status Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
        <div className="relative flex-1 max-w-md min-w-0">
          <Search
            className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label={t('list.searchLabel')}
            data-testid="automations-search-input"
            value={searchQuery}
            onChange={controller.handleSearchChange}
            placeholder={t('list.searchPlaceholder')}
            className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
          />
        </div>

        <div
          role="group"
          aria-label={t('list.statusFilterLabel')}
          className="flex flex-wrap items-center gap-1.5"
        >
          {(['all', 'active', 'paused'] as const).map((statusVal) => (
            <button
              key={statusVal}
              type="button"
              data-testid={`automations-filter-status-${statusVal}`}
              data-status={statusVal}
              aria-pressed={statusFilter === statusVal}
              onClick={controller.handleStatusChipClick}
              className={cn(
                'rounded-md border px-3 py-1 text-xs font-medium min-h-[36px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                statusFilter === statusVal
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background text-foreground border-input hover:bg-muted',
              )}
            >
              {t(`list.filters.${statusVal}`)}
            </button>
          ))}
        </div>
      </div>

      {/* Rules List or Empty State */}
      {filtered.length === 0 ? (
        <div
          data-testid="automations-empty-state"
          className="rounded-lg border border-dashed p-8 text-center bg-background space-y-2"
        >
          <Workflow className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">{t('list.emptyTitle')}</p>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {t('list.emptyDescription')}
          </p>
        </div>
      ) : (
        <ul data-testid="automations-list" className="space-y-3">
          {filtered.map((rule) => {
            const pendingCount = pendingCountsMap.get(rule.id) ?? 0;
            const triggerSummary = formatTriggerSummary(rule, {
              stagesById,
              contractTemplatesById: contractsById,
              questionnaireTemplatesById: questionnairesById,
              t,
            });
            const firstAction = rule.actionsJson.at(0);
            const firstActionLabel = firstAction
              ? formatActionSummary(firstAction, { templatesById, stagesById, t })
              : '';
            const extraActionsCount = Math.max(0, rule.actionsJson.length - 1);

            return (
              <li
                key={rule.id}
                data-testid={`automation-card-${rule.id}`}
                className="rounded-lg border border-border bg-background p-4 space-y-3 min-w-0"
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3 min-w-0">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        data-testid={`automation-name-${rule.id}`}
                        className="text-base font-semibold text-foreground break-words"
                      >
                        {rule.name}
                      </h3>

                      <span
                        data-testid={`automation-status-${rule.id}`}
                        className={cn(
                          'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium border shrink-0',
                          rule.isEnabled
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
                            : 'bg-muted text-muted-foreground border-border',
                        )}
                      >
                        {rule.isEnabled ? t('list.status.active') : t('list.status.paused')}
                      </span>

                      {rule.isSystem && (
                        <span
                          data-testid={`automation-system-badge-${rule.id}`}
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold bg-secondary text-secondary-foreground border border-border shrink-0"
                        >
                          {t('list.systemBadge')}
                        </span>
                      )}

                      {rule.projectTypeFilter && (
                        <span
                          data-testid={`automation-project-type-${rule.id}`}
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-background text-muted-foreground border border-border shrink-0"
                        >
                          {t(`projectTypes.${rule.projectTypeFilter}`)}
                        </span>
                      )}
                    </div>

                    {rule.description && (
                      <p className="text-sm text-muted-foreground break-words">
                        {rule.description}
                      </p>
                    )}
                  </div>

                  {/* Rule Controls */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`toggle-automation-${rule.id}`}
                      data-id={rule.id}
                      onClick={controller.handleToggleOpenClick}
                      className="min-h-[36px] gap-1.5"
                    >
                      {rule.isEnabled ? (
                        <>
                          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t('list.pauseButton')}</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t('list.resumeButton')}</span>
                        </>
                      )}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`cancel-pending-automation-${rule.id}`}
                      data-id={rule.id}
                      disabled={pendingCount === 0}
                      onClick={controller.handleCancelPendingOpenClick}
                      className="min-h-[36px] gap-1.5"
                    >
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('list.cancelPendingButton')}</span>
                    </Button>

                    {onDryRun && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title={t('list.dryRunButton')}
                        data-testid={`dry-run-automation-${rule.id}`}
                        data-id={rule.id}
                        onClick={controller.handleDryRunClick}
                        className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                      >
                        <FlaskConical className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">{t('list.dryRunButton')}</span>
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      title={t('list.editButton')}
                      data-testid={`edit-automation-${rule.id}`}
                      data-id={rule.id}
                      onClick={controller.handleEditClick}
                      className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      <span className="sr-only">{t('list.editButton')}</span>
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      title={t('list.deleteButton')}
                      data-testid={`delete-automation-${rule.id}`}
                      data-id={rule.id}
                      onClick={controller.handleDeleteOpenClick}
                      className="min-h-[36px] min-w-[36px] px-2 text-red-600 dark:text-red-400 hover:bg-destructive/10"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span className="sr-only">{t('list.deleteButton')}</span>
                    </Button>
                  </div>
                </div>

                {/* Trigger, Actions & Pending Summary Strip */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border text-xs">
                  <span
                    data-testid={`automation-trigger-badge-${rule.id}`}
                    className="inline-flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 font-medium text-foreground break-words max-w-full"
                  >
                    <Zap className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="min-w-0 break-words">
                      <span>{t(`triggers.${rule.triggerType}`)}: </span>
                      <span
                        data-testid={`automation-trigger-summary-${rule.id}`}
                        className="font-normal text-muted-foreground"
                      >
                        {triggerSummary}
                      </span>
                    </span>
                  </span>

                  <span
                    data-testid={`automation-actions-summary-${rule.id}`}
                    className="inline-block rounded-md border border-border bg-muted/40 px-2 py-1 text-foreground break-words max-w-full"
                  >
                    <span className="font-medium">
                      {t('list.actionsCount', { count: rule.actionsJson.length })}:{' '}
                    </span>
                    <span className="text-muted-foreground">
                      {firstActionLabel}
                      {extraActionsCount > 0
                        ? ` (${t('actionsSummary.moreCount', { count: extraActionsCount })})`
                        : ''}
                    </span>
                  </span>

                  <span
                    data-testid={`automation-pending-count-${rule.id}`}
                    className={cn(
                      'inline-flex items-center rounded-md border px-2 py-1 font-medium',
                      pendingCount > 0
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-300'
                        : 'border-border bg-background text-muted-foreground',
                    )}
                  >
                    {t('list.pendingCount', { count: pendingCount })}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* A5 Pause / Resume Confirmation Dialog */}
      <Dialog open={Boolean(toggleTarget)} onOpenChange={controller.handleToggleDialogOpenChange}>
        <DialogContent
          data-testid="automation-toggle-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-lg min-w-0 max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleToggleDialogCloseAutoFocus}
        >
          <DialogHeader className="pr-10 text-left min-w-0">
            <DialogTitle className="text-lg font-bold">
              {toggleTarget?.isEnabled
                ? t('list.toggleDialog.pauseTitle')
                : t('list.toggleDialog.resumeTitle')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2">
              {toggleTarget?.isEnabled
                ? t('list.toggleDialog.pauseDescription', { name: toggleTarget.name })
                : t('list.toggleDialog.resumeDescription', { name: toggleTarget?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:space-x-0 items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4 min-w-0">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-toggle-automation-btn"
              onClick={controller.handleCloseToggleDialog}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('list.toggleDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              data-testid="confirm-toggle-automation-btn"
              onClick={controller.handleConfirmToggleClick}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground"
            >
              {isMutating
                ? t('list.toggleDialog.submittingButton')
                : toggleTarget?.isEnabled
                  ? t('list.toggleDialog.pauseConfirm')
                  : t('list.toggleDialog.resumeConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* A5 Cancel All Pending Confirmation Dialog */}
      <Dialog
        open={Boolean(cancelPendingTarget)}
        onOpenChange={controller.handleCancelPendingDialogOpenChange}
      >
        <DialogContent
          data-testid="automation-cancel-pending-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-lg min-w-0 max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleCancelPendingDialogCloseAutoFocus}
        >
          <DialogHeader className="pr-10 text-left min-w-0">
            <DialogTitle className="text-lg font-bold">
              {t('list.cancelPendingDialog.title')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2">
              {t('list.cancelPendingDialog.description', {
                name: cancelPendingTarget?.name ?? '',
                count: cancelPendingTarget
                  ? (pendingCountsMap.get(cancelPendingTarget.id) ?? 0)
                  : 0,
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:space-x-0 items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4 min-w-0">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-cancel-pending-btn"
              onClick={controller.handleCloseCancelPendingDialog}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('list.cancelPendingDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-cancel-pending-btn"
              onClick={controller.handleConfirmCancelPendingClick}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {isMutating
                ? t('list.cancelPendingDialog.cancellingButton')
                : t('list.cancelPendingDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Rule Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={controller.handleDeleteDialogOpenChange}>
        <DialogContent
          data-testid="automation-delete-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-lg min-w-0 max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleDeleteDialogCloseAutoFocus}
        >
          <DialogHeader className="pr-10 text-left min-w-0">
            <DialogTitle className="text-lg font-bold">{t('list.deleteDialog.title')}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2">
              {t('list.deleteDialog.description', {
                name: deleteTarget?.name ?? '',
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:space-x-0 items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4 min-w-0">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-delete-automation-btn"
              onClick={controller.handleCloseDeleteDialog}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('list.deleteDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-delete-automation-btn"
              onClick={controller.handleConfirmDeleteClick}
              disabled={isMutating}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {isMutating
                ? t('list.deleteDialog.deletingButton')
                : t('list.deleteDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rule Create / Edit Modal */}
      <AutomationRuleModal
        rule={editingRule}
        isOpen={isModalOpen}
        triggerTestId={modalTriggerTestId}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        onClose={controller.handleCloseModal}
        onSave={controller.handleSaveRule}
      />
    </section>
  );
}
