'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle, Eraser, FileSignature, Loader2, PenTool, Type } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { ContractSignatureType } from '@/server/db/schema/contracts';
import {
  type SigningFormErrors,
  createCanvasDrawController,
  createInitialSigningModalState,
  createPrefixedTranslator,
  createSigningModalController,
  signingModalReducer,
} from './public-contract-helpers';

export interface SigningCeremonyModalProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  contractTitle: string;
  contractNumber: string;
  isSubmitting: boolean;
  serverError?: string | null;
  defaultName?: string;
  defaultEmail?: string;
  initialSignatureType?: ContractSignatureType;
  initialErrors?: SigningFormErrors;
  onSubmit: (data: {
    signerName: string;
    signerEmail: string;
    signatureType: ContractSignatureType;
    signatureData: string;
    consentConfirmed: true;
  }) => Promise<void> | void;
}

export function SigningCeremonyModal({
  isOpen,
  onClose,
  triggerRef,
  contractTitle,
  contractNumber,
  isSubmitting,
  serverError,
  defaultName = '',
  defaultEmail = '',
  initialSignatureType = 'drawn',
  initialErrors,
  onSubmit,
}: SigningCeremonyModalProps) {
  const t = useTranslations('contracts.client_signing');

  const [state, dispatch] = React.useReducer(signingModalReducer, {
    ...createInitialSigningModalState(defaultName, defaultEmail),
    signatureType: initialSignatureType,
    errors: initialErrors ?? {},
  });

  React.useEffect(() => {
    dispatch({ type: 'SET_DEFAULTS', defaultName, defaultEmail });
  }, [defaultName, defaultEmail]);

  const translateValidation = createPrefixedTranslator(t as (k: string) => string, 'validation');

  const controller = createSigningModalController({
    state,
    dispatch,
    tValidation: translateValidation,
    triggerRef,
    onClose,
    onSubmit,
  });

  const canvasController = createCanvasDrawController({
    canvasId: 'signature-canvas',
    disabled: isSubmitting,
    onDrawnChange: controller.handleDrawnChange,
  });

  const isDrawTab = state.signatureType === 'drawn';

  return (
    <Dialog open={isOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="signing-ceremony-modal"
        closeAriaLabel={t('modal.closeAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="flex flex-col sm:max-w-xl max-h-[90vh] overflow-hidden"
      >
        <DialogHeader className="shrink-0 pr-6">
          <div className="flex items-center gap-2 text-primary">
            <FileSignature className="h-5 w-5 shrink-0" aria-hidden="true" />
            <DialogTitle className="text-lg font-semibold text-foreground">
              {t('modal.title')}
            </DialogTitle>
          </div>
          <DialogDescription className="text-sm text-muted-foreground">
            {contractTitle
              ? `${contractTitle} (${contractNumber}) — ${t('modal.description')}`
              : t('modal.description')}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={controller.handleFormSubmit}
          noValidate
          className="flex flex-col flex-1 min-h-0 gap-4"
        >
          <div className="flex-1 overflow-y-auto space-y-4 py-1 pr-1">
            {serverError && (
              <div
                data-testid="signing-server-error"
                role="alert"
                className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-red-600 dark:text-red-400"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{serverError}</span>
              </div>
            )}

            {/* Signer Full Legal Name */}
            <div>
              <label
                htmlFor="signing-legal-name"
                className="block text-sm font-medium text-foreground"
              >
                {t('modal.fullNameLabel')}{' '}
                <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="signing-legal-name"
                name="signerName"
                type="text"
                autoComplete="name"
                required
                data-testid="signing-legal-name-input"
                value={state.signerName}
                onChange={controller.handleNameChange}
                placeholder={t('modal.fullNamePlaceholder')}
                aria-invalid={Boolean(state.errors.signerName)}
                aria-describedby={state.errors.signerName ? 'signing-legal-name-error' : undefined}
                disabled={isSubmitting}
                className="mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
              />
              {state.errors.signerName && (
                <p
                  id="signing-legal-name-error"
                  role="alert"
                  data-testid="signing-legal-name-error"
                  className="mt-1 text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {state.errors.signerName}
                </p>
              )}
            </div>

            {/* Signer Email Address */}
            <div>
              <label htmlFor="signing-email" className="block text-sm font-medium text-foreground">
                {t('modal.emailLabel')}{' '}
                <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="signing-email"
                name="signerEmail"
                type="email"
                autoComplete="email"
                required
                data-testid="signing-email-input"
                value={state.signerEmail}
                onChange={controller.handleEmailChange}
                placeholder={t('modal.emailPlaceholder')}
                aria-invalid={Boolean(state.errors.signerEmail)}
                aria-describedby={state.errors.signerEmail ? 'signing-email-error' : undefined}
                disabled={isSubmitting}
                className="mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
              />
              {state.errors.signerEmail && (
                <p
                  id="signing-email-error"
                  role="alert"
                  data-testid="signing-email-error"
                  className="mt-1 text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {state.errors.signerEmail}
                </p>
              )}
            </div>

            {/* Signature Mode Tabs */}
            <div className="space-y-2">
              <span className="block text-sm font-medium text-foreground">
                {t('modal.signatureSectionLabel')}{' '}
                <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                  *
                </span>
              </span>

              <div
                role="tablist"
                aria-label={t('modal.tablistAriaLabel')}
                className="grid grid-cols-2 gap-1.5 rounded-lg bg-muted p-1"
              >
                <button
                  id="signature-tab-draw"
                  type="button"
                  role="tab"
                  aria-selected={isDrawTab}
                  aria-controls="signature-panel-draw"
                  tabIndex={isDrawTab ? 0 : -1}
                  data-testid="signature-tab-draw"
                  onClick={controller.handleSelectDrawTab}
                  onKeyDown={controller.handleTabKeyDown}
                  className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-ring ${
                    isDrawTab
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <PenTool className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('modal.tabDraw')}</span>
                </button>
                <button
                  id="signature-tab-type"
                  type="button"
                  role="tab"
                  aria-selected={!isDrawTab}
                  aria-controls="signature-panel-type"
                  tabIndex={!isDrawTab ? 0 : -1}
                  data-testid="signature-tab-type"
                  onClick={controller.handleSelectTypeTab}
                  onKeyDown={controller.handleTabKeyDown}
                  className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-ring ${
                    !isDrawTab
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Type className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('modal.tabType')}</span>
                </button>
              </div>

              {/* Draw Panel */}
              {isDrawTab ? (
                <div
                  id="signature-panel-draw"
                  role="tabpanel"
                  aria-labelledby="signature-tab-draw"
                  className="space-y-2"
                >
                  <div className="relative rounded-md border border-slate-300 bg-white overflow-hidden">
                    <canvas
                      id="signature-canvas"
                      width={480}
                      height={150}
                      tabIndex={0}
                      aria-label={t('modal.canvasAriaLabel')}
                      aria-describedby="signature-canvas-help"
                      data-testid="signature-canvas"
                      onPointerDown={canvasController.handlePointerDown}
                      onPointerMove={canvasController.handlePointerMove}
                      onPointerUp={canvasController.handlePointerUp}
                      onPointerCancel={canvasController.handlePointerUp}
                      onKeyDown={canvasController.handleKeyDown}
                      style={{ touchAction: 'none' }}
                      className="block w-full h-[112px] sm:h-[140px] cursor-crosshair focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <p id="signature-canvas-help" className="text-xs text-muted-foreground">
                      {t('modal.canvasHelp')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="clear-signature-btn"
                      onClick={canvasController.clearCanvas}
                      disabled={isSubmitting}
                      className="min-h-[32px] w-full sm:w-auto shrink-0 gap-1.5"
                    >
                      <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('modal.clearCanvas')}</span>
                    </Button>
                  </div>
                </div>
              ) : (
                /* Type Panel */
                <div
                  id="signature-panel-type"
                  role="tabpanel"
                  aria-labelledby="signature-tab-type"
                  className="space-y-2.5"
                >
                  <div>
                    <label
                      htmlFor="signing-typed-input"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {t('modal.typedSignatureLabel')}
                    </label>
                    <input
                      id="signing-typed-input"
                      type="text"
                      data-testid="typed-signature-input"
                      value={state.typedSignature}
                      onChange={controller.handleTypedSignatureChange}
                      placeholder={t('modal.typedSignaturePlaceholder')}
                      aria-invalid={Boolean(state.errors.signature)}
                      aria-describedby={
                        state.errors.signature ? 'signing-signature-error' : undefined
                      }
                      disabled={isSubmitting}
                      className="mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
                    />
                  </div>
                  <div className="rounded-md border border-border bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground mb-1">
                      {t('modal.typedPreviewLabel')}
                    </p>
                    <p
                      data-testid="typed-signature-preview"
                      className="min-h-[36px] font-serif italic text-2xl tracking-wide text-foreground break-words"
                    >
                      {state.typedSignature.trim() || '—'}
                    </p>
                  </div>
                </div>
              )}

              {state.errors.signature && (
                <p
                  id="signing-signature-error"
                  role="alert"
                  data-testid="signing-signature-error"
                  className="text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {state.errors.signature}
                </p>
              )}
            </div>

            {/* Mandatory eIDAS / BGB § 126b Consent Checkbox */}
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-start gap-3">
                <input
                  id="signing-consent-checkbox"
                  name="consentConfirmed"
                  type="checkbox"
                  required
                  data-testid="signing-consent-checkbox"
                  checked={state.consentConfirmed}
                  onChange={controller.handleConsentChange}
                  aria-invalid={Boolean(state.errors.consent)}
                  aria-describedby={state.errors.consent ? 'signing-consent-error' : undefined}
                  disabled={isSubmitting}
                  className="mt-0.5 h-6 w-6 shrink-0 rounded border-input text-primary focus:ring-2 focus:ring-ring cursor-pointer"
                />
                <label
                  htmlFor="signing-consent-checkbox"
                  className="text-xs text-foreground leading-relaxed cursor-pointer"
                >
                  {t('modal.consentCheckbox')}
                </label>
              </div>
              {state.errors.consent && (
                <p
                  id="signing-consent-error"
                  role="alert"
                  data-testid="signing-consent-error"
                  className="mt-1.5 pl-9 text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {state.errors.consent}
                </p>
              )}
            </div>
          </div>

          <DialogFooter className="shrink-0 pt-3 border-t border-border flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-signing-btn"
              onClick={onClose}
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('modal.cancelButton')}
            </Button>
            <Button
              type="submit"
              data-testid="submit-signing-btn"
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[38px] bg-primary text-primary-foreground hover:bg-primary/90 gap-2"
            >
              {isSubmitting ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{t('modal.submittingButton')}</span>
                </>
              ) : (
                <span>{t('modal.submitButton')}</span>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
