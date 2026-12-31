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
  CheckCircle2,
  Database,
  Mail,
  RotateCcw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import {
  clearSmtpSettingsAction,
  saveSmtpSettingsAction,
  type SmtpActionResult,
} from '@/server/email/smtp-actions';
import type { SmtpSettingsSummary, UpsertSmtpSettingsInput } from '@/server/email/smtp-config';
import {
  createSmtpSettingsController,
  formatSmtpSourceBadge,
  formatSmtpTestTimestamp,
  initialSmtpFormData,
  resolveActiveSmtpSource,
  type EnvSmtpFallbackSummary,
  type SmtpFormErrors,
} from './smtp-settings-helpers';

export interface SmtpSettingsCardProps {
  initialSummary: SmtpSettingsSummary;
  envFallback: EnvSmtpFallbackSummary;
  locale: 'en' | 'de';
  initialResetDialogOpen?: boolean;
  initialServerError?: string | null;
  initialSuccessMessage?: string | null;
  initialErrors?: SmtpFormErrors;
  saveAction?: (input: UpsertSmtpSettingsInput) => Promise<SmtpActionResult<SmtpSettingsSummary>>;
  clearAction?: () => Promise<SmtpActionResult<{ cleared: boolean }>>;
}

export function SmtpSettingsCard({
  initialSummary,
  envFallback,
  locale,
  initialResetDialogOpen = false,
  initialServerError = null,
  initialSuccessMessage = null,
  initialErrors = {},
  saveAction = saveSmtpSettingsAction,
  clearAction = clearSmtpSettingsAction,
}: SmtpSettingsCardProps) {
  const t = useTranslations('settings.emails');
  const router = useRouter();

  const [summaryOverride, setSummaryOverride] = React.useState<{
    data: SmtpSettingsSummary;
    basedOn: SmtpSettingsSummary;
  } | null>(null);
  const summary =
    summaryOverride?.basedOn === initialSummary ? summaryOverride.data : initialSummary;
  const setSummary = (next: SmtpSettingsSummary) => {
    setSummaryOverride({ data: next, basedOn: initialSummary });
  };
  const [formData, setFormData] = React.useState(() =>
    initialSmtpFormData(initialSummary, envFallback),
  );
  const [errors, setErrors] = React.useState<SmtpFormErrors>(initialErrors);
  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(initialSuccessMessage);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isResetting, setIsResetting] = React.useState(false);
  const [isResetDialogOpen, setIsResetDialogOpen] = React.useState(initialResetDialogOpen);

  const controller = createSmtpSettingsController({
    formData,
    envFallback,
    setSummary,
    setFormData,
    setErrors,
    setServerError,
    setSuccessMessage,
    setIsSaving,
    setIsResetting,
    setIsResetDialogOpen,
    saveAction,
    clearAction,
    router,
    t,
  });

  const activeSource = resolveActiveSmtpSource(summary);
  const sourceBadge = formatSmtpSourceBadge(activeSource, t, envFallback);
  const formattedLastTested = formatSmtpTestTimestamp(
    summary.lastTestedAt,
    locale,
    t('smtp.lastTest.neverTested'),
  );

  return (
    <section
      data-testid="smtp-settings-card"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-6 min-w-0 max-w-full"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Mail className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            {t('smtp.title')}
          </h2>
        </div>
        <p className="text-sm text-muted-foreground">{t('smtp.description')}</p>
      </div>

      {/* Active SMTP Source Banner */}
      <div
        data-testid="smtp-source-banner"
        className="rounded-lg border p-4 bg-muted/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="space-y-1 min-w-0">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground block">
            {t('smtp.source.activeSourceLabel')}
          </span>
          <p className="text-sm text-foreground break-words">{sourceBadge.description}</p>
        </div>

        <span
          data-testid="smtp-source-badge"
          className={
            activeSource === 'database'
              ? 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 shrink-0 self-start sm:self-center'
              : 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-300 dark:border-amber-800 shrink-0 self-start sm:self-center'
          }
        >
          {activeSource === 'database' ? (
            <Database className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Server className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{sourceBadge.label}</span>
        </span>
      </div>

      {/* Last Connection Test Metadata */}
      {summary.isConfigured && (
        <div
          data-testid="smtp-last-test-card"
          className="rounded-md border p-4 bg-background/60 space-y-2 text-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t('smtp.lastTest.heading')}</span>
            {summary.lastTestStatus && (
              <span
                data-testid="smtp-last-test-status"
                className={
                  summary.lastTestStatus === 'success'
                    ? 'inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
                    : 'inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/20'
                }
              >
                {summary.lastTestStatus === 'success'
                  ? t('smtp.lastTest.statusSuccess')
                  : t('smtp.lastTest.statusFailure')}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground" data-testid="smtp-last-tested-at">
            {t('smtp.lastTest.testedAtLabel')}: {formattedLastTested}
          </p>
          {summary.lastTestError && (
            <p
              data-testid="smtp-last-test-error"
              className="text-xs text-red-600 dark:text-red-400 break-words"
            >
              {t('smtp.lastTest.errorLabel')}: {summary.lastTestError}
            </p>
          )}
        </div>
      )}

      {/* Server Error Banner */}
      {serverError && (
        <div
          role="alert"
          data-testid="smtp-error-banner"
          className="flex items-start gap-2.5 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span className="break-words">{serverError}</span>
        </div>
      )}

      {/* Success Banner */}
      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="smtp-success-banner"
          className="flex items-start gap-2.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span className="break-words">{successMessage}</span>
        </div>
      )}

      {/* Configuration Form */}
      <form onSubmit={controller.handleSubmit} noValidate className="space-y-5">
        {/* Enable Toggle */}
        <label
          htmlFor="smtp-is-enabled"
          className="flex items-start gap-3 rounded-md border border-input p-3 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
        >
          <input
            id="smtp-is-enabled"
            type="checkbox"
            data-testid="smtp-is-enabled-toggle"
            checked={formData.isEnabled}
            onChange={controller.handleIsEnabledChange}
            className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <span className="text-sm font-medium text-foreground block">
            {t('smtp.fields.isEnabledLabel')}
            <span className="block text-xs font-normal text-muted-foreground mt-0.5">
              {t('smtp.fields.isEnabledHelp')}
            </span>
          </span>
        </label>

        {/* Host, Port, Security Mode */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label htmlFor="smtp-host" className="block text-sm font-medium text-foreground mb-1">
              {t('smtp.fields.hostLabel')}
            </label>
            <input
              id="smtp-host"
              type="text"
              data-testid="smtp-host-input"
              value={formData.host}
              onChange={controller.handleHostChange}
              placeholder={t('smtp.fields.hostPlaceholder')}
              aria-invalid={Boolean(errors.host)}
              aria-describedby={errors.host ? 'smtp-host-error' : 'smtp-host-help'}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.host ? (
              <p
                id="smtp-host-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.host}
              </p>
            ) : (
              <p id="smtp-host-help" className="text-xs text-muted-foreground mt-1">
                {t('smtp.fields.hostHelp')}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="smtp-security-mode"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.securityModeLabel')}
            </label>
            <select
              id="smtp-security-mode"
              data-testid="smtp-security-mode-select"
              value={formData.securityMode}
              onChange={controller.handleSecurityModeChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            >
              <option value="starttls">{t('smtp.fields.securityModes.starttls')}</option>
              <option value="tls">{t('smtp.fields.securityModes.tls')}</option>
              <option value="none">{t('smtp.fields.securityModes.none')}</option>
            </select>
          </div>

          <div>
            <label htmlFor="smtp-port" className="block text-sm font-medium text-foreground mb-1">
              {t('smtp.fields.portLabel')}
            </label>
            <input
              id="smtp-port"
              type="number"
              inputMode="numeric"
              data-testid="smtp-port-input"
              value={formData.port}
              onChange={controller.handlePortChange}
              placeholder={t('smtp.fields.portPlaceholder')}
              aria-invalid={Boolean(errors.port)}
              aria-describedby={errors.port ? 'smtp-port-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.port && (
              <p
                id="smtp-port-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.port}
              </p>
            )}
          </div>
        </div>

        {/* Username & Write-Only Password */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="smtp-username"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.usernameLabel')}
            </label>
            <input
              id="smtp-username"
              type="text"
              autoComplete="username"
              data-testid="smtp-username-input"
              value={formData.username}
              onChange={controller.handleUsernameChange}
              placeholder={t('smtp.fields.usernamePlaceholder')}
              aria-invalid={Boolean(errors.username)}
              aria-describedby={errors.username ? 'smtp-username-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.username && (
              <p
                id="smtp-username-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.username}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="smtp-password"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.passwordLabel')}
            </label>
            <input
              id="smtp-password"
              type="password"
              autoComplete="new-password"
              data-testid="smtp-password-input"
              value={formData.password}
              onChange={controller.handlePasswordChange}
              placeholder={
                summary.hasPassword
                  ? t('smtp.fields.passwordPlaceholderStored')
                  : t('smtp.fields.passwordPlaceholderNew')
              }
              aria-invalid={Boolean(errors.password)}
              aria-describedby={
                errors.password
                  ? 'smtp-password-error'
                  : summary.hasPassword
                    ? 'smtp-password-stored-hint'
                    : undefined
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.password ? (
              <p
                id="smtp-password-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.password}
              </p>
            ) : (
              summary.hasPassword && (
                <p
                  id="smtp-password-stored-hint"
                  data-testid="smtp-password-stored-hint"
                  className="text-xs text-muted-foreground mt-1 flex items-center gap-1"
                >
                  <ShieldCheck
                    className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <span>{t('smtp.fields.passwordStoredHint')}</span>
                </p>
              )
            )}
          </div>
        </div>

        {summary.hasPassword && (
          <label
            htmlFor="smtp-clear-password"
            className="flex items-center gap-3 rounded-md border border-input px-3 py-2 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
          >
            <input
              id="smtp-clear-password"
              type="checkbox"
              data-testid="smtp-clear-password-toggle"
              checked={formData.clearPassword}
              onChange={controller.handleClearPasswordChange}
              className="h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="text-sm text-foreground">{t('smtp.fields.clearPasswordLabel')}</span>
          </label>
        )}

        {/* Sender Identity */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="smtp-from-name"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.fromNameLabel')}
            </label>
            <input
              id="smtp-from-name"
              type="text"
              data-testid="smtp-from-name-input"
              value={formData.fromName}
              onChange={controller.handleFromNameChange}
              placeholder={t('smtp.fields.fromNamePlaceholder')}
              aria-invalid={Boolean(errors.fromName)}
              aria-describedby={errors.fromName ? 'smtp-from-name-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.fromName && (
              <p
                id="smtp-from-name-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.fromName}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="smtp-from-email"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.fromEmailLabel')}
            </label>
            <input
              id="smtp-from-email"
              type="email"
              data-testid="smtp-from-email-input"
              value={formData.fromEmail}
              onChange={controller.handleFromEmailChange}
              placeholder={t('smtp.fields.fromEmailPlaceholder')}
              aria-invalid={Boolean(errors.fromEmail)}
              aria-describedby={errors.fromEmail ? 'smtp-from-email-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.fromEmail && (
              <p
                id="smtp-from-email-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.fromEmail}
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="smtp-reply-to-email"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('smtp.fields.replyToEmailLabel')}
            </label>
            <input
              id="smtp-reply-to-email"
              type="email"
              data-testid="smtp-reply-to-email-input"
              value={formData.replyToEmail}
              onChange={controller.handleReplyToEmailChange}
              placeholder={t('smtp.fields.replyToEmailPlaceholder')}
              aria-invalid={Boolean(errors.replyToEmail)}
              aria-describedby={errors.replyToEmail ? 'smtp-reply-to-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.replyToEmail && (
              <p
                id="smtp-reply-to-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.replyToEmail}
              </p>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-4 border-t">
          <div>
            {summary.isConfigured && (
              <Button
                type="button"
                variant="outline"
                data-testid="smtp-reset-btn"
                onClick={controller.handleOpenResetDialog}
                disabled={isSaving || isResetting}
                className="w-full sm:w-auto min-h-[40px] gap-2 text-red-600 dark:text-red-400 border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>{t('smtp.resetButton')}</span>
              </Button>
            )}
          </div>

          <Button
            type="submit"
            data-testid="smtp-save-btn"
            disabled={isSaving || isResetting}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
          >
            {isSaving ? t('smtp.savingButton') : t('smtp.saveButton')}
          </Button>
        </div>
      </form>

      {/* Accessible Reset Confirmation Dialog */}
      <Dialog open={isResetDialogOpen} onOpenChange={controller.handleResetDialogOpenChange}>
        <DialogContent
          data-testid="smtp-reset-confirm-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleResetDialogCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle>{t('smtp.resetDialog.title')}</DialogTitle>
            <DialogDescription className="mt-2">
              {t('smtp.resetDialog.description')}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-smtp-reset-btn"
              onClick={controller.handleCloseResetDialog}
              disabled={isResetting}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('smtp.resetDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-smtp-reset-btn"
              onClick={controller.handleConfirmReset}
              disabled={isResetting}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {isResetting
                ? t('smtp.resetDialog.resettingButton')
                : t('smtp.resetDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
