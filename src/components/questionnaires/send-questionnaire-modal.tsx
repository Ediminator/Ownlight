'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle, Check, CheckCircle2, Copy, Send, ShieldCheck } from 'lucide-react';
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
  SEND_VALIDITY_PRESETS,
  createSendQuestionnaireModalController,
  validateSendModalForm,
  type QuestionnaireComposerClient,
  type QuestionnaireComposerState,
  type SendValidityPreset,
} from './questionnaire-composer-helpers';

export interface SendQuestionnaireModalProps {
  state: QuestionnaireComposerState;
  client: QuestionnaireComposerClient;
  triggerTestId?: string;
  onClose: () => void;
  onPresetChange: (preset: SendValidityPreset) => void;
  onValidUntilChange: (date: string) => void;
  onConfirmSend: () => void | Promise<void>;
  onDone: () => void;
}

export function SendQuestionnaireModal({
  state,
  client,
  triggerTestId,
  onClose,
  onPresetChange,
  onValidUntilChange,
  onConfirmSend,
  onDone,
}: SendQuestionnaireModalProps) {
  const t = useTranslations('questionnaires.composer');
  const [copied, setCopied] = React.useState(false);

  const resolvedShareUrl = state.sentTokenUrl
    ? typeof window !== 'undefined' && window.location.origin
      ? `${window.location.origin}${state.sentTokenUrl}`
      : state.sentTokenUrl
    : '';

  const modalDateError = validateSendModalForm(state.sendValidUntil, t);
  const controller = createSendQuestionnaireModalController(
    state.sentTokenUrl ? onDone : onClose,
    onPresetChange,
    onValidUntilChange,
    onConfirmSend,
    triggerTestId,
    resolvedShareUrl,
    setCopied,
  );

  return (
    <Dialog open={state.sendModalOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="send-questionnaire-modal"
        closeAriaLabel={t('closeModalAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="w-[calc(100vw-1rem)] sm:w-full sm:max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6"
      >
        {state.sentTokenUrl ? (
          <>
            <DialogHeader className="pr-8 text-left">
              <DialogTitle className="text-lg font-semibold text-foreground flex items-center gap-2">
                <CheckCircle2
                  className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0"
                  aria-hidden="true"
                />
                <span>{t('sendModal.sentTitle')}</span>
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                {t('sendModal.sentDescription')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 min-w-0">
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2 min-w-0">
                <label
                  htmlFor="sent-questionnaire-share-url"
                  className="block text-xs font-semibold text-foreground"
                >
                  {t('sendModal.shareLinkLabel')}
                </label>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    id="sent-questionnaire-share-url"
                    data-testid="sent-questionnaire-share-url"
                    type="text"
                    readOnly
                    value={resolvedShareUrl}
                    className="flex-1 min-w-0 rounded-md border border-input bg-background px-3 py-2 text-xs font-mono text-foreground min-h-[38px]"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="copy-sent-link-btn"
                    onClick={controller.handleCopySentUrl}
                    className="w-full sm:w-auto flex items-center justify-center gap-1.5 min-h-[38px]"
                  >
                    {copied ? (
                      <Check
                        className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {copied ? t('sendModal.linkCopied') : t('sendModal.copyLinkButton')}
                    </span>
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('sendModal.cookielessHint')}</p>
              </div>
            </div>

            <DialogFooter className="pt-3 border-t border-border">
              <Button
                type="button"
                data-testid="done-send-questionnaire-btn"
                onClick={onDone}
                className="w-full sm:w-auto bg-primary text-primary-foreground hover:bg-primary/90 min-h-[38px]"
              >
                {t('sendModal.doneButton')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="pr-8 text-left">
              <DialogTitle className="text-lg font-semibold text-foreground">
                {t('sendModal.title')}
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                {t('sendModal.description')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 sm:space-y-4 py-1 sm:py-2 min-w-0">
              {/* Recipient Client Summary */}
              <div className="rounded-lg border border-border bg-muted/30 p-2.5 sm:p-3 space-y-0.5 sm:space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  {t('sendModal.recipientTitle')}
                </p>
                <p
                  className="text-sm font-semibold text-foreground"
                  data-testid="send-modal-client-name"
                >
                  {client.displayName}
                </p>
                {client.email ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="send-modal-client-email"
                  >
                    {client.email}
                  </p>
                ) : (
                  <p
                    className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1.5"
                    data-testid="send-modal-no-email-warning"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('sendModal.noEmailWarning')}</span>
                  </p>
                )}
              </div>

              {/* Link Validity Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
                <div className="space-y-1.5 min-w-0">
                  <label
                    htmlFor="send-questionnaire-validity-preset"
                    className="block text-sm font-medium text-foreground"
                  >
                    {t('sendModal.validityPresetLabel')}
                  </label>
                  <select
                    id="send-questionnaire-validity-preset"
                    data-testid="send-questionnaire-validity-preset"
                    value={state.sendValidityPreset}
                    onChange={controller.handlePresetSelectChange}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
                  >
                    {SEND_VALIDITY_PRESETS.map((preset) => (
                      <option key={preset} value={preset}>
                        {t(`sendModal.presets.${preset}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5 min-w-0">
                  <label
                    htmlFor="send-questionnaire-valid-until-input"
                    className="block text-sm font-medium text-foreground"
                  >
                    {t('sendModal.validUntilLabel')}
                  </label>
                  <input
                    id="send-questionnaire-valid-until-input"
                    data-testid="send-questionnaire-valid-until-input"
                    type="date"
                    value={state.sendValidUntil}
                    onChange={controller.handleValidUntilInputChange}
                    aria-invalid={Boolean(modalDateError)}
                    aria-describedby={
                      modalDateError
                        ? 'send-questionnaire-date-error'
                        : 'send-questionnaire-date-help'
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
                  />
                </div>
              </div>

              {modalDateError ? (
                <p
                  id="send-questionnaire-date-error"
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 font-medium"
                >
                  {modalDateError}
                </p>
              ) : (
                <p id="send-questionnaire-date-help" className="text-xs text-muted-foreground">
                  {t('sendModal.validUntilHelp')}
                </p>
              )}

              {/* Freeze & Privacy Summary */}
              <div
                className="rounded-lg border border-border bg-card p-2.5 sm:p-3 space-y-1.5 sm:space-y-2 text-xs"
                data-testid="send-modal-summary"
              >
                <p className="font-semibold text-foreground">{t('sendModal.summaryTitle')}</p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-muted-foreground">
                  <dt>{t('sendModal.questionnaireTitleLabel')}:</dt>
                  <dd className="font-medium text-foreground truncate">{state.title}</dd>
                  <dt>{t('sendModal.languageLabel')}:</dt>
                  <dd className="font-medium text-foreground uppercase">{state.locale}</dd>
                  <dt>{t('sendModal.questionsCountLabel')}:</dt>
                  <dd className="font-medium text-foreground">
                    {state.schemaSnapshot.fields.length}
                  </dd>
                </dl>
                <div className="flex items-start gap-2 pt-1.5 border-t border-border text-muted-foreground">
                  <ShieldCheck
                    className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{t('sendModal.freezeNotice')}</span>
                </div>
              </div>

              {state.generalError && (
                <p
                  role="alert"
                  data-testid="send-modal-general-error"
                  className="text-xs text-red-600 dark:text-red-400 font-medium"
                >
                  {state.generalError}
                </p>
              )}
            </div>

            <DialogFooter className="gap-1.5 sm:gap-2 pt-2.5 sm:pt-3 border-t border-border flex-col-reverse sm:flex-row">
              <Button
                type="button"
                variant="outline"
                data-testid="cancel-send-questionnaire-btn"
                onClick={onClose}
                disabled={state.isSending}
                className="w-full sm:w-auto min-h-[38px]"
              >
                {t('sendModal.cancelButton')}
              </Button>
              <Button
                type="button"
                data-testid="confirm-send-questionnaire-btn"
                disabled={Boolean(modalDateError) || state.isSending}
                onClick={controller.handleConfirmClick}
                className="w-full sm:w-auto flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90 min-h-[38px]"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>
                  {state.isSending ? t('sendModal.sendingButton') : t('sendModal.confirmButton')}
                </span>
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
