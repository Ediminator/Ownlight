import { describe, it, expect, vi } from 'vitest';
import type * as React from 'react';
import type { PortalBrandingActionResult } from '@/server/portal/branding-actions';
import type {
  PortalBrandingSettings,
  SavePortalBrandingInput,
} from '@/server/portal/branding-service';
import {
  PORTAL_DEFAULT_PICKER_HEX,
  PORTAL_LOGO_MAX_BYTES,
  buildLogoPreviewUrl,
  buildPortalPreviewStyles,
  buildSaveAccessDefaultsPayload,
  buildSaveBrandingPayload,
  createPortalAccessDefaultsController,
  createPortalBrandingController,
  evaluateAccentContrastBadge,
  formatBytesLabel,
  initialAccessDefaultsFormData,
  initialBrandingFormData,
  mapPortalErrorCodeToKey,
  resolveColorPickerHex,
  validateAccessDefaultsForm,
  validateBrandingForm,
  validatePortalLogoFile,
  type PortalAccessDefaultsFormData,
  type PortalAccessDefaultsFormErrors,
  type PortalBrandingFormData,
  type PortalBrandingFormErrors,
} from '@/components/settings/portal-branding-helpers';

const baseSettings: PortalBrandingSettings = {
  id: '018f0000-0000-7000-8000-000000000001',
  studioName: 'Ownlight Photo Studio',
  hasLogo: false,
  logoStorageKey: null,
  logoSha256: null,
  logoMimeType: null,
  logoByteSize: null,
  brandAccentHex: null,
  accentFgHex: null,
  darkAccentHex: null,
  darkAccentFgHex: null,
  welcomeEn: null,
  welcomeDe: null,
  magicLinkEnabledDefault: true,
  defaultExpiryDays: null,
  updatedAt: new Date('2026-11-01T10:00:00Z'),
};

const configuredSettings: PortalBrandingSettings = {
  ...baseSettings,
  hasLogo: true,
  logoStorageKey: 'branding/studio-logo-018f.png',
  logoSha256: 'a'.repeat(64),
  logoMimeType: 'image/png',
  logoByteSize: 15_360,
  brandAccentHex: '#1D4ED8',
  accentFgHex: '#FFFFFF',
  darkAccentHex: '#60A5FA',
  darkAccentFgHex: '#09090B',
  welcomeEn: 'Welcome to your gallery hub.',
  welcomeDe: 'Willkommen in Ihrem Kundenportal.',
  magicLinkEnabledDefault: false,
  defaultExpiryDays: 90,
};

function makeInputChangeEvent(value: string, checked = false): React.ChangeEvent<HTMLInputElement> {
  return {
    target: { value, checked },
    currentTarget: { value, checked },
  } as unknown as React.ChangeEvent<HTMLInputElement>;
}

function makeTextareaChangeEvent(value: string): React.ChangeEvent<HTMLTextAreaElement> {
  return {
    target: { value },
    currentTarget: { value },
  } as unknown as React.ChangeEvent<HTMLTextAreaElement>;
}

function makeFileChangeEvent(file: File | null): React.ChangeEvent<HTMLInputElement> {
  return {
    target: {
      value: file ? `C:\\fakepath\\${file.name}` : '',
      files: file ? [file] : [],
    },
    currentTarget: {
      value: file ? `C:\\fakepath\\${file.name}` : '',
      files: file ? [file] : [],
    },
  } as unknown as React.ChangeEvent<HTMLInputElement>;
}

function makeFormSubmitEvent(): {
  event: React.SyntheticEvent<HTMLFormElement>;
  preventDefault: ReturnType<typeof vi.fn>;
} {
  const preventDefault = vi.fn();
  return {
    event: { preventDefault } as unknown as React.SyntheticEvent<HTMLFormElement>,
    preventDefault,
  };
}

