'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import {
  AlertTriangle,
  Archive,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  Lock,
  Paperclip,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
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
  archiveQuestionnaireAction,
  getQuestionnaireShareLinkAction,
  reopenQuestionnaireAction,
  revokeQuestionnaireTokenAction,
  sendQuestionnaireReminderAction,
} from '@/server/questionnaires/actions';
import { QuestionnaireComposer } from './questionnaire-composer';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import type {
  QuestionnaireComposerClient,
  QuestionnaireComposerProject,
} from './questionnaire-composer-helpers';
import {
  createQuestionnaireViewerController,
  formatViewerDateOnly,
  formatViewerDateTime,
  getQuestionnaireStatusBadgeClass,
  getViewerActionVisibility,
  projectQuestionnaireAnswers,
  resolveViewerAnswers,
  type ProjectedAnswerItem,
  type QuestionnaireFileSummary,
  type QuestionnaireOwnerView,
  type QuestionnaireResponseSummary,
  type ViewerBusyAction,
  type ViewerClientInfo,
  type ViewerProjectInfo,
} from './questionnaire-viewer-helpers';

export interface QuestionnaireResponseViewerProps {
  questionnaire: QuestionnaireOwnerView;
  response: QuestionnaireResponseSummary | null;
  files: QuestionnaireFileSummary[];
  project: ViewerProjectInfo;
  client: ViewerClientInfo;
  studioTimezone: string;
  locale: string;
}

