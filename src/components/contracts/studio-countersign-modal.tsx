'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Stamp, CheckCircle2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { StudioSettings } from '@/server/db/schema/studio-settings';
import {
  type ContractComposerState,
  createCountersignModalController,
  formatUtcTimestamp,
  validateCountersignForm,
} from './contract-composer-helpers';

export interface StudioCountersignModalProps {
  state: ContractComposerState;
  studioSettings: StudioSettings;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSubmit: (values: {
    studioSignerName: string;
    studioSignerTitle: string;
  }) => void | Promise<void>;
}

export function StudioCountersignModal({
  state,
  studioSettings,
  triggerRef,
  onClose,
  onSubmit,
}: StudioCountersignModalProps) {
  const t = useTranslations('contracts.composer');

  const configuredSignatory = studioSettings.contract_signatory_name?.trim();
  const [signerName, setSignerName] = React.useState(
    configuredSignatory && configuredSignatory.length > 0
      ? configuredSignatory
      : studioSettings.studio_name,
  );
  const [signerTitle, setSignerTitle] = React.useState(
    studioSettings.contract_signatory_title?.trim() ?? '',
  );

  const { isValid, errors } = validateCountersignForm(
    { studioSignerName: signerName, studioSignerTitle: signerTitle },
    t,
  );

  const controller = createCountersignModalController(
    onClose,
    triggerRef,
    setSignerName,
    setSignerTitle,
    {
      isValid,
      isCountersigning: state.isCountersigning,
      signerName,
      signerTitle,
      onSubmit,
    },
  );

  const isDrawnPng =
    state.clientSignatureType === 'drawn' &&
    typeof state.clientSignatureData === 'string' &&
    state.clientSignatureData.startsWith('data:image/png;base64,');

  return (
    <Dialog open={state.countersignModalOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="studio-countersign-modal"
        closeAriaLabel={t('closeModalAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="flex flex-col sm:max-w-lg max-h-[90vh] overflow-hidden"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-lg font-semibold text-foreground">
            {t('countersignModal.title')}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {t('countersignModal.description')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={controller.handleFormSubmit} className="flex flex-col flex-1 min-h-0 gap-4">
          <div className="flex-1 overflow-y-auto space-y-4 py-1 pr-1">
            {/* Client Signature Evidence */}
            <div
              className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-2.5 text-xs"
              data-testid="countersign-client-evidence"
            >
              <div className="flex items-center gap-2 font-semibold text-foreground">
                <CheckCircle2
                  className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <span>{t('countersignModal.clientMetadataTitle')}</span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <dt className="text-muted-foreground">{t('countersignModal.clientNameLabel')}</dt>
                  <dd className="font-medium text-foreground" data-testid="countersign-client-name">
                    {state.clientSignerName ?? '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t('countersignModal.clientEmailLabel')}
                  </dt>
                  <dd
                    className="font-medium text-foreground break-all"
                    data-testid="countersign-client-email"
                  >
                    {state.clientSignerEmail ?? '—'}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">
                    {t('countersignModal.clientSignedAtLabel')}
                  </dt>
                  <dd
                    className="font-mono font-medium text-foreground"
                    data-testid="countersign-client-signed-at"
                  >
                    {formatUtcTimestamp(state.clientSignedAt)}
                  </dd>
                </div>
              </dl>

              <div className="space-y-1">
                <p className="text-muted-foreground">
                  {t('countersignModal.clientSignatureLabel')}
                </p>
                <div
                  className="rounded-md border border-border bg-background p-3 flex items-center justify-center min-h-[64px]"
                  data-testid="countersign-client-signature-preview"
                >
                  {isDrawnPng && state.clientSignatureData ? (
                    // eslint-disable-next-line @next/next/no-img-element -- embedded data:image/png;base64 signature preview
                    <img
                      src={state.clientSignatureData}
                      alt={t('countersignModal.drawnSignatureAlt')}
                      className="max-h-20 object-contain"
                    />
                  ) : (
                    <span className="font-serif italic text-xl text-foreground">
                      {state.clientSignatureData ?? state.clientSignerName ?? '—'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Studio Signatory Profile Summary & Inputs */}
            <div className="rounded-lg border border-border bg-card p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-foreground">
                  {t('countersignModal.studioProfileTitle')}
                </span>
                <span className="px-2 py-0.5 rounded bg-muted text-muted-foreground font-medium">
                  {t('countersignModal.countersignModeExplicit')}
                </span>
              </div>

              <p className="text-xs text-muted-foreground">
                {t('countersignModal.studioNameLabel')}:{' '}
                <span className="font-medium text-foreground">{studioSettings.studio_name}</span>
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="countersign-signer-name"
                  className="block text-sm font-medium text-foreground"
                >
                  {t('countersignModal.signerNameLabel')}
                </label>
                <input
                  id="countersign-signer-name"
                  data-testid="countersign-signer-name-input"
                  type="text"
                  value={signerName}
                  onChange={controller.handleNameChange}
                  placeholder={t('countersignModal.signerNamePlaceholder')}
                  aria-invalid={Boolean(errors.studioSignerName)}
                  aria-describedby={errors.studioSignerName ? 'countersign-name-error' : undefined}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
                {errors.studioSignerName && (
                  <p
                    id="countersign-name-error"
                    role="alert"
                    data-testid="countersign-name-error"
                    className="text-xs text-red-600 dark:text-red-400 font-medium"
                  >
                    {errors.studioSignerName}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="countersign-signer-title"
                  className="block text-sm font-medium text-foreground"
                >
                  {t('countersignModal.signerTitleLabel')}
                </label>
                <input
                  id="countersign-signer-title"
                  data-testid="countersign-signer-title-input"
                  type="text"
                  value={signerTitle}
                  onChange={controller.handleTitleChange}
                  placeholder={t('countersignModal.signerTitlePlaceholder')}
                  aria-invalid={Boolean(errors.studioSignerTitle)}
                  aria-describedby={
                    errors.studioSignerTitle ? 'countersign-title-error' : undefined
                  }
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
                {errors.studioSignerTitle && (
                  <p
                    id="countersign-title-error"
                    role="alert"
                    data-testid="countersign-title-error"
                    className="text-xs text-red-600 dark:text-red-400 font-medium"
                  >
                    {errors.studioSignerTitle}
                  </p>
                )}
              </div>
            </div>

            {state.generalError && (
              <p
                role="alert"
                data-testid="countersign-modal-error"
                className="text-xs text-red-600 dark:text-red-400 font-medium"
              >
                {state.generalError}
              </p>
            )}
          </div>

          <DialogFooter className="shrink-0 gap-2 sm:gap-2 pt-3 border-t border-border flex-col-reverse sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-countersign-btn"
              onClick={onClose}
              disabled={state.isCountersigning}
              className="w-full sm:w-auto"
            >
              {t('countersignModal.cancelButton')}
            </Button>
            <Button
              type="submit"
              data-testid="confirm-countersign-btn"
              disabled={!isValid || state.isCountersigning}
              className="w-full sm:w-auto flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Stamp className="h-4 w-4" aria-hidden="true" />
              <span>
                {state.isCountersigning
                  ? t('countersignModal.submitting')
                  : t('countersignModal.submitButton')}
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
