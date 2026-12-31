'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import {
  simulateAutomationRuleAction,
  type AutomationActionResult,
} from '@/server/automations/actions';
import type { SimulateAutomationRuleInput } from '@/server/automations/schema';
import type {
  SimulationActionPreview,
  SimulateAutomationRuleResult,
} from '@/server/automations/engine';
import { createAutomationDialogHandlers, type AutomationLocale } from './automations-helpers';
import {
  createAutomationDryRunController,
  formatSkipOrSuppressionReason,
  getEmailCategoryBadgeClass,
  startInitialDryRunEffect,
  type AutomationProjectOption,
} from './automation-log-helpers';

export interface AutomationDryRunModalProps {
  automation: WorkflowAutomation | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  projects: readonly AutomationProjectOption[];
  initialPreviewLocale?: AutomationLocale;
  initialProjectId?: string;
  initialResult?: SimulateAutomationRuleResult | null;
  initialError?: string | null;
  onClose: () => void;
  simulateAction?: (
    input: SimulateAutomationRuleInput,
  ) => Promise<AutomationActionResult<SimulateAutomationRuleResult>>;
}

interface DryRunBodyProps {
  automation: WorkflowAutomation;
  projects: readonly AutomationProjectOption[];
  initialPreviewLocale: AutomationLocale;
  initialProjectId: string;
  initialResult: SimulateAutomationRuleResult | null;
  initialError: string | null;
  onClose: () => void;
  simulateAction: (
    input: SimulateAutomationRuleInput,
  ) => Promise<AutomationActionResult<SimulateAutomationRuleResult>>;
}

