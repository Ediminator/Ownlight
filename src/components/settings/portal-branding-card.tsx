'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  AlertTriangle,
  CheckCircle2,
  Image as ImageIcon,
  Palette,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  removePortalLogoAction,
  savePortalBrandingAction,
  uploadPortalLogoAction,
  type PortalBrandingActionResult,
} from '@/server/portal/branding-actions';
import type {
  PortalBrandingSettings,
  SavePortalBrandingInput,
} from '@/server/portal/branding-service';
import {
  PORTAL_WELCOME_MAX_LENGTH,
  buildLogoPreviewUrl,
  buildPortalPreviewStyles,
  createPortalBrandingController,
  evaluateAccentContrastBadge,
  formatBytesLabel,
  initialBrandingFormData,
  resolveColorPickerHex,
  type PortalBrandingFormErrors,
} from './portal-branding-helpers';

export interface PortalBrandingCardProps {
  initialSettings: PortalBrandingSettings;
  locale: 'en' | 'de';
  initialLogoError?: string | null;
  initialServerError?: string | null;
  initialSuccessMessage?: string | null;
  initialErrors?: PortalBrandingFormErrors;
  uploadAction?: (
    formData: FormData,
  ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  removeAction?: () => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  saveAction?: (
    input: SavePortalBrandingInput,
  ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
}

export function PortalBrandingCard({
  initialSettings,
  locale,
  initialLogoError = null,
  initialServerError = null,
  initialSuccessMessage = null,
  initialErrors = {},
  uploadAction = uploadPortalLogoAction,
  removeAction = removePortalLogoAction,
  saveAction = savePortalBrandingAction,
}: PortalBrandingCardProps) {
  const t = useTranslations('settings.portal');
  const router = useRouter();

  const [settingsOverride, setSettingsOverride] = React.useState<{
    data: PortalBrandingSettings;
    basedOn: PortalBrandingSettings;
  } | null>(null);
  const settings =
    settingsOverride?.basedOn === initialSettings ? settingsOverride.data : initialSettings;

  const [formData, setFormData] = React.useState(() => initialBrandingFormData(initialSettings));
  const [errors, setErrors] = React.useState<PortalBrandingFormErrors>(initialErrors);
  const [logoError, setLogoError] = React.useState<string | null>(initialLogoError);
  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(initialSuccessMessage);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isLogoBusy, setIsLogoBusy] = React.useState(false);

  const controller = createPortalBrandingController({
    initialSettings,
    formData,
    setSettingsOverride,
    setFormData,
    setErrors,
    setLogoError,
    setServerError,
    setSuccessMessage,
    setIsSaving,
    setIsLogoBusy,
    uploadAction,
    removeAction,
    saveAction,
    router,
    t,
  });

  const contrastBadge = evaluateAccentContrastBadge(formData.brandAccentHex);
  const previewStyles = buildPortalPreviewStyles(formData.brandAccentHex);
  const colorPickerValue = resolveColorPickerHex(formData.brandAccentHex);
  const logoPreviewUrl = buildLogoPreviewUrl(settings.hasLogo, settings.logoSha256);
  const studioDisplayName = settings.studioName.trim() || t('branding.preview.defaultStudioName');
  const activeWelcomePreview =
    locale === 'de'
      ? formData.welcomeDe.trim() ||
        formData.welcomeEn.trim() ||
        t('branding.preview.welcomeFallback')
      : formData.welcomeEn.trim() ||
        formData.welcomeDe.trim() ||
        t('branding.preview.welcomeFallback');

  const enOverLimit = formData.welcomeEn.trim().length > PORTAL_WELCOME_MAX_LENGTH;
  const deOverLimit = formData.welcomeDe.trim().length > PORTAL_WELCOME_MAX_LENGTH;

  return (
    <section
      data-testid="portal-branding-card"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-6 min-w-0 max-w-full"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Palette className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            {t('branding.title')}
          </h2>
        </div>
        <p className="text-sm text-muted-foreground">{t('branding.description')}</p>
      </div>

      {serverError && (
        <div
          role="alert"
          data-testid="portal-branding-error-banner"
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
          data-testid="portal-branding-success-banner"
          className="flex items-start gap-2.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span className="break-words">{successMessage}</span>
        </div>
      )}

      {/* Raster-Only Studio Logo Section */}
      <div className="space-y-3 rounded-lg border p-4 bg-muted/20">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {t('branding.logo.sectionTitle')}
          </h3>
          <p id="portal-logo-help" className="text-xs text-muted-foreground">
            {t('branding.logo.help')}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="h-16 w-28 rounded-md border bg-background flex items-center justify-center overflow-hidden shrink-0 p-1.5">
            {logoPreviewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- sandboxed dynamic /api/public/branding/logo preview
              <img
                src={logoPreviewUrl}
                alt={t('branding.logo.previewAlt', { studioName: studioDisplayName })}
                data-testid="portal-logo-preview-img"
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div
                data-testid="portal-logo-placeholder"
                className="flex flex-col items-center justify-center text-muted-foreground"
              >
                <ImageIcon className="h-5 w-5" aria-hidden="true" />
              </div>
            )}
          </div>

          <div className="space-y-2 min-w-0 flex-1">
            {settings.hasLogo && settings.logoMimeType ? (
              <p className="text-xs text-muted-foreground" data-testid="portal-logo-meta">
                {t('branding.logo.uploadedMeta', {
                  mimeType: settings.logoMimeType,
                  size: formatBytesLabel(settings.logoByteSize),
                })}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('branding.logo.noLogoPlaceholder')}
              </p>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                id="portal-logo-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                data-testid="portal-logo-input"
                disabled={isLogoBusy || isSaving}
                onChange={controller.handleLogoFileChange}
                aria-invalid={Boolean(logoError)}
                aria-describedby={
                  logoError ? 'portal-logo-error portal-logo-help' : 'portal-logo-help'
                }
                className="peer sr-only"
              />
              <label
                htmlFor="portal-logo-input"
                data-testid="portal-logo-upload-label"
                className={`inline-flex items-center justify-center gap-2 rounded-md bg-primary text-primary-foreground px-4 py-2 text-sm font-medium shadow-sm transition-colors hover:bg-primary/90 min-h-[40px] w-full sm:w-auto peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 ${
                  isLogoBusy || isSaving ? 'pointer-events-none opacity-50' : 'cursor-pointer'
                }`}
              >
                <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {isLogoBusy
                    ? t('branding.logo.uploadingButton')
                    : t('branding.logo.uploadButton')}
                </span>
              </label>

              {settings.hasLogo && (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="portal-logo-remove-btn"
                  onClick={controller.handleRemoveLogo}
                  disabled={isLogoBusy || isSaving}
                  className="w-full sm:w-auto min-h-[40px] gap-2 text-red-600 dark:text-red-400 border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isLogoBusy
                      ? t('branding.logo.removingButton')
                      : t('branding.logo.removeButton')}
                  </span>
                </Button>
              )}
            </div>

            {logoError && (
              <p
                id="portal-logo-error"
                role="alert"
                data-testid="portal-logo-error"
                className="text-xs text-red-600 dark:text-red-400"
              >
                {logoError}
              </p>
            )}
          </div>
        </div>
      </div>

      <form onSubmit={controller.handleSubmit} noValidate className="space-y-6">
        {/* Accent Color & Contrast Check */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {t('branding.accent.sectionTitle')}
            </h3>

            <span
              data-testid="portal-accent-contrast-badge"
              className={
                contrastBadge.status === 'pass'
                  ? 'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 self-start sm:self-center'
                  : contrastBadge.status === 'fail' || contrastBadge.status === 'invalid'
                    ? 'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/20 self-start sm:self-center'
                    : 'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold bg-muted text-foreground border border-border self-start sm:self-center'
              }
            >
              {contrastBadge.status === 'pass' && contrastBadge.contrastRatio !== null
                ? t('branding.accent.contrastPass', {
                    ratio: contrastBadge.contrastRatio.toFixed(2),
                  })
                : contrastBadge.status === 'fail' && contrastBadge.contrastRatio !== null
                  ? t('branding.accent.contrastFail', {
                      ratio: contrastBadge.contrastRatio.toFixed(2),
                    })
                  : contrastBadge.status === 'invalid'
                    ? t('branding.accent.contrastInvalid')
                    : t('branding.accent.contrastUnset')}
            </span>
          </div>

          <div>
            <label
              htmlFor="portal-accent-hex-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('branding.accent.hexLabel')}
            </label>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <input
                  id="portal-accent-color-picker"
                  type="color"
                  data-testid="portal-accent-color-picker"
                  aria-label={t('branding.accent.pickerAriaLabel')}
                  value={colorPickerValue}
                  onChange={controller.handleColorPickerChange}
                  disabled={isSaving}
                  className="h-10 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <input
                  id="portal-accent-hex-input"
                  type="text"
                  data-testid="portal-accent-hex-input"
                  value={formData.brandAccentHex}
                  onChange={controller.handleAccentHexChange}
                  placeholder={t('branding.accent.hexPlaceholder')}
                  maxLength={7}
                  aria-invalid={Boolean(errors.brandAccentHex)}
                  aria-describedby={
                    errors.brandAccentHex ? 'portal-accent-hex-error' : 'portal-accent-hex-help'
                  }
                  className="flex-1 min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                />
              </div>

              {formData.brandAccentHex.trim() !== '' && (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="portal-accent-clear-btn"
                  onClick={controller.handleClearAccent}
                  disabled={isSaving}
                  className="w-full sm:w-auto min-h-[40px]"
                >
                  {t('branding.accent.clearButton')}
                </Button>
              )}
            </div>

            {errors.brandAccentHex ? (
              <p
                id="portal-accent-hex-error"
                role="alert"
                data-testid="portal-accent-hex-error"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.brandAccentHex}
              </p>
            ) : (
              <p id="portal-accent-hex-help" className="text-xs text-muted-foreground mt-1">
                {t('branding.accent.hexHelp')}
              </p>
            )}
          </div>
        </div>

        {/* Live Light & Dark Header Preview */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">
            {t('branding.preview.sectionTitle')}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Light Surface Preview */}
            <div
              data-testid="portal-preview-light"
              className="rounded-lg border border-zinc-200 bg-white text-zinc-950 p-4 space-y-3"
            >
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-600 block">
                {t('branding.preview.lightTitle')}
              </span>
              <div className="flex items-center gap-2.5">
                {logoPreviewUrl && (
                  // eslint-disable-next-line @next/next/no-img-element -- decorative preview thumbnail alongside studio name
                  <img
                    src={logoPreviewUrl}
                    alt=""
                    aria-hidden="true"
                    className="h-7 w-auto max-w-[72px] object-contain shrink-0"
                  />
                )}
                <span className="text-sm font-semibold text-zinc-950 truncate">
                  {studioDisplayName}
                </span>
              </div>
              <p className="text-xs text-zinc-600 line-clamp-2">{activeWelcomePreview}</p>
              <span
                className="inline-flex items-center rounded-md px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: previewStyles.lightButtonBg,
                  color: previewStyles.lightButtonFg,
                }}
              >
                {t('branding.preview.ctaLabel')}
              </span>
            </div>

            {/* Dark Surface Preview */}
            <div
              data-testid="portal-preview-dark"
              className="rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-50 p-4 space-y-3"
            >
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-400 block">
                {t('branding.preview.darkTitle')}
              </span>
              <div className="flex items-center gap-2.5">
                {logoPreviewUrl && (
                  // eslint-disable-next-line @next/next/no-img-element -- decorative preview thumbnail alongside studio name
                  <img
                    src={logoPreviewUrl}
                    alt=""
                    aria-hidden="true"
                    className="h-7 w-auto max-w-[72px] object-contain shrink-0"
                  />
                )}
                <span className="text-sm font-semibold text-zinc-50 truncate">
                  {studioDisplayName}
                </span>
              </div>
              <p className="text-xs text-zinc-400 line-clamp-2">{activeWelcomePreview}</p>
              <span
                className="inline-flex items-center rounded-md px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: previewStyles.darkButtonBg,
                  color: previewStyles.darkButtonFg,
                }}
              >
                {t('branding.preview.ctaLabel')}
              </span>
            </div>
          </div>
        </div>

        {/* Bilingual Welcome Copy */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-foreground">
            {t('branding.welcome.sectionTitle')}
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor="portal-welcome-en"
                  className="block text-sm font-medium text-foreground"
                >
                  {t('branding.welcome.enLabel')}
                </label>
                <span
                  data-testid="portal-welcome-en-counter"
                  className={`text-xs font-mono ${
                    enOverLimit ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                  }`}
                >
                  {t('branding.welcome.counter', {
                    count: formData.welcomeEn.length,
                    max: PORTAL_WELCOME_MAX_LENGTH,
                  })}
                </span>
              </div>
              <textarea
                id="portal-welcome-en"
                data-testid="portal-welcome-en-input"
                rows={3}
                value={formData.welcomeEn}
                onChange={controller.handleWelcomeEnChange}
                placeholder={t('branding.welcome.enPlaceholder')}
                aria-invalid={Boolean(errors.welcomeEn)}
                aria-describedby={errors.welcomeEn ? 'portal-welcome-en-error' : undefined}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {errors.welcomeEn && (
                <p
                  id="portal-welcome-en-error"
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {errors.welcomeEn}
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor="portal-welcome-de"
                  className="block text-sm font-medium text-foreground"
                >
                  {t('branding.welcome.deLabel')}
                </label>
                <span
                  data-testid="portal-welcome-de-counter"
                  className={`text-xs font-mono ${
                    deOverLimit ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                  }`}
                >
                  {t('branding.welcome.counter', {
                    count: formData.welcomeDe.length,
                    max: PORTAL_WELCOME_MAX_LENGTH,
                  })}
                </span>
              </div>
              <textarea
                id="portal-welcome-de"
                data-testid="portal-welcome-de-input"
                rows={3}
                value={formData.welcomeDe}
                onChange={controller.handleWelcomeDeChange}
                placeholder={t('branding.welcome.dePlaceholder')}
                aria-invalid={Boolean(errors.welcomeDe)}
                aria-describedby={errors.welcomeDe ? 'portal-welcome-de-error' : undefined}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {errors.welcomeDe && (
                <p
                  id="portal-welcome-de-error"
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {errors.welcomeDe}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Save Branding Footer */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3 pt-4 border-t">
          <Button
            type="submit"
            data-testid="portal-branding-save-btn"
            disabled={isSaving || isLogoBusy}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
          >
            {isSaving ? t('branding.savingButton') : t('branding.saveButton')}
          </Button>
        </div>
      </form>
    </section>
  );
}
