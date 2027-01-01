'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { AlertTriangle, CheckCircle2, KeyRound } from 'lucide-react';
import {
  savePortalBrandingAction,
  type PortalBrandingActionResult,
} from '@/server/portal/branding-actions';
import type {
  PortalBrandingSettings,
  SavePortalBrandingInput,
} from '@/server/portal/branding-service';
import {
  createPortalAccessDefaultsController,
  initialAccessDefaultsFormData,
  type PortalAccessDefaultsFormErrors,
} from './portal-branding-helpers';

export interface PortalAccessDefaultsCardProps {
  initialSettings: PortalBrandingSettings;
  locale: 'en' | 'de';
  initialServerError?: string | null;
  initialSuccessMessage?: string | null;
  initialErrors?: PortalAccessDefaultsFormErrors;
  saveAction?: (
    input: SavePortalBrandingInput,
  ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
}

export function PortalAccessDefaultsCard({
  initialSettings,
  initialServerError = null,
  initialSuccessMessage = null,
  initialErrors = {},
  saveAction = savePortalBrandingAction,
}: PortalAccessDefaultsCardProps) {
  const t = useTranslations('settings.portal');
  const router = useRouter();

  const [settingsOverride, setSettingsOverride] = React.useState<{
    data: PortalBrandingSettings;
    basedOn: PortalBrandingSettings;
  } | null>(null);
  const currentSettings =
    settingsOverride?.basedOn === initialSettings ? settingsOverride.data : initialSettings;

  const [formData, setFormData] = React.useState(() =>
    initialAccessDefaultsFormData(currentSettings),
  );
  const [errors, setErrors] = React.useState<PortalAccessDefaultsFormErrors>(initialErrors);
  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(initialSuccessMessage);
  const [isSaving, setIsSaving] = React.useState(false);

  const controller = createPortalAccessDefaultsController({
    initialSettings,
    formData,
    setSettingsOverride,
    setFormData,
    setErrors,
    setServerError,
    setSuccessMessage,
    setIsSaving,
    saveAction,
    router,
    t,
  });

  return (
    <section
      data-testid="portal-access-defaults-card"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-6 min-w-0 max-w-full"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            {t('accessDefaults.title')}
          </h2>
        </div>
        <p className="text-sm text-muted-foreground">{t('accessDefaults.description')}</p>
      </div>

      {serverError && (
        <div
          role="alert"
          data-testid="portal-access-error-banner"
          className="flex items-start gap-2.5 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span className="break-words">{serverError}</span>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="portal-access-success-banner"
          className="flex items-start gap-2.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span className="break-words">{successMessage}</span>
        </div>
      )}

      <form onSubmit={controller.handleSubmit} noValidate className="space-y-5">
        <label
          htmlFor="portal-magic-link-enabled"
          data-testid="portal-magic-link-label"
          className="flex items-start gap-3 rounded-md border border-input p-3 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
        >
          <input
            id="portal-magic-link-enabled"
            type="checkbox"
            data-testid="portal-magic-link-checkbox"
            checked={formData.magicLinkEnabledDefault}
            onChange={controller.handleMagicLinkChange}
            className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <span className="text-sm font-medium text-foreground block">
            {t('accessDefaults.magicLinkLabel')}
            <span className="block text-xs font-normal text-muted-foreground mt-0.5">
              {t('accessDefaults.magicLinkHelp')}
            </span>
          </span>
        </label>

        <div className="max-w-sm">
          <label
            htmlFor="portal-expiry-days-input"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t('accessDefaults.expiryDaysLabel')}
          </label>
          <input
            id="portal-expiry-days-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            data-testid="portal-expiry-days-input"
            value={formData.defaultExpiryDays}
            onChange={controller.handleExpiryDaysChange}
            placeholder={t('accessDefaults.expiryDaysPlaceholder')}
            aria-invalid={Boolean(errors.defaultExpiryDays)}
            aria-describedby={
              errors.defaultExpiryDays ? 'portal-expiry-days-error' : 'portal-expiry-days-help'
            }
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
          />
          {errors.defaultExpiryDays ? (
            <p
              id="portal-expiry-days-error"
              role="alert"
              data-testid="portal-expiry-days-error"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {errors.defaultExpiryDays}
            </p>
          ) : (
            <p id="portal-expiry-days-help" className="text-xs text-muted-foreground mt-1">
              {t('accessDefaults.expiryDaysHelp')}
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3 pt-4 border-t">
          <Button
            type="submit"
            data-testid="portal-access-save-btn"
            disabled={isSaving}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
          >
            {isSaving ? t('accessDefaults.savingButton') : t('accessDefaults.saveButton')}
          </Button>
        </div>
      </form>
    </section>
  );
}
