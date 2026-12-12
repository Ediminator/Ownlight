'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Send, ShieldCheck, AlertCircle } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  type ContractComposerClient,
  type ContractComposerState,
  validateSendContractForm,
  createSendContractModalController,
} from './contract-composer-helpers';
import { CONTRACT_VALIDITY_MODES, type ContractValidityMode } from './contract-composer-schema';

export interface SendContractModalProps {
  state: ContractComposerState;
  client: ContractComposerClient;
  packageTotal?: string;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onPresetChange: (mode: ContractValidityMode) => void;
  onDateChange: (date: string) => void;
  onSubmit: () => void | Promise<void>;
}

export function SendContractModal({
  state,
  client,
  packageTotal,
  triggerRef,
  onClose,
  onPresetChange,
  onDateChange,
  onSubmit,
}: SendContractModalProps) {
  const t = useTranslations('contracts.composer');
  const modalErrors = validateSendContractForm(state, t).errors;
  const isFormValid = !modalErrors.sendDate;
  const controller = createSendContractModalController(
    onClose,
    onPresetChange,
    onDateChange,
    triggerRef,
    onSubmit,
  );

  return (
    <Dialog open={state.sendModalOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="send-contract-modal"
        closeAriaLabel={t('closeModalAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold text-foreground">
            {t('sendModal.title')}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {t('sendModal.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Recipient Client Info */}
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1">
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
              <p className="text-xs text-muted-foreground" data-testid="send-modal-client-email">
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

          {/* Validity Duration Selector & Date Input */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="send-validity-preset"
                className="block text-sm font-medium text-foreground"
              >
                {t('sendModal.validityPresetLabel')}
              </label>
              <select
                id="send-validity-preset"
                data-testid="send-validity-preset"
                value={state.sendValidityMode}
                onChange={controller.handlePresetSelectChange}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[38px]"
              >
                {CONTRACT_VALIDITY_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`sendModal.presets.${mode}`)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="send-contract-valid-until-input"
                className="block text-sm font-medium text-foreground"
              >
                {t('sendModal.validUntilLabel')}
              </label>
              <input
                id="send-contract-valid-until-input"
                data-testid="send-contract-valid-until-input"
                type="date"
                value={state.sendModalDate}
                onChange={controller.handleDateInputChange}
                aria-invalid={Boolean(modalErrors.sendDate)}
                aria-describedby={
                  modalErrors.sendDate ? 'send-contract-date-error' : 'send-contract-date-help'
                }
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[38px]"
              />
            </div>
          </div>

          {modalErrors.sendDate ? (
            <p
              id="send-contract-date-error"
              role="alert"
              data-testid="send-contract-date-error"
              className="text-xs text-red-600 dark:text-red-400 font-medium"
            >
              {modalErrors.sendDate}
            </p>
          ) : (
            <p id="send-contract-date-help" className="text-xs text-muted-foreground">
              {t('sendModal.validUntilHelp')}
            </p>
          )}

          {/* Terms Summary to Freeze */}
          <div
            className="rounded-lg border border-border bg-card p-3 space-y-2 text-xs"
            data-testid="send-modal-terms-summary"
          >
            <p className="font-semibold text-foreground">{t('sendModal.termsSummaryTitle')}</p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-muted-foreground">
              <dt>{t('sendModal.contractTitleLabel')}:</dt>
              <dd className="font-medium text-foreground truncate">{state.title}</dd>
              <dt>{t('sendModal.contractNumberLabel')}:</dt>
              <dd className="font-mono text-foreground">{state.contractNumber ?? 'CTR-DRAFT'}</dd>
              <dt>{t('sendModal.languageLabel')}:</dt>
              <dd className="font-medium text-foreground uppercase">{state.locale}</dd>
              {packageTotal && (
                <>
                  <dt>{t('sendModal.packageTotalLabel')}:</dt>
                  <dd className="font-semibold text-foreground">{packageTotal}</dd>
                </>
              )}
            </dl>
            <div className="flex items-start gap-2 pt-1 border-t border-border text-muted-foreground">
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

        <DialogFooter className="gap-2 sm:gap-2 pt-3 border-t border-border flex-col-reverse sm:flex-row">
          <Button
            type="button"
            variant="outline"
            data-testid="cancel-send-contract-btn"
            onClick={onClose}
            disabled={state.isSending}
            className="w-full sm:w-auto"
          >
            {t('sendModal.cancelButton')}
          </Button>
          <Button
            type="button"
            data-testid="confirm-send-contract-btn"
            disabled={!isFormValid || state.isSending}
            onClick={controller.handleSubmitClick}
            className="w-full sm:w-auto flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>{state.isSending ? t('sendModal.sending') : t('sendModal.submitButton')}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
