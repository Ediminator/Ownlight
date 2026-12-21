'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Ban,
  Bell,
  Calendar,
  CalendarPlus,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Paperclip,
  Plus,
  RotateCcw,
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
import { cn } from '@/lib/utils';
import type { Shoot } from '@/server/db/schema/projects';
import type { ProjectDetailQuestionnaire } from '@/server/projects/service';
import {
  formatQuestionnaireDate,
  formatQuestionnaireDateTime,
  getEffectiveQuestionnaireStatus,
  getQuestionnaireActionVisibility,
  getQuestionnaireStatusBadgeClasses,
  useQuestionnairesSectionController,
  type QuestionnairesSectionController,
  type TimelineSyncedPayload,
} from './project-detail-questionnaires-helpers';
import { SyncTimelineModal } from './sync-timeline-modal';

export interface QuestionnairesSectionProps {
  projectId: string;
  initialQuestionnaires: ProjectDetailQuestionnaire[];
  shoots: Shoot[];
  locale: string;
  studioTimezone?: string;
  onTimelineSynced?: (payload: TimelineSyncedPayload) => void;
  controllerOverride?: QuestionnairesSectionController;
}

export function QuestionnairesSection({
  projectId,
  initialQuestionnaires,
  shoots,
  locale,
  studioTimezone = 'Europe/Berlin',
  onTimelineSynced,
  controllerOverride,
}: QuestionnairesSectionProps) {
  const t = useTranslations('projects.detail.questionnaires');

  const defaultController = useQuestionnairesSectionController({
    initialQuestionnaires,
    messages: {
      copyError: t('actions.copyError'),
      linkCopiedSuccess: t('actions.linkCopiedSuccess'),
      reminderSent: t('actions.reminderSent'),
      reminderRateLimited: t('actions.reminderRateLimited'),
      reminderError: t('actions.reminderError'),
      revokeSuccess: t('actions.revokeSuccess'),
      revokeError: t('actions.revokeError'),
      reopenSuccess: t('actions.reopenSuccess'),
      reopenError: t('actions.reopenError'),
    },
    onTimelineSynced,
  });

  const controller = controllerOverride ?? defaultController;

  const {
    questionnaires,
    copiedId,
    busyReminderId,
    busyReopenId,
    revokingQuestionnaire,
    isRevoking,
    revokeError,
    syncingQuestionnaire,
    actionSuccess,
    actionError,
    syncTriggerRef,
    viewController,
    handleCloseRevoke,
    handleRevokeOpenChange,
    handleRevokeCloseAutoFocus,
    handleConfirmRevokeClick,
    handleCloseSync,
    handleTimelineSynced,
  } = controller;

  return (
    <section
      data-testid="project-questionnaires-section"
      aria-labelledby="questionnaires-section-heading"
      className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-6 max-w-full min-w-0"
    >
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <ClipboardList className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="questionnaires-section-heading"
              className="text-lg font-bold tracking-tight text-foreground sm:text-xl [overflow-wrap:anywhere]"
            >
              {t('title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('description')}
          </p>
        </div>

        <Link
          href={`/${locale}/projects/${projectId}/questionnaires/new`}
          data-testid="new-questionnaire-btn"
          className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[36px] shrink-0 w-full sm:w-auto whitespace-normal text-center"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('newQuestionnaire')}</span>
        </Link>
      </div>

      {/* Inline Feedback Status / Alert */}
      {actionSuccess && (
        <div
          role="status"
          data-testid="questionnaire-action-success"
          className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{actionSuccess}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="questionnaire-action-error"
          className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{actionError}</span>
        </div>
      )}

      {/* List or Empty State */}
      {questionnaires.length === 0 ? (
        <div
          data-testid="questionnaires-empty-state"
          className="rounded-lg border border-dashed border-border p-8 text-center space-y-3"
        >
          <div className="flex h-12 w-12 mx-auto items-center justify-center rounded-full bg-muted/60 text-muted-foreground">
            <ClipboardList className="h-6 w-6" aria-hidden="true" />
          </div>
          <p className="text-sm text-muted-foreground max-w-sm mx-auto">{t('empty')}</p>
          <Link
            href={`/${locale}/projects/${projectId}/questionnaires/new`}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline min-h-[44px] sm:min-h-[32px]"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('newQuestionnaire')}</span>
          </Link>
        </div>
      ) : (
        <div data-testid="questionnaires-list" className="space-y-3 min-w-0">
          {questionnaires.map((q) => {
            const effectiveStatus = getEffectiveQuestionnaireStatus(q);
            const badgeClasses = getQuestionnaireStatusBadgeClasses(effectiveStatus);
            const visibility = getQuestionnaireActionVisibility(q);
            const isCopied = copiedId === q.id;
            const isReminding = busyReminderId === q.id;
            const isReopening = busyReopenId === q.id;
            const localeKey = q.locale === 'de' ? 'de' : 'en';

            return (
              <div
                key={q.id}
                data-testid={`questionnaire-item-${q.id}`}
                className="rounded-lg border border-border bg-background p-4 sm:p-5 transition-colors hover:border-border/80 space-y-4 min-w-0 max-w-full"
              >
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-testid={`questionnaire-status-badge-${q.id}`}
                      className={cn(
                        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold border',
                        badgeClasses,
                      )}
                    >
                      {t(`statuses.${effectiveStatus}`)}
                    </span>

                    <span
                      data-testid={`questionnaire-locale-${q.id}`}
                      className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                    >
                      {t(`locales.${localeKey}`)}
                    </span>

                    <span
                      data-testid={`questionnaire-file-count-${q.id}`}
                      className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                    >
                      <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t('fileCount', { count: q.fileCount })}</span>
                    </span>

                    {visibility.isLinkRevoked && (
                      <span
                        data-testid={`questionnaire-link-revoked-badge-${q.id}`}
                        className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-red-700 dark:text-red-300 border border-destructive/20"
                      >
                        <Ban className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{t('actions.linkRevoked')}</span>
                      </span>
                    )}
                  </div>

                  <h3
                    data-testid={`questionnaire-title-${q.id}`}
                    className="text-base font-semibold text-foreground [overflow-wrap:anywhere] min-w-0"
                  >
                    {q.title}
                  </h3>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span
                      data-testid={`questionnaire-sent-or-created-${q.id}`}
                      className="inline-flex items-center gap-1"
                    >
                      <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {q.sentAt
                          ? t('sentOn', {
                              date: formatQuestionnaireDateTime(q.sentAt, locale, studioTimezone),
                            })
                          : t('createdAt', {
                              date: formatQuestionnaireDate(q.createdAt, locale),
                            })}
                      </span>
                    </span>

                    {q.dueAt && (
                      <span data-testid={`questionnaire-due-at-${q.id}`}>
                        {t('dueOn', { date: formatQuestionnaireDate(q.dueAt, locale) })}
                      </span>
                    )}

                    {q.validUntil && (
                      <span data-testid={`questionnaire-valid-until-${q.id}`}>
                        {t('validUntil', { date: formatQuestionnaireDate(q.validUntil, locale) })}
                      </span>
                    )}

                    {q.submittedAt && (
                      <span data-testid={`questionnaire-submitted-at-${q.id}`}>
                        {t('submittedOn', {
                          date: formatQuestionnaireDateTime(q.submittedAt, locale, studioTimezone),
                        })}
                      </span>
                    )}

                    {q.reopenedAt && (
                      <span data-testid={`questionnaire-reopened-at-${q.id}`}>
                        {t('reopenedOn', {
                          date: formatQuestionnaireDateTime(q.reopenedAt, locale, studioTimezone),
                        })}
                      </span>
                    )}

                    {q.timelineSyncedAt && (
                      <span data-testid={`questionnaire-synced-at-${q.id}`}>
                        {t('timelineSyncedOn', {
                          date: formatQuestionnaireDateTime(
                            q.timelineSyncedAt,
                            locale,
                            studioTimezone,
                          ),
                        })}
                      </span>
                    )}
                  </div>
                </div>

                {/* Quick Actions Footer */}
                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/60 min-w-0">
                  <Link
                    href={`/${locale}/projects/${projectId}/questionnaires/${q.id}`}
                    data-testid={`questionnaire-view-edit-link-${q.id}`}
                    className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full whitespace-normal text-center"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('actions.viewEdit')}</span>
                  </Link>

                  {visibility.canCopyLink && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`questionnaire-copy-link-btn-${q.id}`}
                      onClick={viewController.handleCopyClick(q)}
                      className="min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full text-xs gap-1.5 whitespace-normal"
                    >
                      {isCopied ? (
                        <>
                          <Check
                            className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                          <span
                            data-testid="questionnaire-link-copied-feedback"
                            className="text-emerald-700 dark:text-emerald-400 font-semibold"
                          >
                            {t('actions.linkCopied')}
                          </span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('actions.copyLink')}</span>
                        </>
                      )}
                    </Button>
                  )}

                  {visibility.canRemind && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`questionnaire-send-reminder-btn-${q.id}`}
                      disabled={isReminding}
                      onClick={viewController.handleRemindClick(q)}
                      className="min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full text-xs gap-1.5 whitespace-normal"
                    >
                      {isReminding ? (
                        <>
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                          <span>{t('actions.sendingReminder')}</span>
                        </>
                      ) : (
                        <>
                          <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('actions.sendReminder')}</span>
                        </>
                      )}
                    </Button>
                  )}

                  {visibility.canRevoke && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`questionnaire-revoke-link-btn-${q.id}`}
                      onClick={viewController.handleRevokeClick(q)}
                      className="min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full text-xs gap-1.5 text-red-700 dark:text-red-300 hover:bg-red-500/10 whitespace-normal"
                    >
                      <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.revokeLink')}</span>
                    </Button>
                  )}

                  {visibility.canReopen && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`questionnaire-reopen-btn-${q.id}`}
                      disabled={isReopening}
                      onClick={viewController.handleReopenClick(q)}
                      className="min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full text-xs gap-1.5 whitespace-normal"
                    >
                      {isReopening ? (
                        <>
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                          <span>{t('actions.reopening')}</span>
                        </>
                      ) : (
                        <>
                          <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('actions.reopen')}</span>
                        </>
                      )}
                    </Button>
                  )}

                  {visibility.canExport && (
                    <>
                      <a
                        href={`/api/questionnaires/${q.id}/export?format=pdf`}
                        download
                        data-testid={`questionnaire-export-pdf-${q.id}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full whitespace-normal"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('actions.exportPdf')}</span>
                      </a>
                      <a
                        href={`/api/questionnaires/${q.id}/export?format=md`}
                        download
                        data-testid={`questionnaire-export-md-${q.id}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full whitespace-normal"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('actions.exportMd')}</span>
                      </a>
                      <a
                        href={`/api/questionnaires/${q.id}/export?format=json`}
                        download
                        data-testid={`questionnaire-export-json-${q.id}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full whitespace-normal"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('actions.exportJson')}</span>
                      </a>
                    </>
                  )}

                  {visibility.canSyncTimeline && (
                    <Button
                      type="button"
                      size="sm"
                      data-testid={`questionnaire-sync-timeline-btn-${q.id}`}
                      onClick={viewController.handleOpenSyncClick(q)}
                      className="min-h-[44px] sm:min-h-[34px] min-w-[24px] max-w-full text-xs gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 whitespace-normal"
                    >
                      <CalendarPlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.syncTimeline')}</span>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Revoke Link Confirmation Dialog (WCAG 2.4.3 focus restored to trigger) */}
      <Dialog open={Boolean(revokingQuestionnaire)} onOpenChange={handleRevokeOpenChange}>
        <DialogContent
          data-testid="revoke-questionnaire-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          onCloseAutoFocus={handleRevokeCloseAutoFocus}
          className="flex flex-col w-[calc(100vw-1rem)] sm:w-full sm:max-w-md max-h-[90vh] overflow-hidden"
        >
          <DialogHeader className="shrink-0 space-y-2 pr-8 text-left">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </div>
              <DialogTitle className="text-lg font-bold text-foreground [overflow-wrap:anywhere]">
                {t('revokeDialog.title')}
              </DialogTitle>
            </div>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1">
            <DialogDescription className="text-sm text-muted-foreground leading-relaxed [overflow-wrap:anywhere]">
              {t('revokeDialog.description', {
                title: revokingQuestionnaire?.title ?? '',
              })}
            </DialogDescription>

            {revokeError && (
              <div
                role="alert"
                data-testid="revoke-questionnaire-dialog-error"
                className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-red-700 dark:text-red-300 font-medium"
              >
                {revokeError}
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              data-testid="revoke-questionnaire-cancel-btn"
              onClick={handleCloseRevoke}
              disabled={isRevoking}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
            >
              {t('revokeDialog.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="revoke-questionnaire-confirm-btn"
              onClick={handleConfirmRevokeClick}
              disabled={isRevoking}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
            >
              {isRevoking ? (
                <>
                  <Loader2
                    className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{t('revokeDialog.revoking')}</span>
                </>
              ) : (
                <span>{t('revokeDialog.confirm')}</span>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Preview-and-Apply Shoot Timeline Sync Modal */}
      <SyncTimelineModal
        questionnaire={syncingQuestionnaire}
        shoots={shoots}
        locale={locale}
        isOpen={Boolean(syncingQuestionnaire)}
        triggerRef={syncTriggerRef}
        onClose={handleCloseSync}
        onTimelineSynced={handleTimelineSynced}
      />
    </section>
  );
}