function DryRunModalBody({
  automation,
  projects,
  initialPreviewLocale,
  initialProjectId,
  initialResult,
  initialError,
  onClose,
  simulateAction,
}: DryRunBodyProps) {
  const t = useTranslations('automations');

  const [selectedProjectId, setSelectedProjectId] = React.useState(initialProjectId);
  const [previewLocale, setPreviewLocale] = React.useState<AutomationLocale>(initialPreviewLocale);
  const [isLoading, setIsLoading] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(initialError);
  const [result, setResult] = React.useState<SimulateAutomationRuleResult | null>(initialResult);

  const controller = createAutomationDryRunController({
    automation,
    selectedProjectId,
    setSelectedProjectId,
    previewLocale,
    setPreviewLocale,
    setIsLoading,
    setErrorMessage,
    setResult,
    simulateAction,
    t,
  });

  React.useEffect(() => {
    if (initialResult !== null) {
      return;
    }
    return startInitialDryRunEffect({
      automationId: automation.id,
      initialProjectId,
      simulateAction,
      setIsLoading,
      setErrorMessage,
      setResult,
      t,
    });
  }, [automation.id, initialProjectId, initialResult, simulateAction, t]);

  const renderEmailActionPreview = (
    action: Extract<SimulationActionPreview, { type: 'send_email' }>,
  ) => {
    const localized = previewLocale === 'de' ? action.de : action.en;

    return (
      <div
        key={`dry-run-action-${String(action.index)}`}
        data-testid={`dry-run-action-${String(action.index)}`}
        className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <Mail className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
            <h4 className="text-sm font-semibold text-foreground break-words min-w-0">
              {action.templateFound && action.templateName
                ? t('dryRun.actionEmailHeading', {
                    index: action.index + 1,
                    template: action.templateName,
                  })
                : t('dryRun.actionEmailMissingTemplate', { index: action.index + 1 })}
            </h4>
          </div>

          {action.category && (
            <span
              data-testid={`dry-run-email-category-${String(action.index)}`}
              className={cn(
                'inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium shrink-0',
                getEmailCategoryBadgeClass(action.category),
              )}
            >
              {t(`dryRun.categories.${action.category}`)}
            </span>
          )}
        </div>

        {/* Recipient & Consent Diagnostics */}
        <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3 min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('dryRun.recipientsTitle')}
          </p>
          {action.recipients.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('dryRun.noRecipientsResolved')}</p>
          ) : (
            <ul className="space-y-1.5">
              {action.recipients.map((recipient, rIdx) => {
                const testId = `dry-run-consent-status-${String(action.index)}-${String(rIdx)}`;
                let statusText = t('dryRun.consentNotApplicable');
                let statusClass = 'bg-muted text-foreground border-border';

                if (recipient.suppressionReason === 'missing_marketing_consent') {
                  statusText = t('dryRun.consentSuppressedMissing');
                  statusClass =
                    'bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800';
                } else if (recipient.suppressionReason === 'no_recipient_email') {
                  statusText = t('dryRun.consentSuppressedNoEmail');
                  statusClass =
                    'bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800';
                } else if (recipient.consentRequired && recipient.consentStatus === 'granted') {
                  statusText = t('dryRun.consentGranted');
                  statusClass =
                    'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/25';
                }

                return (
                  <li
                    key={`${recipient.recipientRole}-${String(rIdx)}`}
                    data-testid={testId}
                    className={cn(
                      'flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 rounded border px-2.5 py-2 text-xs min-w-0',
                      statusClass,
                    )}
                  >
                    <span className="font-medium shrink-0">
                      {t(
                        `recipientModes.${recipient.recipientRole === 'contact' ? 'all_contacts' : recipient.recipientRole}`,
                      )}
                    </span>
                    <span className="break-words min-w-0">{statusText}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* EN / DE Email Preview Tabs & Sandboxed Iframe */}
        {localized && (
          <div className="space-y-3 min-w-0">
            <div
              role="tablist"
              aria-label={t('dryRun.localeSwitchAria')}
              className="inline-flex rounded-md border border-border bg-background p-0.5"
            >
              <button
                type="button"
                id={`dry-run-tab-en-${String(action.index)}`}
                role="tab"
                aria-selected={previewLocale === 'en'}
                aria-controls={`dry-run-tabpanel-${String(action.index)}`}
                tabIndex={previewLocale === 'en' ? 0 : -1}
                data-testid={`dry-run-locale-en-${String(action.index)}`}
                data-locale="en"
                onClick={controller.handleLocaleClick}
                onKeyDown={controller.handleLocaleTabKeyDown}
                className={cn(
                  'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  previewLocale === 'en'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('dryRun.tabEnglish')}
              </button>
              <button
                type="button"
                id={`dry-run-tab-de-${String(action.index)}`}
                role="tab"
                aria-selected={previewLocale === 'de'}
                aria-controls={`dry-run-tabpanel-${String(action.index)}`}
                tabIndex={previewLocale === 'de' ? 0 : -1}
                data-testid={`dry-run-locale-de-${String(action.index)}`}
                data-locale="de"
                onClick={controller.handleLocaleClick}
                onKeyDown={controller.handleLocaleTabKeyDown}
                className={cn(
                  'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  previewLocale === 'de'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('dryRun.tabGerman')}
              </button>
            </div>

            <div
              id={`dry-run-tabpanel-${String(action.index)}`}
              role="tabpanel"
              aria-labelledby={`dry-run-tab-${previewLocale}-${String(action.index)}`}
              className="space-y-3 min-w-0"
            >
              <div className="rounded-md border border-border bg-background p-2.5 space-y-1 min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('dryRun.subjectLabel')}
                </span>
                <p
                  data-testid={`dry-run-email-subject-${String(action.index)}`}
                  className="text-sm font-medium text-foreground break-words"
                >
                  {localized.subject}
                </p>
              </div>

              <div className="rounded-md border border-border bg-background p-2.5 space-y-1 min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('dryRun.plainTextLabel')}
                </span>
                <pre
                  data-testid={`dry-run-email-text-${String(action.index)}`}
                  className="text-xs font-mono text-foreground whitespace-pre-wrap break-words bg-muted/30 rounded p-2.5 border border-border"
                >
                  {localized.text}
                </pre>
              </div>

              {localized.html !== undefined ? (
                <div className="rounded-md border border-border bg-background p-2.5 space-y-1.5 min-w-0">
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {t('dryRun.htmlLabel')}
                  </span>
                  <iframe
                    sandbox=""
                    srcDoc={localized.html}
                    title={t('dryRun.iframeTitle')}
                    data-testid={`dry-run-email-html-iframe-${String(action.index)}`}
                    className="w-full min-h-[220px] rounded-md border border-border bg-white"
                  />
                </div>
              ) : (
                <p
                  data-testid={`dry-run-plain-only-${String(action.index)}`}
                  className="text-xs text-muted-foreground rounded-md border border-border bg-muted/30 p-2.5"
                >
                  {t('dryRun.plainOnlyNotice')}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <DialogHeader className="pr-10 text-left min-w-0">
        <DialogTitle className="flex items-center gap-2 text-xl font-bold text-foreground">
          <FlaskConical className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <span className="break-words min-w-0">{t('dryRun.title')}</span>
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground break-words">
          {t('dryRun.description', { name: automation.name })}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 mt-2 min-w-0">
        {/* Prominent Zero-Side-Effect Notice */}
        <div
          role="note"
          data-testid="dry-run-zero-side-effect-banner"
          className="flex items-start gap-2.5 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 p-3 text-xs text-blue-950 dark:text-blue-200 min-w-0"
        >
          <ShieldCheck
            className="h-4 w-4 shrink-0 mt-0.5 text-blue-700 dark:text-blue-400"
            aria-hidden="true"
          />
          <div className="space-y-0.5 min-w-0">
            <p className="font-semibold break-words">{t('dryRun.bannerTitle')}</p>
            <p className="break-words">{t('dryRun.bannerBody')}</p>
          </div>
        </div>

        {/* Project Picker + Run Button */}
        <div className="flex flex-col sm:flex-row sm:items-end gap-2.5 rounded-md border border-border bg-muted/20 p-3 min-w-0">
          <div className="flex-1 min-w-0">
            <label
              htmlFor="dry-run-project-select"
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('dryRun.projectLabel')}
            </label>
            <select
              id="dry-run-project-select"
              data-testid="dry-run-project-select"
              value={selectedProjectId}
              onChange={controller.handleProjectChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            >
              <option value="">{t('dryRun.syntheticProjectOption')}</option>
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.title} — {proj.clientDisplayName}
                </option>
              ))}
            </select>
          </div>

          <Button
            type="button"
            data-testid="dry-run-run-btn"
            onClick={controller.handleRunClick}
            disabled={isLoading}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground gap-1.5 shrink-0"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{t('dryRun.runningButton')}</span>
              </>
            ) : (
              <>
                <FlaskConical className="h-4 w-4" aria-hidden="true" />
                <span>{t('dryRun.runButton')}</span>
              </>
            )}
          </Button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            data-testid="dry-run-error-banner"
            className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Simulation Diagnostics */}
        {result && (
          <div className="space-y-4 min-w-0" data-testid="dry-run-results">
            {/* Outcome & Loop Guard Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
              <div className="rounded-md border border-border bg-card p-3 space-y-1.5 min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('dryRun.outcomeLabel')}
                </span>
                <div className="flex items-center gap-2">
                  {result.wouldExecute ? (
                    <span
                      data-testid="dry-run-outcome-badge"
                      className="inline-flex items-center gap-1.5 rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-300"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('dryRun.wouldExecute')}</span>
                    </span>
                  ) : (
                    <span
                      data-testid="dry-run-outcome-badge"
                      className="inline-flex items-center gap-1.5 rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-900 dark:text-amber-300"
                    >
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('dryRun.wouldSkip')}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-md border border-border bg-card p-3 space-y-1.5 min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('dryRun.loopGuardLabel')}
                </span>
                <p
                  data-testid="dry-run-loop-guard-status"
                  className={cn(
                    'text-xs font-medium break-words',
                    result.cycleDetected || result.loopGuardBlocked
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-emerald-800 dark:text-emerald-300',
                  )}
                >
                  {result.cycleDetected || result.loopGuardBlocked
                    ? t('dryRun.loopGuardBlocked')
                    : t('dryRun.loopGuardClear')}
                </p>
              </div>
            </div>

            {/* Diagnostic Skip Notices */}
            {result.skipReasons.length > 0 && (
              <div
                data-testid="dry-run-skip-reasons"
                className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1.5 min-w-0"
              >
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {t('dryRun.skipReasonsLabel')}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {result.skipReasons.map((reason) => (
                    <span
                      key={reason}
                      className="inline-flex items-center rounded border border-amber-400/40 bg-background/80 px-2 py-0.5 text-xs font-medium text-amber-900 dark:text-amber-200"
                    >
                      {formatSkipOrSuppressionReason(reason, t)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Schedule & Timezone */}
            <div className="rounded-md border border-border bg-card p-3 space-y-2 min-w-0">
              <div className="flex items-center gap-1.5">
                <CalendarClock className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('dryRun.scheduleSectionTitle')}
                </span>
              </div>
              {result.scheduledForLocal && result.scheduledForUtc ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs min-w-0">
                  <div className="rounded border border-border bg-muted/20 p-2 min-w-0">
                    <span className="block text-muted-foreground">
                      {t('dryRun.scheduledForLocalLabel')}
                    </span>
                    <span
                      data-testid="dry-run-scheduled-local"
                      className="font-mono font-medium text-foreground break-words"
                    >
                      {result.scheduledForLocal}
                    </span>
                  </div>
                  <div className="rounded border border-border bg-muted/20 p-2 min-w-0">
                    <span className="block text-muted-foreground">
                      {t('dryRun.scheduledForUtcLabel')}
                    </span>
                    <span
                      data-testid="dry-run-scheduled-utc"
                      className="font-mono font-medium text-foreground break-words"
                    >
                      {result.scheduledForUtc}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t('dryRun.eventTriggerScheduleNotice')}
                </p>
              )}
            </div>

            {/* Unmapped Tokens Warning */}
            {result.unmappedTokens.length > 0 && (
              <div
                role="status"
                data-testid="dry-run-unmapped-tokens"
                className="flex items-start gap-2 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="break-words">
                  {t('dryRun.unmappedTokensWarning', {
                    tokens: result.unmappedTokens.map((tok) => `{{${tok}}}`).join(', '),
                  })}
                </span>
              </div>
            )}

            {/* Actions Preview */}
            <div className="space-y-3 min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                {t('dryRun.actionsSectionTitle', { count: result.actionsPreview.length })}
              </h3>

              {result.actionsPreview.map((action) => {
                if (action.type === 'send_email') {
                  return renderEmailActionPreview(action);
                }
                if (action.type === 'create_task') {
                  return (
                    <div
                      key={`dry-run-action-${String(action.index)}`}
                      data-testid={`dry-run-action-${String(action.index)}`}
                      className="rounded-lg border border-border bg-card p-3 space-y-1 text-xs min-w-0"
                    >
                      <p className="font-semibold text-foreground">
                        {t('dryRun.actionTaskHeading', { index: action.index + 1 })}: {action.title}
                      </p>
                      <p className="text-muted-foreground">
                        {action.computedDueDateUtc
                          ? t('dryRun.taskDueDateLabel', { date: action.computedDueDateUtc })
                          : t('dryRun.taskNoDueDate')}
                      </p>
                    </div>
                  );
                }
                return (
                  <div
                    key={`dry-run-action-${String(action.index)}`}
                    data-testid={`dry-run-action-${String(action.index)}`}
                    className="rounded-lg border border-border bg-card p-3 space-y-1 text-xs min-w-0"
                  >
                    <p className="font-semibold text-foreground">
                      {t('dryRun.actionMoveStageHeading', { index: action.index + 1 })}
                    </p>
                    <p className="text-muted-foreground">
                      {t('dryRun.moveStageTargetLabel', {
                        stage: action.targetStageName ?? action.targetStageId,
                      })}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <DialogFooter className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:space-x-0 items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4 min-w-0">
        <Button
          type="button"
          variant="outline"
          data-testid="close-dry-run-modal-btn"
          onClick={onClose}
          className="w-full sm:w-auto min-h-[40px]"
        >
          {t('dryRun.closeButton')}
        </Button>
      </DialogFooter>
    </>
  );
}

export function AutomationDryRunModal({
  automation,
  isOpen,
  triggerTestId,
  projects,
  initialPreviewLocale = 'en',
  initialProjectId = '',
  initialResult = null,
  initialError = null,
  onClose,
  simulateAction = simulateAutomationRuleAction,
}: AutomationDryRunModalProps) {
  const t = useTranslations('automations');
  const dialogHandlers = createAutomationDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen && Boolean(automation)} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="automation-dry-run-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-2xl min-w-0 max-h-[92vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && automation && (
          <DryRunModalBody
            key={`${automation.id}-${initialPreviewLocale}-${initialProjectId}`}
            automation={automation}
            projects={projects}
            initialPreviewLocale={initialPreviewLocale}
            initialProjectId={initialProjectId}
            initialResult={initialResult}
            initialError={initialError}
            onClose={onClose}
            simulateAction={simulateAction}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
