import type * as React from 'react';
import {
  PORTAL_FOREGROUND_DARK,
  PORTAL_FOREGROUND_LIGHT,
  PORTAL_WELCOME_MAX_LENGTH,
  computeContrastRatio,
  isValidHexColor,
  normalizeHexColor,
  safeResolvePortalBrandAccent,
  type PortalBrandingForegroundHex,
} from '@/lib/portal/branding';
import type { PortalBrandingActionResult } from '@/server/portal/branding-actions';
import type {
  PortalBrandingSettings,
  SavePortalBrandingInput,
} from '@/server/portal/branding-service';

export type TranslationFunction = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export const PORTAL_LOGO_ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const PORTAL_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const PORTAL_DEFAULT_PICKER_HEX = '#1D4ED8';
export { PORTAL_WELCOME_MAX_LENGTH };

export interface PortalBrandingFormData {
  brandAccentHex: string;
  welcomeEn: string;
  welcomeDe: string;
}

export interface PortalBrandingFormErrors {
  brandAccentHex?: string;
  welcomeEn?: string;
  welcomeDe?: string;
}

export interface PortalAccessDefaultsFormData {
  magicLinkEnabledDefault: boolean;
  defaultExpiryDays: string;
}

export interface PortalAccessDefaultsFormErrors {
  defaultExpiryDays?: string;
}

export type AccentContrastStatus = 'unset' | 'pass' | 'fail' | 'invalid';

export interface AccentContrastBadgeState {
  status: AccentContrastStatus;
  accentHex: string | null;
  foregroundHex: PortalBrandingForegroundHex | null;
  contrastRatio: number | null;
  darkAccentHex: string | null;
  darkSurfaceHex: string | null;
}

export interface PortalPreviewStyles {
  lightButtonBg: string;
  lightButtonFg: string;
  lightAccentText: string;
  darkButtonBg: string;
  darkButtonFg: string;
  darkAccentText: string;
}

const RASTER_EXTENSION_REGEX = /\.(png|jpe?g|webp)$/i;
const SVG_EXTENSION_REGEX = /\.svg$/i;

const PORTAL_ERROR_CODE_KEY_MAP = new Map<string, string>([
  ['UNSUPPORTED_FILE_TYPE', 'errors.UNSUPPORTED_FILE_TYPE'],
  ['UNSUPPORTED_UPLOAD_TYPE', 'errors.UNSUPPORTED_FILE_TYPE'],
  ['MALFORMED_UPLOAD', 'errors.MALFORMED_UPLOAD'],
  ['FILE_TOO_LARGE', 'errors.FILE_TOO_LARGE'],
  ['LOW_CONTRAST', 'errors.INSUFFICIENT_CONTRAST'],
  ['INSUFFICIENT_CONTRAST', 'errors.INSUFFICIENT_CONTRAST'],
  ['INVALID_HEX_COLOR', 'errors.INVALID_HEX_COLOR'],
  ['WELCOME_COPY_TOO_LONG', 'errors.WELCOME_COPY_TOO_LONG'],
  ['VALIDATION_FAILED', 'errors.VALIDATION_FAILED'],
  ['UNAUTHENTICATED', 'errors.UNAUTHENTICATED'],
  ['FORBIDDEN', 'errors.FORBIDDEN'],
  ['INTERNAL_ERROR', 'errors.INTERNAL_ERROR'],
]);

/**
 * Maps server action error codes to localized `settings.portal.*` translation keys.
 */
export function mapPortalErrorCodeToKey(code: string | undefined): string {
  if (!code) {
    return 'errors.INTERNAL_ERROR';
  }
  return PORTAL_ERROR_CODE_KEY_MAP.get(code) ?? 'errors.INTERNAL_ERROR';
}

/**
 * Evaluates live WCAG 2.2 AA contrast ratio state (`>= 4.5:1`) for a `#RRGGBB` input string.
 */
