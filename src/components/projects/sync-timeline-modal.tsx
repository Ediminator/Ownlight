'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Calendar, Clock, Loader2, MapPin } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { Shoot } from '@/server/db/schema/projects';
import type { ProjectDetailQuestionnaire } from '@/server/projects/service';
import type { PreviewQuestionnaireTimelineSyncResult } from '@/server/questionnaires/timeline-sync';
import {
  createSyncSuccessForwarder,
  formatPreviewTimeInShootTimezone,
  formatQuestionnaireDateTime,
  useSyncTimelineModalController,
  type SyncTimelineModalController,
  type TimelineSyncedPayload,
} from './project-detail-questionnaires-helpers';

export interface SyncTimelineModalProps {
  questionnaire: ProjectDetailQuestionnaire | null;
  shoots: Shoot[];
  locale: string;
  isOpen: boolean;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  initialPreviewOverride?: PreviewQuestionnaireTimelineSyncResult | null;
  controllerOverride?: SyncTimelineModalController;
  onClose: () => void;
  onTimelineSynced: (payload: TimelineSyncedPayload, successMessage: string) => void;
}

export function SyncTimelineModal({
  questionnaire,
  shoots,
  locale,
  isOpen,
  triggerRef,
  initialPreviewOverride = null,
  controllerOverride,
  onClose,
  onTimelineSynced,
}: SyncTimelineModalProps) {
  const t = useTranslations('projects.detail.questionnaires');
  const tSync = useTranslations('projects.detail.questionnaires.syncModal');

  const defaultController = useSyncTimelineModalController({
    questionnaire,
    shoots,
    isOpen,
    initialPreviewOverride,
    previewErrorFallback: tSync('previewError'),
    applyErrorFallback: tSync('applyError'),
    onClose,
    onSuccess: createSyncSuccessForwarder(onTimelineSynced, (count) =>
      tSync('applySuccess', { count }),
    ),
    triggerRef,
  });

  const controller = controllerOverride ?? defaultController;

  const {
    selectedShootId,
    mode,
    preview,
    isLoadingPreview,
    previewError,
    isApplying,
    applyError,
    handleClose,
    handleOpenChange,
    handleCloseAutoFocus,
    handleShootChange,
    handleModeAppend,
    handleModeReplaceAll,
    handleConfirmClick,
  } = controller;

  const activeShoot = shoots.find((s) => s.id === selectedShootId) ?? shoots[0] ?? null;
  const canApply =
    Boolean(questionnaire) &&
    shoots.length > 0 &&
    !isLoadingPreview &&
    !isApplying &&
    Boolean(preview && preview.itemsToInsert.length > 0);

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="sync-timeline-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        onCloseAutoFocus={handleCloseAutoFocus}
        className="flex flex-col w-[calc(100vw-1rem)] sm:w-full sm:max-w-2xl max-h-[90vh] overflow-hidden"
      >
        <DialogHeader className="shrink-0 space-y-1.5 pr-8 text-left">
          <DialogTitle
            data-testid="sync-timeline-modal-title"
            className="text-lg font-bold text-foreground [overflow-wrap:anywhere]"
          >
            {tSync('title')}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {tSync('description', { title: questionnaire?.title ?? '' })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1 min-w-0">
          {shoots.length === 0 ? (
            <div
              role="status"
              data-testid="sync-no-shoots-notice"
              className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-sm text-amber-950 dark:text-amber-200"
            >
              {tSync('noShoots')}
            </div>
          ) : (
            <>
              {/* Target Shoot Selector */}
              <div className="space-y-1.5 min-w-0">
                <label
                  htmlFor="sync-timeline-shoot-select"
                  className="block text-xs font-semibold text-foreground"
                >
                  {tSync('shootLabel')}
                </label>
                <select
                  id="sync-timeline-shoot-select"
                  data-testid="sync-timeline-shoot-select"
                  value={selectedShootId}
                  onChange={handleShootChange}
                  disabled={isApplying}
                  className="w-full max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[38px]"
                >
                  {shoots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {tSync('shootOption', {
                        title: s.title,
                        date: formatQuestionnaireDateTime(s.startsAt, locale, s.timezone),
                        timezone: s.timezone,
                      })}
                    </option>
                  ))}
                </select>
                {activeShoot && (
                  <p
                    data-testid="sync-timeline-shoot-timezone"
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{tSync('timezoneNotice', { timezone: activeShoot.timezone })}</span>
                  </p>
                )}
              </div>

              {/* Sync Mode Selector */}
              <fieldset className="space-y-2 min-w-0">
                <legend className="text-xs font-semibold text-foreground">
                  {tSync('modeLegend')}
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label
                    htmlFor="sync-mode-append-radio"
                    className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 items-start rounded-lg border border-border bg-background p-3 cursor-pointer hover:border-primary/60 min-w-0 min-h-[44px]"
                  >
                    <input
                      id="sync-mode-append-radio"
                      type="radio"
                      name="timeline-sync-mode"
                      value="append"
                      checked={mode === 'append'}
                      onChange={handleModeAppend}
                      disabled={isApplying}
                      data-testid="sync-mode-append"
                      className="mt-0.5 h-4 w-4 accent-primary shrink-0 row-span-2"
                    />
                    <span className="text-xs font-semibold text-foreground min-w-0">
                      {tSync('modeAppend')}
                    </span>
                    <span className="text-xs text-muted-foreground leading-relaxed min-w-0">
                      {tSync('modeAppendHint')}
                    </span>
                  </label>

                  <label
                    htmlFor="sync-mode-replace-radio"
                    className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 items-start rounded-lg border border-border bg-background p-3 cursor-pointer hover:border-primary/60 min-w-0 min-h-[44px]"
                  >
                    <input
                      id="sync-mode-replace-radio"
                      type="radio"
                      name="timeline-sync-mode"
                      value="replace_all"
                      checked={mode === 'replace_all'}
                      onChange={handleModeReplaceAll}
                      disabled={isApplying}
                      data-testid="sync-mode-replace-all"
                      className="mt-0.5 h-4 w-4 accent-primary shrink-0 row-span-2"
                    />
                    <span className="text-xs font-semibold text-foreground min-w-0">
                      {tSync('modeReplaceAll')}
                    </span>
                    <span className="text-xs text-muted-foreground leading-relaxed min-w-0">
                      {tSync('modeReplaceAllHint')}
                    </span>
                  </label>
                </div>
              </fieldset>

              {/* Explicit Warning for Replace All */}
              {mode === 'replace_all' && (
                <div
                  role="alert"
                  data-testid="sync-replace-warning"
                  className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span className="leading-relaxed">
                    {tSync('replaceWarning', {
                      count: preview?.existingCountToReplace ?? preview?.existingCount ?? 0,
                    })}
                  </span>
                </div>
              )}

              {/* Errors */}
              {previewError && (
                <div
                  role="alert"
                  data-testid="sync-preview-error"
                  className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-xs font-medium text-red-700 dark:text-red-300 flex items-center gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{previewError}</span>
                </div>
              )}

              {applyError && (
                <div
                  role="alert"
                  data-testid="sync-apply-error"
                  className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-xs font-medium text-red-700 dark:text-red-300 flex items-center gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{applyError}</span>
                </div>
              )}

              {/* Preview Loading */}
              {isLoadingPreview && (
                <div
                  data-testid="sync-preview-loading"
                  className="flex items-center justify-center gap-2 rounded-lg border border-border p-6 text-xs text-muted-foreground"
                >
                  <Loader2
                    className="h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{tSync('loadingPreview')}</span>
                </div>
              )}

              {/* Preview Items */}
              {!isLoadingPreview && preview && (
                <div className="space-y-3 min-w-0">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {tSync('previewHeading', { count: preview.itemsToInsert.length })}
                  </h3>

                  {preview.itemsToInsert.length === 0 ? (
                    <p
                      data-testid="sync-preview-empty"
                      className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground text-center"
                    >
                      {tSync('previewEmpty')}
                    </p>
                  ) : (
                    <ul data-testid="sync-preview-items" className="space-y-2">
                      {preview.itemsToInsert.map((item) => {
                        const formattedTime = formatPreviewTimeInShootTimezone(
                          item.startsAt,
                          preview.shootTimezone,
                          locale,
                        );
                        return (
                          <li
                            key={`${item.fieldId}-${String(item.rowIndex)}`}
                            data-testid={`sync-preview-item-${String(item.rowIndex)}`}
                            className="rounded-md border border-border bg-muted/20 p-3 text-xs space-y-1 min-w-0"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold text-primary">
                                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{item.time}</span>
                              </span>
                              {formattedTime.length > 0 && (
                                <span className="text-muted-foreground">({formattedTime})</span>
                              )}
                              <span className="font-semibold text-foreground [overflow-wrap:anywhere]">
                                {item.title}
                              </span>
                            </div>

                            {(item.matchedLocationName ?? item.locationName) && (
                              <div className="flex items-center gap-1 text-muted-foreground">
                                <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span className="[overflow-wrap:anywhere]">
                                  {item.matchedLocationName
                                    ? tSync('matchedLocation', { name: item.matchedLocationName })
                                    : tSync('unmatchedLocation', {
                                        name: item.locationName ?? '',
                                      })}
                                </span>
                              </div>
                            )}

                            {item.description && (
                              <p className="text-muted-foreground [overflow-wrap:anywhere]">
                                {item.description}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {preview.skippedRows.length > 0 && (
                    <div
                      data-testid="sync-preview-skipped"
                      className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5 text-xs"
                    >
                      <p className="font-semibold text-foreground">
                        {tSync('skippedHeading', { count: preview.skippedRows.length })}
                      </p>
                      <ul className="space-y-1 text-muted-foreground">
                        {preview.skippedRows.map((row) => (
                          <li
                            key={`${row.fieldId}-skip-${String(row.rowIndex)}`}
                            className="flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]"
                          >
                            <span className="font-medium text-foreground">
                              {tSync('skippedRowLabel', { row: row.rowIndex + 1 })}
                            </span>
                            {row.rawTime && <span className="font-mono">({row.rawTime})</span>}
                            {row.rawTitle && <span>“{row.rawTitle}”</span>}
                            <span>— {tSync(`skippedReasons.${row.reason}`)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-border">
          <Button
            type="button"
            variant="outline"
            data-testid="sync-timeline-cancel-btn"
            onClick={handleClose}
            disabled={isApplying}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] whitespace-normal"
          >
            {tSync('cancel')}
          </Button>
          <Button
            type="button"
            data-testid="sync-timeline-confirm-btn"
            onClick={handleConfirmClick}
            disabled={!canApply}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] bg-primary text-primary-foreground hover:bg-primary/90 whitespace-normal"
          >
            {isApplying ? (
              <>
                <Loader2
                  className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{tSync('applying')}</span>
              </>
            ) : (
              <span>{tSync('confirm')}</span>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