describe('TASK-0111: Portal Branding Helpers Unit Tests', () => {
  it('AC-2, AC-3: evaluateAccentContrastBadge evaluates unset, valid >=4.5:1, low-contrast <4.5:1, and invalid hex values', () => {
    expect(evaluateAccentContrastBadge('')).toEqual({
      status: 'unset',
      accentHex: null,
      foregroundHex: null,
      contrastRatio: null,
      darkAccentHex: null,
      darkSurfaceHex: null,
    });

    const pass = evaluateAccentContrastBadge('#1d4ed8');
    expect(pass.status).toBe('pass');
    expect(pass.accentHex).toBe('#1D4ED8');
    expect(pass.foregroundHex).toBe('#FFFFFF');
    expect(pass.contrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(pass.darkAccentHex).toBeTruthy();
    expect(pass.darkSurfaceHex).toBeTruthy();

    const fail = evaluateAccentContrastBadge('#777777');
    expect(fail.status).toBe('fail');
    expect(fail.accentHex).toBe('#777777');
    expect(fail.contrastRatio).not.toBeNull();
    expect(fail.contrastRatio ?? 99).toBeLessThan(4.5);

    const invalid = evaluateAccentContrastBadge('not-a-hex');
    expect(invalid.status).toBe('invalid');
    expect(invalid.contrastRatio).toBeNull();
  });

  it('AC-2, AC-3: buildPortalPreviewStyles returns WCAG-safe light and dark styles for valid, invalid, and unset colors', () => {
    const valid = buildPortalPreviewStyles('#1D4ED8');
    expect(valid.lightButtonBg).toBe('#1D4ED8');
    expect(valid.lightButtonFg).toBe('#FFFFFF');
    expect(valid.darkButtonBg).toMatch(/^#[0-9A-F]{6}$/);
    expect(valid.darkAccentText).toMatch(/^#[0-9A-F]{6}$/);

    const fallback = buildPortalPreviewStyles('#777777');
    expect(fallback.lightButtonBg).toBe('#18181B');
    expect(fallback.lightButtonFg).toBe('#FFFFFF');
    expect(fallback.darkButtonBg).toBe('#FAFAFA');
    expect(fallback.darkButtonFg).toBe('#09090B');

    const unset = buildPortalPreviewStyles(null);
    expect(unset).toEqual(fallback);
  });

  it('AC-2, AC-3: validatePortalLogoFile accepts PNG/JPEG/WebP <= 2 MiB and rejects SVG, empty, unsupported, and oversized files', () => {
    const t = vi.fn((key: string) => `t:${key}`);

    expect(
      validatePortalLogoFile({ name: 'logo.png', type: 'image/png', size: 1024 }, t),
    ).toBeNull();
    expect(
      validatePortalLogoFile({ name: 'logo.jpg', type: 'image/jpeg', size: 2048 }, t),
    ).toBeNull();
    expect(
      validatePortalLogoFile({ name: 'logo.webp', type: 'image/webp', size: 4096 }, t),
    ).toBeNull();
    // Browser with empty MIME but allowed raster extension
    expect(validatePortalLogoFile({ name: 'logo.WEBP', type: '', size: 1024 }, t)).toBeNull();

    // SVG by MIME or extension must be rejected
    expect(validatePortalLogoFile({ name: 'evil.svg', type: 'image/svg+xml', size: 200 }, t)).toBe(
      't:branding.validation.logoUnsupportedType',
    );
    expect(validatePortalLogoFile({ name: 'spoofed.svg', type: 'image/png', size: 200 }, t)).toBe(
      't:branding.validation.logoUnsupportedType',
    );
    expect(validatePortalLogoFile({ name: 'unknown.svg', type: '', size: 200 }, t)).toBe(
      't:branding.validation.logoUnsupportedType',
    );

    // PDF / empty MIME with unknown ext / empty bytes / oversized
    expect(validatePortalLogoFile({ name: 'doc.pdf', type: 'application/pdf', size: 500 }, t)).toBe(
      't:branding.validation.logoUnsupportedType',
    );
    expect(validatePortalLogoFile({ name: 'raw.bin', type: '', size: 500 }, t)).toBe(
      't:branding.validation.logoUnsupportedType',
    );
    expect(validatePortalLogoFile({ name: 'empty.png', type: 'image/png', size: 0 }, t)).toBe(
      't:branding.validation.logoEmpty',
    );
    expect(
      validatePortalLogoFile(
        { name: 'huge.png', type: 'image/png', size: PORTAL_LOGO_MAX_BYTES + 1 },
        t,
      ),
    ).toBe('t:branding.validation.logoTooLarge');
  });

  it('AC-2, AC-3: buildLogoPreviewUrl, formatBytesLabel, resolveColorPickerHex, and mapPortalErrorCodeToKey work cleanly', () => {
    expect(buildLogoPreviewUrl(false, 'a'.repeat(64))).toBeNull();
    expect(buildLogoPreviewUrl(true, null)).toBeNull();
    expect(buildLogoPreviewUrl(true, 'abc123')).toBe('/api/public/branding/logo?v=abc123');

    expect(formatBytesLabel(null)).toBe('');
    expect(formatBytesLabel(512)).toBe('512 B');
    expect(formatBytesLabel(15_360)).toBe('15 KB');
    expect(formatBytesLabel(1_572_864)).toBe('1.5 MB');

    expect(resolveColorPickerHex('#1d4ed8')).toBe('#1D4ED8');
    expect(resolveColorPickerHex('invalid')).toBe(PORTAL_DEFAULT_PICKER_HEX);

    expect(mapPortalErrorCodeToKey(undefined)).toBe('errors.INTERNAL_ERROR');
    expect(mapPortalErrorCodeToKey('UNSUPPORTED_FILE_TYPE')).toBe('errors.UNSUPPORTED_FILE_TYPE');
    expect(mapPortalErrorCodeToKey('UNSUPPORTED_UPLOAD_TYPE')).toBe('errors.UNSUPPORTED_FILE_TYPE');
    expect(mapPortalErrorCodeToKey('MALFORMED_UPLOAD')).toBe('errors.MALFORMED_UPLOAD');
    expect(mapPortalErrorCodeToKey('FILE_TOO_LARGE')).toBe('errors.FILE_TOO_LARGE');
    expect(mapPortalErrorCodeToKey('LOW_CONTRAST')).toBe('errors.INSUFFICIENT_CONTRAST');
    expect(mapPortalErrorCodeToKey('INSUFFICIENT_CONTRAST')).toBe('errors.INSUFFICIENT_CONTRAST');
    expect(mapPortalErrorCodeToKey('INVALID_HEX_COLOR')).toBe('errors.INVALID_HEX_COLOR');
    expect(mapPortalErrorCodeToKey('WELCOME_COPY_TOO_LONG')).toBe('errors.WELCOME_COPY_TOO_LONG');
    expect(mapPortalErrorCodeToKey('VALIDATION_FAILED')).toBe('errors.VALIDATION_FAILED');
    expect(mapPortalErrorCodeToKey('UNAUTHENTICATED')).toBe('errors.UNAUTHENTICATED');
    expect(mapPortalErrorCodeToKey('FORBIDDEN')).toBe('errors.FORBIDDEN');
    expect(mapPortalErrorCodeToKey('UNKNOWN_CODE')).toBe('errors.INTERNAL_ERROR');
  });

  it('AC-2, AC-3, AC-4: initializers, validators, and payload builders validate branding and access defaults', () => {
    const t = vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `t:${key}:${JSON.stringify(values)}` : `t:${key}`,
    );

    expect(initialBrandingFormData(baseSettings)).toEqual({
      brandAccentHex: '',
      welcomeEn: '',
      welcomeDe: '',
    });
    expect(initialBrandingFormData(configuredSettings)).toEqual({
      brandAccentHex: '#1D4ED8',
      welcomeEn: 'Welcome to your gallery hub.',
      welcomeDe: 'Willkommen in Ihrem Kundenportal.',
    });

    expect(
      validateBrandingForm({ brandAccentHex: '', welcomeEn: 'Hi', welcomeDe: 'Hallo' }, t),
    ).toEqual({});
    expect(
      validateBrandingForm(
        { brandAccentHex: 'bad', welcomeEn: 'x'.repeat(501), welcomeDe: 'y'.repeat(501) },
        t,
      ),
    ).toEqual({
      brandAccentHex: 't:branding.validation.invalidHex',
      welcomeEn: 't:branding.validation.welcomeEnTooLong',
      welcomeDe: 't:branding.validation.welcomeDeTooLong',
    });
    const lowContrastErrors = validateBrandingForm(
      { brandAccentHex: '#777777', welcomeEn: '', welcomeDe: '' },
      t,
    );
    expect(lowContrastErrors.brandAccentHex).toContain('t:branding.validation.lowContrast:');

    expect(
      buildSaveBrandingPayload({ brandAccentHex: '  ', welcomeEn: '  ', welcomeDe: ' Hallo ' }),
    ).toEqual({
      brandAccentHex: null,
      welcomeEn: null,
      welcomeDe: 'Hallo',
    });
    expect(
      buildSaveBrandingPayload({ brandAccentHex: '#1d4ed8', welcomeEn: 'Hello', welcomeDe: '' }),
    ).toEqual({
      brandAccentHex: '#1D4ED8',
      welcomeEn: 'Hello',
      welcomeDe: null,
    });

    expect(initialAccessDefaultsFormData(baseSettings)).toEqual({
      magicLinkEnabledDefault: true,
      defaultExpiryDays: '',
    });
    expect(initialAccessDefaultsFormData(configuredSettings)).toEqual({
      magicLinkEnabledDefault: false,
      defaultExpiryDays: '90',
    });

    expect(
      validateAccessDefaultsForm({ magicLinkEnabledDefault: true, defaultExpiryDays: '' }, t),
    ).toEqual({});
    expect(
      validateAccessDefaultsForm({ magicLinkEnabledDefault: true, defaultExpiryDays: '90' }, t),
    ).toEqual({});
    expect(
      validateAccessDefaultsForm({ magicLinkEnabledDefault: true, defaultExpiryDays: '0' }, t),
    ).toEqual({
      defaultExpiryDays: 't:accessDefaults.validation.expiryDaysInvalid',
    });
    expect(
      validateAccessDefaultsForm({ magicLinkEnabledDefault: true, defaultExpiryDays: '366' }, t),
    ).toEqual({
      defaultExpiryDays: 't:accessDefaults.validation.expiryDaysInvalid',
    });
    expect(
      validateAccessDefaultsForm({ magicLinkEnabledDefault: true, defaultExpiryDays: '12.5' }, t),
    ).toEqual({
      defaultExpiryDays: 't:accessDefaults.validation.expiryDaysInvalid',
    });

    expect(
      buildSaveAccessDefaultsPayload({ magicLinkEnabledDefault: true, defaultExpiryDays: '' }),
    ).toEqual({
      magicLinkEnabledDefault: true,
      defaultExpiryDays: null,
    });
    expect(
      buildSaveAccessDefaultsPayload({ magicLinkEnabledDefault: false, defaultExpiryDays: '90' }),
    ).toEqual({
      magicLinkEnabledDefault: false,
      defaultExpiryDays: 90,
    });
  });

  it('AC-2, AC-3: createPortalBrandingController handles logo upload/remove, SVG/low-contrast preservation, and save', async () => {
    let settings = { ...baseSettings };
    let formData: PortalBrandingFormData = initialBrandingFormData(settings);
    let errors: PortalBrandingFormErrors = {};
    let logoError: string | null = null;
    let serverError: string | null = null;
    let successMessage: string | null = null;
    let isSaving = false;
    let isLogoBusy = false;

    const uploadAction = vi.fn<
      (formData: FormData) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>
    >(() => Promise.resolve({ success: true, data: configuredSettings }));
    const removeAction = vi.fn<() => Promise<PortalBrandingActionResult<PortalBrandingSettings>>>(
      () => Promise.resolve({ success: true, data: baseSettings }),
    );
    const saveAction = vi.fn<
      (
        input: SavePortalBrandingInput,
      ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>
    >(() => Promise.resolve({ success: true, data: configuredSettings }));
    const router = { refresh: vi.fn() };
    const t = vi.fn((key: string) => `t:${key}`);

    const buildController = () =>
      createPortalBrandingController({
        formData,
        setSettings: (next) => {
          settings = next;
        },
        setFormData: (updater) => {
          formData = typeof updater === 'function' ? updater(formData) : updater;
        },
        setErrors: (updater) => {
          errors = typeof updater === 'function' ? updater(errors) : updater;
        },
        setLogoError: (next) => {
          logoError = typeof next === 'function' ? next(logoError) : next;
        },
        setServerError: (next) => {
          serverError = typeof next === 'function' ? next(serverError) : next;
        },
        setSuccessMessage: (next) => {
          successMessage = typeof next === 'function' ? next(successMessage) : next;
        },
        setIsSaving: (next) => {
          isSaving = typeof next === 'function' ? next(isSaving) : next;
        },
        setIsLogoBusy: (next) => {
          isLogoBusy = typeof next === 'function' ? next(isLogoBusy) : next;
        },
        uploadAction,
        removeAction,
        saveAction,
        router,
        t,
      });

    // Enter valid text first
    buildController().handleWelcomeEnChange(makeTextareaChangeEvent('Keep my welcome text'));
    buildController().handleWelcomeDeChange(makeTextareaChangeEvent('Willkommen Text behalten'));
    buildController().handleColorPickerChange(makeInputChangeEvent('#1d4ed8'));
    expect(formData.brandAccentHex).toBe('#1D4ED8');

    // Attempt SVG upload -> rejected without clearing entered text
    const svgFile = new File(['<svg></svg>'], 'bad.svg', { type: 'image/svg+xml' });
    buildController().handleLogoFileChange(makeFileChangeEvent(svgFile));
    expect(logoError).toBe('t:branding.validation.logoUnsupportedType');
    expect(uploadAction).not.toHaveBeenCalled();
    expect(formData.welcomeEn).toBe('Keep my welcome text');

    // Empty file input selection -> no-op
    buildController().handleLogoFileChange(makeFileChangeEvent(null));

    // Valid PNG upload -> calls uploadAction, updates settings, clears logoError
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'logo.png', {
      type: 'image/png',
    });
    await buildController().uploadLogoFile(pngFile);
    expect(uploadAction).toHaveBeenCalledTimes(1);
    expect(settings.hasLogo).toBe(true);
    expect(successMessage).toBe('t:branding.logo.uploadedSuccess');
    expect(router.refresh).toHaveBeenCalled();

    // Also cover handleLogoFileChange delegation with valid file
    buildController().handleLogoFileChange(makeFileChangeEvent(pngFile));
    await Promise.resolve();
    await Promise.resolve();

    // Server-side logo upload failure (e.g. spoofed SVG magic bytes)
    uploadAction.mockResolvedValueOnce({
      success: false as const,
      code: 'UNSUPPORTED_UPLOAD_TYPE',
      error: 'SVG blocked',
    });
    await buildController().uploadLogoFile(pngFile);
    expect(logoError).toBe('t:errors.UNSUPPORTED_FILE_TYPE');

    // Unexpected upload throw
    uploadAction.mockRejectedValueOnce(new Error('Network down'));
    await buildController().uploadLogoFile(pngFile);
    expect(logoError).toBe('t:errors.INTERNAL_ERROR');

    // Remove logo success, error, and throw
    await buildController().removeLogo();
    expect(removeAction).toHaveBeenCalledTimes(1);
    expect(settings.hasLogo).toBe(false);
    expect(successMessage).toBe('t:branding.logo.removedSuccess');

    buildController().handleRemoveLogo();
    await Promise.resolve();

    removeAction.mockResolvedValueOnce({
      success: false as const,
      code: 'FORBIDDEN',
      error: 'Forbidden',
    });
    await buildController().removeLogo();
    expect(serverError).toBe('t:errors.FORBIDDEN');

    removeAction.mockRejectedValueOnce(new Error('Network'));
    await buildController().removeLogo();
    expect(serverError).toBe('t:errors.INTERNAL_ERROR');

    // Low-contrast submit blocked cleanly without losing entered text
    buildController().handleAccentHexChange(makeInputChangeEvent('#777777'));
    const submitEv = makeFormSubmitEvent();
    buildController().handleSubmit(submitEv.event);
    expect(submitEv.preventDefault).toHaveBeenCalled();
    expect(errors.brandAccentHex).toBeTruthy();
    expect(saveAction).not.toHaveBeenCalled();
    expect(formData.welcomeEn).toBe('Keep my welcome text');

    // Clear accent & save valid branding
    buildController().handleClearAccent();
    expect(formData.brandAccentHex).toBe('');
    buildController().handleAccentHexChange(makeInputChangeEvent('#1D4ED8'));
    await buildController().submitForm();
    expect(saveAction).toHaveBeenCalledWith({
      brandAccentHex: '#1D4ED8',
      welcomeEn: 'Keep my welcome text',
      welcomeDe: 'Willkommen Text behalten',
    });
    expect(successMessage).toBe('t:branding.savedSuccess');

    // Save server error and thrown error
    saveAction.mockResolvedValueOnce({
      success: false as const,
      code: 'INSUFFICIENT_CONTRAST',
      error: 'Low contrast',
    });
    await buildController().submitForm();
    expect(serverError).toBe('t:errors.INSUFFICIENT_CONTRAST');

    saveAction.mockRejectedValueOnce(new Error('Boom'));
    await buildController().submitForm();
    expect(serverError).toBe('t:errors.INTERNAL_ERROR');
  });

  it('AC-4: createPortalAccessDefaultsController validates and persists access defaults', async () => {
    let settings = { ...baseSettings };
    let formData: PortalAccessDefaultsFormData = initialAccessDefaultsFormData(settings);
    let errors: PortalAccessDefaultsFormErrors = {};
    let serverError: string | null = null;
    let successMessage: string | null = null;
    let isSaving = false;

    const saveAction = vi.fn<
      (
        input: SavePortalBrandingInput,
      ) => Promise<PortalBrandingActionResult<PortalBrandingSettings>>
    >(() => Promise.resolve({ success: true, data: configuredSettings }));
    const router = { refresh: vi.fn() };
    const t = vi.fn((key: string) => `t:${key}`);

    const buildController = () =>
      createPortalAccessDefaultsController({
        formData,
        setSettings: (next) => {
          settings = next;
        },
        setFormData: (updater) => {
          formData = typeof updater === 'function' ? updater(formData) : updater;
        },
        setErrors: (updater) => {
          errors = typeof updater === 'function' ? updater(errors) : updater;
        },
        setServerError: (next) => {
          serverError = typeof next === 'function' ? next(serverError) : next;
        },
        setSuccessMessage: (next) => {
          successMessage = typeof next === 'function' ? next(successMessage) : next;
        },
        setIsSaving: (next) => {
          isSaving = typeof next === 'function' ? next(isSaving) : next;
        },
        saveAction,
        router,
        t,
      });

    // Invalid expiry days rejected cleanly
    buildController().handleMagicLinkChange(makeInputChangeEvent('', false));
    buildController().handleExpiryDaysChange(makeInputChangeEvent('999'));
    const submitEv = makeFormSubmitEvent();
    buildController().handleSubmit(submitEv.event);
    expect(submitEv.preventDefault).toHaveBeenCalled();
    expect(errors.defaultExpiryDays).toBe('t:accessDefaults.validation.expiryDaysInvalid');
    expect(saveAction).not.toHaveBeenCalled();

    // Valid expiry days saved
    buildController().handleExpiryDaysChange(makeInputChangeEvent('90'));
    await buildController().submitForm();
    expect(saveAction).toHaveBeenCalledWith({
      magicLinkEnabledDefault: false,
      defaultExpiryDays: 90,
    });
    expect(settings.defaultExpiryDays).toBe(90);
    expect(successMessage).toBe('t:accessDefaults.savedSuccess');
    expect(router.refresh).toHaveBeenCalled();

    // Server error and unexpected throw
    saveAction.mockResolvedValueOnce({
      success: false as const,
      code: 'VALIDATION_FAILED',
      error: 'Invalid',
    });
    await buildController().submitForm();
    expect(serverError).toBe('t:errors.VALIDATION_FAILED');

    saveAction.mockRejectedValueOnce(new Error('Network'));
    await buildController().submitForm();
    expect(serverError).toBe('t:errors.INTERNAL_ERROR');
    expect(isSaving).toBe(false);
  });
});