export function evaluateAccentContrastBadge(hexInput: string): AccentContrastBadgeState {
  const trimmed = hexInput.trim();
  if (trimmed === '') {
    return {
      status: 'unset',
      accentHex: null,
      foregroundHex: null,
      contrastRatio: null,
      darkAccentHex: null,
      darkSurfaceHex: null,
    };
  }

  if (!isValidHexColor(trimmed)) {
    return {
      status: 'invalid',
      accentHex: null,
      foregroundHex: null,
      contrastRatio: null,
      darkAccentHex: null,
      darkSurfaceHex: null,
    };
  }

  const normalized = normalizeHexColor(trimmed);
  const resolved = safeResolvePortalBrandAccent(normalized);
  if (resolved.ok) {
    return {
      status: 'pass',
      accentHex: resolved.value.accentHex,
      foregroundHex: resolved.value.foregroundHex,
      contrastRatio: Number(resolved.value.contrastRatio.toFixed(2)),
      darkAccentHex: resolved.value.darkAccentHex,
      darkSurfaceHex: resolved.value.darkSurfaceHex,
    };
  }

  const whiteContrast = computeContrastRatio(normalized, PORTAL_FOREGROUND_LIGHT);
  const darkContrast = computeContrastRatio(normalized, PORTAL_FOREGROUND_DARK);
  const bestRatio = Math.max(whiteContrast, darkContrast);

  return {
    status: 'fail',
    accentHex: normalized,
    foregroundHex: whiteContrast >= darkContrast ? PORTAL_FOREGROUND_LIGHT : PORTAL_FOREGROUND_DARK,
    contrastRatio: Number(bestRatio.toFixed(2)),
    darkAccentHex: null,
    darkSurfaceHex: null,
  };
}

/**
 * Computes WCAG 2.2 AA safe light and dark preview surface colors.
 * Falls back to neutral high-contrast colors if input is unset or invalid/low-contrast.
 */
export function buildPortalPreviewStyles(hexInput: string | null): PortalPreviewStyles {
  const badge = evaluateAccentContrastBadge(hexInput ?? '');
  if (
    badge.status === 'pass' &&
    badge.accentHex &&
    badge.foregroundHex &&
    badge.darkSurfaceHex &&
    badge.darkAccentHex
  ) {
    return {
      lightButtonBg: badge.accentHex,
      lightButtonFg: badge.foregroundHex,
      lightAccentText: badge.accentHex,
      darkButtonBg: badge.darkSurfaceHex,
      darkButtonFg: PORTAL_FOREGROUND_LIGHT,
      darkAccentText: badge.darkAccentHex,
    };
  }

  return {
    lightButtonBg: '#18181B',
    lightButtonFg: '#FFFFFF',
    lightAccentText: '#18181B',
    darkButtonBg: '#FAFAFA',
    darkButtonFg: '#09090B',
    darkAccentText: '#FAFAFA',
  };
}

/**
 * Returns a valid `#RRGGBB` value for `<input type="color">` controls.
 */
export function resolveColorPickerHex(hexInput: string): string {
  const trimmed = hexInput.trim();
  if (isValidHexColor(trimmed)) {
    return normalizeHexColor(trimmed);
  }
  return PORTAL_DEFAULT_PICKER_HEX;
}

/**
 * Client-side pre-validation for studio logo uploads (`PNG`, `JPEG`, `WebP`, `<= 2 MiB`).
 * Explicitly blocks SVG files by MIME type and filename extension before upload.
 */
export function validatePortalLogoFile(
  file: { type?: string; size?: number; name?: string },
  t: TranslationFunction,
): string | null {
  const fileName = (file.name ?? '').trim();
  const mimeType = (file.type ?? '').trim().toLowerCase();

  if (SVG_EXTENSION_REGEX.test(fileName) || mimeType.includes('svg')) {
    return t('branding.validation.logoUnsupportedType');
  }

  if (mimeType !== '') {
    if (!(PORTAL_LOGO_ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType)) {
      return t('branding.validation.logoUnsupportedType');
    }
  } else if (!RASTER_EXTENSION_REGEX.test(fileName)) {
    return t('branding.validation.logoUnsupportedType');
  }

  const size = file.size ?? 0;
  if (size <= 0) {
    return t('branding.validation.logoEmpty');
  }
  if (size > PORTAL_LOGO_MAX_BYTES) {
    return t('branding.validation.logoTooLarge');
  }

  return null;
}