function renderProjectedAnswerValue(item: ProjectedAnswerItem, t: (key: string) => string) {
  if (item.type === 'repeatable_group') {
    if (item.tableRows.length === 0) {
      return <p className="text-xs italic text-muted-foreground">{t('answers.noRowsRecorded')}</p>;
    }
    return (
      <div className="overflow-x-auto rounded-md border border-border">
        <table
          data-testid={`repeatable-table-${item.id}`}
          className="w-full text-left border-collapse text-xs"
        >
          <thead className="bg-muted/50 text-foreground">
            <tr>
              {item.tableColumns.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  className="px-2.5 py-2 sm:px-3 font-semibold border-b border-border break-words"
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border bg-background">
            {item.tableRows.map((row, rIdx) => (
              <tr key={`${item.id}-row-${String(rIdx)}`}>
                {row.map((cell, cIdx) => (
                  <td
                    key={`${item.id}-cell-${String(rIdx)}-${String(cIdx)}`}
                    className="px-2.5 py-2 sm:px-3 text-foreground align-top whitespace-pre-wrap break-words"
                  >
                    {cell || '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (item.type === 'file_upload') {
    if (item.files.length === 0) {
      return <p className="text-xs italic text-muted-foreground">{t('answers.noFilesUploaded')}</p>;
    }
    return (
      <ul className="space-y-2" data-testid={`uploaded-files-${item.id}`}>
        {item.files.map((file) => (
          <li
            key={file.id}
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Paperclip
                className="h-3.5 w-3.5 text-muted-foreground shrink-0"
                aria-hidden="true"
              />
              <span className="font-medium text-foreground truncate">{file.originalFilename}</span>
              <span className="text-muted-foreground shrink-0">({file.formattedSize})</span>
              {file.exifStripped && (
                <span className="inline-flex items-center rounded bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                  {t('answers.exifStrippedBadge')}
                </span>
              )}
            </div>
            <a
              href={file.downloadUrl}
              download={file.originalFilename}
              data-testid={`download-file-${file.id}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 font-medium text-foreground hover:bg-accent min-h-[32px] w-full sm:w-auto shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('answers.downloadFile')}</span>
            </a>
          </li>
        ))}
      </ul>
    );
  }

  if (item.type === 'multi_choice') {
    if (item.choiceLabels.length === 0) {
      return <p className="text-xs italic text-muted-foreground">{t('answers.notAnswered')}</p>;
    }
    return (
      <div className="flex flex-wrap gap-1.5">
        {item.choiceLabels.map((lbl, idx) => (
          <span
            key={`${item.id}-choice-${String(idx)}`}
            className="inline-flex items-center rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
          >
            {lbl}
          </span>
        ))}
      </div>
    );
  }

  if (!item.displayValue) {
    return <p className="text-xs italic text-muted-foreground">{t('answers.notAnswered')}</p>;
  }

  return (
    <p className="text-sm text-foreground whitespace-pre-wrap break-words">{item.displayValue}</p>
  );
}

export function QuestionnaireResponseViewer({
  questionnaire: initialQuestionnaire,
  response,
  files,
  project,
  client,
  studioTimezone,
  locale,
}: QuestionnaireResponseViewerProps) {
  const t = useTranslations('questionnaires.viewer');
  const router = useRouter();
  const displayLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  const [questionnaire, setQuestionnaire] =
    React.useState<QuestionnaireOwnerView>(initialQuestionnaire);
  const [shareUrl, setShareUrl] = React.useState<string | null>(null);
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = React.useState<string | null>(null);
  const [busyAction, setBusyAction] = React.useState<ViewerBusyAction>(null);
  const [reopenDialogOpen, setReopenDialogOpen] = React.useState(false);
  const [revokeDialogOpen, setRevokeDialogOpen] = React.useState(false);
  const [archiveDialogOpen, setArchiveDialogOpen] = React.useState(false);

  const controller = createQuestionnaireViewerController({
    questionnaire,
    setQuestionnaire,
    setShareUrl,
    setCopiedLink,
    setActionError,
    setActionSuccess,
    setBusyAction,
    setReopenDialogOpen,
    setRevokeDialogOpen,
    setArchiveDialogOpen,
    copyShareLinkAction: getQuestionnaireShareLinkAction,
    sendReminderAction: sendQuestionnaireReminderAction,
    revokeTokenAction: revokeQuestionnaireTokenAction,
    reopenAction: reopenQuestionnaireAction,
    archiveAction: archiveQuestionnaireAction,
    router,
    t,
  });

  const visibility = getViewerActionVisibility(questionnaire);
  const resolvedAnswers = resolveViewerAnswers(questionnaire.status, response);
  const sections = React.useMemo(
    () =>
      projectQuestionnaireAnswers(
        questionnaire.schemaSnapshot,
        resolvedAnswers.answers,
        files,
        questionnaire.id,
        displayLocale,
      ),
    [questionnaire.schemaSnapshot, resolvedAnswers.answers, files, questionnaire.id, displayLocale],
  );

  const sentAtText = formatViewerDateTime(questionnaire.sentAt, displayLocale, studioTimezone);
  const draftSavedText = formatViewerDateTime(
    response?.draftSavedAt,
    displayLocale,
    studioTimezone,
  );
  const submittedAtText = formatViewerDateTime(
    questionnaire.submittedAt,
    displayLocale,
    studioTimezone,
  );
  const reopenedAtText = formatViewerDateTime(
    questionnaire.reopenedAt,
    displayLocale,
    studioTimezone,
  );
  const timelineSyncedText = formatViewerDateTime(
    questionnaire.timelineSyncedAt,
    displayLocale,
    studioTimezone,
  );
  const dueAtText = formatViewerDateOnly(questionnaire.dueAt, displayLocale);
  const validUntilText = formatViewerDateOnly(questionnaire.validUntil, displayLocale);

  return (
    <div
      data-testid="questionnaire-response-viewer"
      className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6"
    >
      {/* Breadcrumb */}
      <nav
        aria-label={t('breadcrumbLabel')}
        className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      >
        <Link
          href="/projects"
          className="inline-flex items-center min-h-[24px] hover:text-foreground underline-offset-4 hover:underline"
        >
          {t('projectsLabel')}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <Link
          href={`/projects/${project.id}`}
          className="inline-flex items-center min-h-[24px] hover:text-foreground underline-offset-4 hover:underline truncate max-w-[200px]"
        >
          {project.title}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="font-medium text-foreground truncate">{questionnaire.title}</span>
      </nav>

      {/* Header */}
      <header className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <FileText className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
              <h1 className="text-xl font-bold tracking-tight text-foreground break-words">
                {questionnaire.title}
              </h1>
              <span
                data-testid="viewer-status-badge"
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${getQuestionnaireStatusBadgeClass(questionnaire.status)}`}
              >
                {t(`status.${questionnaire.status}`)}
              </span>
              <span
                data-testid="schema-locked-badge"
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>{t('schemaLockedBadge')}</span>
              </span>
            </div>
            {questionnaire.description && (
              <p className="text-sm text-muted-foreground">{questionnaire.description}</p>
            )}
          </div>

          <div className="text-xs text-muted-foreground shrink-0 space-y-0.5">
            <p className="font-semibold text-foreground">{client.displayName}</p>
            {client.email && <p>{client.email}</p>}
            <p className="uppercase">
              {t('clientLocaleLabel')}: {questionnaire.locale}
            </p>
          </div>
        </div>

        {/* Timestamps Grid */}
        <dl
          data-testid="viewer-timestamps-grid"
          className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-border text-xs"
        >
          <div>
            <dt className="text-muted-foreground">{t('timestamps.sentAt')}</dt>
            <dd className="font-medium text-foreground">{sentAtText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.draftSavedAt')}</dt>
            <dd className="font-medium text-foreground">{draftSavedText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.submittedAt')}</dt>
            <dd className="font-medium text-foreground">{submittedAtText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.reopenedAt')}</dt>
            <dd className="font-medium text-foreground">{reopenedAtText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.dueAt')}</dt>
            <dd className="font-medium text-foreground">{dueAtText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.validUntil')}</dt>
            <dd className="font-medium text-foreground">{validUntilText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.timelineSyncedAt')}</dt>
            <dd className="font-medium text-foreground">{timelineSyncedText ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('timestamps.reminderCount')}</dt>
            <dd className="font-medium text-foreground" data-testid="viewer-reminder-count">
              {questionnaire.reminderCount}
            </dd>
          </div>
        </dl>
      </header>

      {/* GDPR Art. 15(4) Third-Party Redaction Notice */}
      <aside
        role="note"
        data-testid="art15-redaction-notice"
        className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-3"
      >
        <ShieldAlert
          className="h-5 w-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <div className="space-y-1">
          <p className="font-semibold text-sm">{t('art15Notice.title')}</p>
          <p className="leading-relaxed">{t('art15Notice.body')}</p>
        </div>
      </aside>

      {/* Action Controls & Export Bar */}
      <section
        aria-labelledby="viewer-actions-heading"
        className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-3"
      >
        <h2 id="viewer-actions-heading" className="text-sm font-semibold text-foreground">
          {t('actions.heading')}
        </h2>

        {actionSuccess && (
          <div
            role="status"
            data-testid="viewer-action-success"
            className="rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            data-testid="viewer-action-error"
            className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
          {visibility.canCopyLink && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="copy-share-link-btn"
              disabled={busyAction !== null}
              onClick={controller.handleCopyLink}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[36px]"
            >
              {copiedLink ? (
                <Check
                  className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{copiedLink ? t('actions.linkCopied') : t('actions.copyLink')}</span>
            </Button>
          )}

          {visibility.canSendReminder && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="send-reminder-btn"
              disabled={busyAction !== null || !visibility.reminderCooldown.allowed}
              onClick={controller.handleSendReminder}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[36px]"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              <span>{t('actions.sendReminder')}</span>
            </Button>
          )}

          {visibility.canReopen && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="reopen-questionnaire-btn"
              disabled={busyAction !== null}
              onClick={controller.handleOpenReopenDialog}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[36px]"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>{t('actions.reopen')}</span>
            </Button>
          )}

          {visibility.canRevokeLink && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="revoke-link-btn"
              disabled={busyAction !== null}
              onClick={controller.handleOpenRevokeDialog}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[36px] text-red-700 dark:text-red-300 border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30"
            >
              <Unlink className="h-4 w-4" aria-hidden="true" />
              <span>{t('actions.revokeLink')}</span>
            </Button>
          )}

          {visibility.canArchive && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="archive-questionnaire-btn"
              disabled={busyAction !== null}
              onClick={controller.handleOpenArchiveDialog}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[36px]"
            >
              <Archive className="h-4 w-4" aria-hidden="true" />
              <span>{t('actions.archive')}</span>
            </Button>
          )}

          {/* Shoot-Day Exports */}
          {visibility.canExport && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:ml-auto">
              <a
                href={`/api/questionnaires/${questionnaire.id}/export?format=pdf`}
                download
                data-testid="export-pdf-link"
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent min-h-[36px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('actions.exportPdf')}</span>
              </a>
              <a
                href={`/api/questionnaires/${questionnaire.id}/export?format=md`}
                download
                data-testid="export-md-link"
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent min-h-[36px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('actions.exportMd')}</span>
              </a>
              <a
                href={`/api/questionnaires/${questionnaire.id}/export?format=json`}
                download
                data-testid="export-json-link"
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent min-h-[36px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('actions.exportJson')}</span>
              </a>
            </div>
          )}
        </div>

        {visibility.canSendReminder && !visibility.reminderCooldown.allowed && (
          <p
            data-testid="reminder-cooldown-notice"
            className="text-xs text-muted-foreground flex items-center gap-1.5"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t('actions.reminderCooldownNotice', {
                hours: visibility.reminderCooldown.remainingHours,
              })}
            </span>
          </p>
        )}

        {shareUrl && (
          <div className="rounded-md border border-border bg-muted/30 p-3 space-y-1">
            <label
              htmlFor="viewer-share-url-input"
              className="block text-xs font-medium text-foreground"
            >
              {t('actions.activeShareLinkLabel')}
            </label>
            <input
              id="viewer-share-url-input"
              data-testid="viewer-share-url-input"
              type="text"
              readOnly
              value={shareUrl}
              className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs font-mono text-foreground min-h-[34px]"
            />
          </div>
        )}
      </section>

      {/* Studio Internal Notes (if present) */}
      {questionnaire.internalNotes && (
        <section
          aria-labelledby="viewer-internal-notes-heading"
          data-testid="viewer-internal-notes"
          className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="viewer-internal-notes-heading"
              className="text-sm font-semibold text-foreground"
            >
              {t('internalNotesHeading')}
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-200">
              <Lock className="h-3 w-3" aria-hidden="true" />
              <span>{t('studioOnlyBadge')}</span>
            </span>
          </div>
          <p className="text-xs text-muted-foreground whitespace-pre-wrap">
            {questionnaire.internalNotes}
          </p>
        </section>
      )}

      {/* Draft vs Submitted State Indicator */}
      {questionnaire.status === 'in_progress' && resolvedAnswers.hasPreviousSubmission && (
        <div
          role="status"
          data-testid="reopened-draft-banner"
          className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-4 py-3 text-xs text-blue-900 dark:text-blue-200 flex items-center gap-2"
        >
          <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('answers.reopenedDraftNotice')}</span>
        </div>
      )}

      {questionnaire.status === 'completed' && (
        <div
          role="status"
          data-testid="submitted-snapshot-banner"
          className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('answers.submittedSnapshotNotice')}</span>
        </div>
      )}

      {/* Structured Answers */}
      <div className="space-y-4">
        {sections.map((section) => (
          <section
            key={section.id}
            aria-labelledby={`viewer-section-${section.id}`}
            className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4"
          >
            {section.title && (
              <div className="border-b border-border pb-3 space-y-1">
                <h2
                  id={`viewer-section-${section.id}`}
                  className="text-base font-semibold text-foreground"
                >
                  {section.title}
                </h2>
                {section.description && (
                  <p className="text-xs text-muted-foreground">{section.description}</p>
                )}
              </div>
            )}

            <div className="space-y-4">
              {section.items.map((item) => (
                <div
                  key={item.id}
                  data-testid={`answer-item-${item.id}`}
                  className="space-y-1.5 pb-3 last:pb-0 border-b last:border-b-0 border-border/60"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {item.label}
                    </h3>
                  </div>
                  {renderProjectedAnswerValue(item, t)}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* Reopen Confirmation Dialog */}
      <Dialog open={reopenDialogOpen} onOpenChange={controller.handleReopenOpenChange}>
        <DialogContent
          data-testid="reopen-confirm-dialog"
          closeAriaLabel={t('closeModalAriaLabel')}
          onCloseAutoFocus={controller.handleReopenCloseAutoFocus}
          className="w-[calc(100vw-1rem)] sm:w-full sm:max-w-md"
        >
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="text-base font-semibold text-foreground">
              {t('dialogs.reopenTitle')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {t('dialogs.reopenDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-3 flex-col-reverse sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-reopen-btn"
              onClick={controller.handleCloseReopenDialog}
              disabled={busyAction === 'reopen'}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('dialogs.cancelButton')}
            </Button>
            <Button
              type="button"
              data-testid="confirm-reopen-btn"
              onClick={controller.handleConfirmReopen}
              disabled={busyAction === 'reopen'}
              className="w-full sm:w-auto bg-primary text-primary-foreground hover:bg-primary/90 min-h-[38px]"
            >
              {t('dialogs.reopenConfirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke Link Confirmation Dialog */}
      <Dialog open={revokeDialogOpen} onOpenChange={controller.handleRevokeOpenChange}>
        <DialogContent
          data-testid="revoke-confirm-dialog"
          closeAriaLabel={t('closeModalAriaLabel')}
          onCloseAutoFocus={controller.handleRevokeCloseAutoFocus}
          className="w-[calc(100vw-1rem)] sm:w-full sm:max-w-md"
        >
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="text-base font-semibold text-foreground">
              {t('dialogs.revokeTitle')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {t('dialogs.revokeDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-3 flex-col-reverse sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-revoke-btn"
              onClick={controller.handleCloseRevokeDialog}
              disabled={busyAction === 'revoke'}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('dialogs.cancelButton')}
            </Button>
            <Button
              type="button"
              data-testid="confirm-revoke-btn"
              onClick={controller.handleConfirmRevoke}
              disabled={busyAction === 'revoke'}
              className="w-full sm:w-auto bg-red-600 text-white hover:bg-red-700 min-h-[38px]"
            >
              {t('dialogs.revokeConfirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive Confirmation Dialog */}
      <Dialog open={archiveDialogOpen} onOpenChange={controller.handleArchiveOpenChange}>
        <DialogContent
          data-testid="archive-confirm-dialog"
          closeAriaLabel={t('closeModalAriaLabel')}
          onCloseAutoFocus={controller.handleArchiveCloseAutoFocus}
          className="w-[calc(100vw-1rem)] sm:w-full sm:max-w-md"
        >
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="text-base font-semibold text-foreground">
              {t('dialogs.archiveTitle')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {t('dialogs.archiveDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-3 flex-col-reverse sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-archive-btn"
              onClick={controller.handleCloseArchiveDialog}
              disabled={busyAction === 'archive'}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('dialogs.cancelButton')}
            </Button>
            <Button
              type="button"
              data-testid="confirm-archive-btn"
              onClick={controller.handleConfirmArchive}
              disabled={busyAction === 'archive'}
              className="w-full sm:w-auto bg-primary text-primary-foreground hover:bg-primary/90 min-h-[38px]"
            >
              {t('dialogs.archiveConfirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface QuestionnaireWorkspaceProps {
  questionnaire: QuestionnaireOwnerView;
  response: QuestionnaireResponseSummary | null;
  files: QuestionnaireFileSummary[];
  project: QuestionnaireComposerProject;
  client: QuestionnaireComposerClient;
  templates: QuestionnaireTemplate[];
  studioTimezone: string;
  locale: string;
}

/**
 * Coordinates the draft-to-sent transition on `/projects/[id]/questionnaires/[questionnaireId]`
 * so `SendQuestionnaireModal` stays mounted to display the copyable `/q/[token]` link even
 * when `sendQuestionnaireAction` revalidates the RSC status from `'draft'` to `'sent'`.
 */
export function QuestionnaireWorkspace({
  questionnaire,
  response,
  files,
  project,
  client,
  templates,
  studioTimezone,
  locale,
}: QuestionnaireWorkspaceProps) {
  const [holdingSendModal, setHoldingSendModal] = React.useState(false);

  if (questionnaire.status === 'draft' || holdingSendModal) {
    return (
      <QuestionnaireComposer
        project={project}
        client={client}
        templates={templates}
        initialQuestionnaire={questionnaire}
        locale={locale}
        onSendModalOpenChange={setHoldingSendModal}
      />
    );
  }

  return (
    <QuestionnaireResponseViewer
      questionnaire={questionnaire}
      response={response}
      files={files}
      project={project}
      client={client}
      studioTimezone={studioTimezone}
      locale={locale}
    />
  );
}