/**
 * Builds the cache-busted public logo preview URL when a logo is configured.
 */
export function buildLogoPreviewUrl(hasLogo: boolean, logoSha256: string | null): string | null {
  if (!hasLogo || !logoSha256) {
    return null;
  }
  return `/api/public/branding/logo?v=${encodeURIComponent(logoSha256)}`;
}

/**
 * Formats file byte size into a compact human-readable label.
 */
export function formatBytesLabel(bytes: number | null): string {
  if (bytes === null || bytes < 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Initializes branding form state from persisted `PortalBrandingSettings`.
 */
export function initialBrandingFormData(settings: PortalBrandingSettings): PortalBrandingFormData {
  return {
    brandAccentHex: settings.brandAccentHex ?? '',
    welcomeEn: settings.welcomeEn ?? '',
    welcomeDe: settings.welcomeDe ?? '',
  };
}

/**
 * Validates branding form inputs (WCAG AA contrast + welcome copy length caps).
 */
export function validateBrandingForm(
  form: PortalBrandingFormData,
  t: TranslationFunction,
): PortalBrandingFormErrors {
  const errors: PortalBrandingFormErrors = {};
  const contrast = evaluateAccentContrastBadge(form.brandAccentHex);

  if (contrast.status === 'invalid') {
    errors.brandAccentHex = t('branding.validation.invalidHex');
  } else if (contrast.status === 'fail' && contrast.contrastRatio !== null) {
    errors.brandAccentHex = t('branding.validation.lowContrast', {
      ratio: contrast.contrastRatio.toFixed(2),
    });
  }

  if (form.welcomeEn.trim().length > PORTAL_WELCOME_MAX_LENGTH) {
    errors.welcomeEn = t('branding.validation.welcomeEnTooLong');
  }

  if (form.welcomeDe.trim().length > PORTAL_WELCOME_MAX_LENGTH) {
    errors.welcomeDe = t('branding.validation.welcomeDeTooLong');
  }

  return errors;
}

/**
 * Builds the strict `savePortalBrandingAction` payload for `PortalBrandingCard`.
 * Omits access default fields so server persistence leaves them untouched.
 */
export function buildSaveBrandingPayload(form: PortalBrandingFormData): SavePortalBrandingInput {
  const trimmedHex = form.brandAccentHex.trim();
  const trimmedEn = form.welcomeEn.trim();
  const trimmedDe = form.welcomeDe.trim();

  return {
    brandAccentHex: trimmedHex === '' ? null : normalizeHexColor(trimmedHex),
    welcomeEn: trimmedEn === '' ? null : trimmedEn,
    welcomeDe: trimmedDe === '' ? null : trimmedDe,
  };
}

/**
 * Initializes access defaults form state from persisted `PortalBrandingSettings`.
 */
export function initialAccessDefaultsFormData(
  settings: PortalBrandingSettings,
): PortalAccessDefaultsFormData {
  return {
    magicLinkEnabledDefault: settings.magicLinkEnabledDefault,
    defaultExpiryDays:
      settings.defaultExpiryDays === null ? '' : String(settings.defaultExpiryDays),
  };
}

/**
 * Validates access defaults inputs (`defaultExpiryDays` blank or integer `1..365`).
 */
export function validateAccessDefaultsForm(
  form: PortalAccessDefaultsFormData,
  t: TranslationFunction,
): PortalAccessDefaultsFormErrors {
  const errors: PortalAccessDefaultsFormErrors = {};
  const trimmed = form.defaultExpiryDays.trim();

  if (trimmed !== '') {
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      errors.defaultExpiryDays = t('accessDefaults.validation.expiryDaysInvalid');
    }
  }

  return errors;
}

/**
 * Builds the strict `savePortalBrandingAction` payload for `PortalAccessDefaultsCard`.
 * Omits branding fields so server persistence leaves logo/accent/welcome copy untouched.
 */
export function buildSaveAccessDefaultsPayload(
  form: PortalAccessDefaultsFormData,
): SavePortalBrandingInput {
  const trimmed = form.defaultExpiryDays.trim();
  return {
    magicLinkEnabledDefault: form.magicLinkEnabledDefault,
    defaultExpiryDays: trimmed === '' ? null : Number(trimmed),
  };
}

function omitBrandingFieldError(
  prev: PortalBrandingFormErrors,
  field: keyof PortalBrandingFormErrors,
): PortalBrandingFormErrors {
  const entries = Object.entries(prev).filter(([k, v]) => k !== field && v !== undefined);
  return Object.fromEntries(entries);
}

export interface PortalBrandingControllerDeps {
  initialSettings?: PortalBrandingSettings;
  formData: PortalBrandingFormData;
  setSettings?: (next: PortalBrandingSettings) => void;
  setSettingsOverride?: React.Dispatch<
    React.SetStateAction<{ data: PortalBrandingSettings; basedOn: PortalBrandingSettings } | null>
  >;
  setFormData: React.Dispatch<React.SetStateAction<PortalBrandingFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<PortalBrandingFormErrors>>;
  setLogoError: React.Dispatch<React.SetStateAction<string | null>>;
  setServerError: React.Dispatch<React.SetStateAction<string | null>>;
  setSuccessMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setIsSaving: React.Dispatch<React.SetStateAction<boolean>>;
  setIsLogoBusy: React.Dispatch<React.SetStateAction<boolean>>;
  uploadAction: (formData: FormData) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  removeAction: () => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  saveAction: (
    input: SavePortalBrandingInput,
  ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  router: { refresh: () => void };
  t: TranslationFunction;
}

/**
 * Pure controller factory for `PortalBrandingCard` event handlers.
 */
export function createPortalBrandingController(deps: PortalBrandingControllerDeps) {
  const applyUpdatedSettings = (next: PortalBrandingSettings) => {
    if (deps.setSettings) {
      deps.setSettings(next);
    } else if (deps.setSettingsOverride && deps.initialSettings) {
      deps.setSettingsOverride({ data: next, basedOn: deps.initialSettings });
    }
  };

  const handleAccentHexChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, brandAccentHex: value }));
    deps.setErrors((prev) => omitBrandingFieldError(prev, 'brandAccentHex'));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleColorPickerChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.toUpperCase();
    deps.setFormData((prev) => ({ ...prev, brandAccentHex: value }));
    deps.setErrors((prev) => omitBrandingFieldError(prev, 'brandAccentHex'));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleClearAccent = () => {
    deps.setFormData((prev) => ({ ...prev, brandAccentHex: '' }));
    deps.setErrors((prev) => omitBrandingFieldError(prev, 'brandAccentHex'));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleWelcomeEnChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, welcomeEn: value }));
    deps.setErrors((prev) => omitBrandingFieldError(prev, 'welcomeEn'));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleWelcomeDeChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, welcomeDe: value }));
    deps.setErrors((prev) => omitBrandingFieldError(prev, 'welcomeDe'));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const uploadLogoFile = async (file: File) => {
    deps.setLogoError(null);
    deps.setServerError(null);
    deps.setSuccessMessage(null);

    const validationError = validatePortalLogoFile(file, deps.t);
    if (validationError) {
      deps.setLogoError(validationError);
      return;
    }

    deps.setIsLogoBusy(true);
    try {
      const fd = new FormData();
      fd.set('file', file);
      const res = await deps.uploadAction(fd);
      if (res.success) {
        applyUpdatedSettings(res.data);
        deps.setSuccessMessage(deps.t('branding.logo.uploadedSuccess'));
        deps.router.refresh();
      } else {
        deps.setLogoError(deps.t(mapPortalErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setLogoError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsLogoBusy(false);
    }
  };

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) {
      return;
    }
    void uploadLogoFile(file);
  };

  const removeLogo = async () => {
    deps.setLogoError(null);
    deps.setServerError(null);
    deps.setSuccessMessage(null);
    deps.setIsLogoBusy(true);
    try {
      const res = await deps.removeAction();
      if (res.success) {
        applyUpdatedSettings(res.data);
        deps.setSuccessMessage(deps.t('branding.logo.removedSuccess'));
        deps.router.refresh();
      } else {
        deps.setServerError(deps.t(mapPortalErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setServerError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsLogoBusy(false);
    }
  };

  const handleRemoveLogo = () => {
    void removeLogo();
  };

  const submitForm = async () => {
    deps.setServerError(null);
    deps.setSuccessMessage(null);

    const validationErrors = validateBrandingForm(deps.formData, deps.t);
    if (Object.keys(validationErrors).length > 0) {
      deps.setErrors(validationErrors);
      return;
    }

    deps.setErrors({});
    deps.setIsSaving(true);
    try {
      const payload = buildSaveBrandingPayload(deps.formData);
      const res = await deps.saveAction(payload);
      if (res.success) {
        applyUpdatedSettings(res.data);
        deps.setFormData(initialBrandingFormData(res.data));
        deps.setSuccessMessage(deps.t('branding.savedSuccess'));
        deps.router.refresh();
      } else {
        deps.setServerError(deps.t(mapPortalErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setServerError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsSaving(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitForm();
  };

  return {
    handleAccentHexChange,
    handleColorPickerChange,
    handleClearAccent,
    handleWelcomeEnChange,
    handleWelcomeDeChange,
    uploadLogoFile,
    handleLogoFileChange,
    removeLogo,
    handleRemoveLogo,
    submitForm,
    handleSubmit,
  };
}

export interface PortalAccessDefaultsControllerDeps {
  initialSettings?: PortalBrandingSettings;
  formData: PortalAccessDefaultsFormData;
  setSettings?: (next: PortalBrandingSettings) => void;
  setSettingsOverride?: React.Dispatch<
    React.SetStateAction<{ data: PortalBrandingSettings; basedOn: PortalBrandingSettings } | null>
  >;
  setFormData: React.Dispatch<React.SetStateAction<PortalAccessDefaultsFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<PortalAccessDefaultsFormErrors>>;
  setServerError: React.Dispatch<React.SetStateAction<string | null>>;
  setSuccessMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setIsSaving: React.Dispatch<React.SetStateAction<boolean>>;
  saveAction: (
    input: SavePortalBrandingInput,
  ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>;
  router: { refresh: () => void };
  t: TranslationFunction;
}

/**
 * Pure controller factory for `PortalAccessDefaultsCard` event handlers.
 */
export function createPortalAccessDefaultsController(deps: PortalAccessDefaultsControllerDeps) {
  const applyUpdatedSettings = (next: PortalBrandingSettings) => {
    if (deps.setSettings) {
      deps.setSettings(next);
    } else if (deps.setSettingsOverride && deps.initialSettings) {
      deps.setSettingsOverride({ data: next, basedOn: deps.initialSettings });
    }
  };

  const handleMagicLinkChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({ ...prev, magicLinkEnabledDefault: checked }));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleExpiryDaysChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, defaultExpiryDays: value }));
    deps.setErrors({});
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const submitForm = async () => {
    deps.setServerError(null);
    deps.setSuccessMessage(null);

    const validationErrors = validateAccessDefaultsForm(deps.formData, deps.t);
    if (Object.keys(validationErrors).length > 0) {
      deps.setErrors(validationErrors);
      return;
    }

    deps.setErrors({});
    deps.setIsSaving(true);
    try {
      const payload = buildSaveAccessDefaultsPayload(deps.formData);
      const res = await deps.saveAction(payload);
      if (res.success) {
        applyUpdatedSettings(res.data);
        deps.setFormData(initialAccessDefaultsFormData(res.data));
        deps.setSuccessMessage(deps.t('accessDefaults.savedSuccess'));
        deps.router.refresh();
      } else {
        deps.setServerError(deps.t(mapPortalErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setServerError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsSaving(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitForm();
  };

  return {
    handleMagicLinkChange,
    handleExpiryDaysChange,
    submitForm,
    handleSubmit,
  };
}
