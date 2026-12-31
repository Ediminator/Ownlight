import type * as React from 'react';
import type { SmtpSecurityMode } from '@/server/db/schema/smtp-settings';
import type { SmtpActionResult } from '@/server/email/smtp-actions';
import type {
  SmtpSettingsSummary,
  TestSmtpConnectionResult,
  UpsertSmtpSettingsInput,
} from '@/server/email/smtp-config';

export type TranslationFunction = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type SmtpSourceKind = 'database' | 'env';

export interface EnvSmtpFallbackSummary {
  host: string;
  port: number;
  securityMode: SmtpSecurityMode;
  fromEmail: string;
}

export interface SmtpSettingsFormData {
  isEnabled: boolean;
  host: string;
  port: string;
  securityMode: SmtpSecurityMode;
  username: string;
  password: string;
  clearPassword: boolean;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
}

export interface SmtpFormErrors {
  host?: string;
  port?: string;
  username?: string;
  password?: string;
  fromName?: string;
  fromEmail?: string;
  replyToEmail?: string;
}

export interface SendTestEmailFeedback {
  kind: 'success' | 'error';
  message: string;
}

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Returns the default SMTP port suggested for a given transport security mode.
 */
export function suggestPortForSecurityMode(mode: SmtpSecurityMode): number {
  switch (mode) {
    case 'tls':
      return 465;
    case 'starttls':
      return 587;
    case 'none':
      return 1025;
  }
}

/**
 * Returns true if the given port matches one of the standard security-mode defaults (465, 587, 1025).
 */
export function isDefaultPortForAnySecurityMode(port: string | number): boolean {
  const numeric = typeof port === 'number' ? port : Number(port.trim());
  return numeric === 465 || numeric === 587 || numeric === 1025;
}

/**
 * Resolves the active outbound SMTP delivery source from persisted summary state.
 */
export function resolveActiveSmtpSource(
  summary: Pick<SmtpSettingsSummary, 'isConfigured' | 'isEnabled'>,
): SmtpSourceKind {
  return summary.isConfigured && summary.isEnabled ? 'database' : 'env';
}

/**
 * Formats localized badge label and description for the active SMTP source.
 */
export function formatSmtpSourceBadge(
  source: SmtpSourceKind,
  t: TranslationFunction,
  envFallback?: EnvSmtpFallbackSummary,
): { source: SmtpSourceKind; label: string; description: string } {
  if (source === 'database') {
    return {
      source,
      label: t('smtp.source.databaseBadge'),
      description: t('smtp.source.databaseDescription'),
    };
  }
  return {
    source,
    label: t('smtp.source.envBadge'),
    description: t('smtp.source.envDescription', {
      host: envFallback?.host ?? '127.0.0.1',
      port: envFallback?.port ?? 1025,
      securityMode: envFallback?.securityMode ?? 'none',
      fromEmail: envFallback?.fromEmail ?? 'noreply@example.com',
    }),
  };
}

const ERROR_CODE_KEY_MAP = new Map<string, string>([
  ['SSRF_BLOCKED', 'errors.SSRF_BLOCKED'],
  ['VAULT_NOT_CONFIGURED', 'errors.VAULT_NOT_CONFIGURED'],
  ['VAULT_ERROR', 'errors.VAULT_NOT_CONFIGURED'],
  ['RATE_LIMITED', 'errors.RATE_LIMITED'],
  ['VALIDATION_FAILED', 'errors.VALIDATION_FAILED'],
  ['UNAUTHENTICATED', 'errors.UNAUTHENTICATED'],
  ['FORBIDDEN', 'errors.FORBIDDEN'],
  ['INTERNAL_ERROR', 'errors.INTERNAL_ERROR'],
]);

/**
 * Restores focus to a trigger element identified by `data-testid` when a Radix dialog closes.
 */
export function restoreFocusByTestId(e: Event, testId: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  const target = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (target) {
    e.preventDefault();
    target.focus();
  }
}

/**
 * Maps server action error codes to localized `settings.emails.*` translation keys.
 */
export function mapSmtpErrorCodeToKey(code: string | undefined): string {
  if (!code) {
    return 'errors.INTERNAL_ERROR';
  }
  return ERROR_CODE_KEY_MAP.get(code) ?? 'errors.INTERNAL_ERROR';
}

/**
 * Builds initial form state from non-secret SMTP summary and fallback defaults.
 * Password is always initialized empty (write-only).
 */
export function initialSmtpFormData(
  summary: SmtpSettingsSummary,
  envFallback: EnvSmtpFallbackSummary,
): SmtpSettingsFormData {
  if (summary.isConfigured) {
    return {
      isEnabled: summary.isEnabled,
      host: summary.host,
      port: String(summary.port),
      securityMode: summary.securityMode,
      username: summary.username ?? '',
      password: '',
      clearPassword: false,
      fromName: summary.fromName ?? '',
      fromEmail: summary.fromEmail,
      replyToEmail: summary.replyToEmail ?? '',
    };
  }

  return {
    isEnabled: true,
    host: '',
    port: String(suggestPortForSecurityMode('starttls')),
    securityMode: 'starttls',
    username: '',
    password: '',
    clearPassword: false,
    fromName: '',
    fromEmail: envFallback.fromEmail,
    replyToEmail: '',
  };
}

/**
 * Converts UI form state to the `saveSmtpSettingsAction` payload.
 * Leaves `password` undefined when empty so existing encrypted ciphertext is preserved.
 */
export function buildSaveSmtpPayload(form: SmtpSettingsFormData): UpsertSmtpSettingsInput {
  const payload: UpsertSmtpSettingsInput = {
    isEnabled: form.isEnabled,
    host: form.host.trim(),
    port: Number(form.port.trim()),
    securityMode: form.securityMode,
    username: form.username.trim() || null,
    fromName: form.fromName.trim() || null,
    fromEmail: form.fromEmail.trim(),
    replyToEmail: form.replyToEmail.trim() || null,
  };

  if (form.password.length > 0) {
    payload.password = form.password;
  } else if (form.clearPassword) {
    payload.clearPassword = true;
  }

  return payload;
}

/**
 * Validates SMTP form fields client-side without blocking server SSRF checks.
 */
export function validateSmtpForm(
  form: SmtpSettingsFormData,
  t: TranslationFunction,
): SmtpFormErrors {
  const errors: SmtpFormErrors = {};
  const trimmedHost = form.host.trim();
  if (!trimmedHost) {
    errors.host = t('validation.hostRequired');
  } else if (trimmedHost.length > 255) {
    errors.host = t('validation.hostTooLong');
  }

  const portNum = Number(form.port.trim());
  if (!form.port.trim() || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    errors.port = t('validation.portInvalid');
  }

  if (form.username.trim().length > 255) {
    errors.username = t('validation.usernameTooLong');
  }

  if (form.password.length > 500) {
    errors.password = t('validation.passwordTooLong');
  }

  if (form.fromName.trim().length > 150) {
    errors.fromName = t('validation.fromNameTooLong');
  }

  const trimmedFromEmail = form.fromEmail.trim();
  if (!trimmedFromEmail) {
    errors.fromEmail = t('validation.fromEmailRequired');
  } else if (trimmedFromEmail.length > 255 || !BASIC_EMAIL_REGEX.test(trimmedFromEmail)) {
    errors.fromEmail = t('validation.fromEmailInvalid');
  }

  const trimmedReplyTo = form.replyToEmail.trim();
  if (
    trimmedReplyTo.length > 0 &&
    (trimmedReplyTo.length > 255 || !BASIC_EMAIL_REGEX.test(trimmedReplyTo))
  ) {
    errors.replyToEmail = t('validation.replyToInvalid');
  }

  return errors;
}

/**
 * Validates the recipient email address inside `SendTestEmailDialog`.
 */
export function validateTestEmailRecipient(email: string, t: TranslationFunction): string | null {
  const trimmed = email.trim();
  if (!trimmed) {
    return t('testDialog.validation.recipientRequired');
  }
  if (trimmed.length > 255 || !BASIC_EMAIL_REGEX.test(trimmed)) {
    return t('testDialog.validation.recipientInvalid');
  }
  return null;
}

/**
 * Formats an SMTP last-tested timestamp using `Intl.DateTimeFormat`.
 */
export function formatSmtpTestTimestamp(
  value: Date | string | null | undefined,
  locale: string,
  neverLabel: string,
): string {
  if (!value) {
    return neverLabel;
  }
  const parsed = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(parsed.getTime())) {
    return neverLabel;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(parsed);
  } catch {
    return parsed.toISOString();
  }
}

export interface SmtpSettingsControllerDeps {
  formData: SmtpSettingsFormData;
  envFallback: EnvSmtpFallbackSummary;
  setSummary: (next: SmtpSettingsSummary) => void;
  setFormData: React.Dispatch<React.SetStateAction<SmtpSettingsFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<SmtpFormErrors>>;
  setServerError: React.Dispatch<React.SetStateAction<string | null>>;
  setSuccessMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setIsSaving: React.Dispatch<React.SetStateAction<boolean>>;
  setIsResetting: React.Dispatch<React.SetStateAction<boolean>>;
  setIsResetDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  saveAction: (input: UpsertSmtpSettingsInput) => Promise<SmtpActionResult<SmtpSettingsSummary>>;
  clearAction: () => Promise<SmtpActionResult<{ cleared: boolean }>>;
  router: { refresh: () => void };
  t: TranslationFunction;
}

const EMPTY_SUMMARY_AFTER_RESET: SmtpSettingsSummary = {
  isConfigured: false,
  isEnabled: false,
  host: '',
  port: 587,
  securityMode: 'starttls',
  username: null,
  hasPassword: false,
  fromName: null,
  fromEmail: '',
  replyToEmail: null,
  lastTestedAt: null,
  lastTestStatus: null,
  lastTestError: null,
  updatedAt: null,
};

function omitFieldError(prev: SmtpFormErrors, field: keyof SmtpFormErrors): SmtpFormErrors {
  const entries = Object.entries(prev).filter(([k, v]) => k !== field && v !== undefined);
  return Object.fromEntries(entries);
}

/**
 * Pure controller factory for `SmtpSettingsCard` handlers.
 */
export function createSmtpSettingsController(deps: SmtpSettingsControllerDeps) {
  const clearFieldError = (field: keyof SmtpFormErrors) => {
    deps.setErrors((prev) => omitFieldError(prev, field));
  };

  const handleIsEnabledChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({ ...prev, isEnabled: checked }));
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleHostChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, host: value }));
    clearFieldError('host');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handlePortChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, port: value }));
    clearFieldError('port');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleSecurityModeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextMode = e.target.value as SmtpSecurityMode;
    deps.setFormData((prev) => {
      const shouldSuggest = prev.port.trim() === '' || isDefaultPortForAnySecurityMode(prev.port);
      return {
        ...prev,
        securityMode: nextMode,
        port: shouldSuggest ? String(suggestPortForSecurityMode(nextMode)) : prev.port,
      };
    });
    clearFieldError('port');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, username: value }));
    clearFieldError('username');
    deps.setServerError(null);
  };

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({
      ...prev,
      password: value,
      clearPassword: value.length > 0 ? false : prev.clearPassword,
    }));
    clearFieldError('password');
    deps.setServerError(null);
  };

  const handleClearPasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({
      ...prev,
      clearPassword: checked,
      password: checked ? '' : prev.password,
    }));
    deps.setServerError(null);
  };

  const handleFromNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, fromName: value }));
    clearFieldError('fromName');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleFromEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, fromEmail: value }));
    clearFieldError('fromEmail');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const handleReplyToEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, replyToEmail: value }));
    clearFieldError('replyToEmail');
    deps.setServerError(null);
    deps.setSuccessMessage(null);
  };

  const submitForm = async () => {
    deps.setServerError(null);
    deps.setSuccessMessage(null);

    const validationErrors = validateSmtpForm(deps.formData, deps.t);
    if (Object.keys(validationErrors).length > 0) {
      deps.setErrors(validationErrors);
      return;
    }

    deps.setErrors({});
    deps.setIsSaving(true);
    try {
      const payload = buildSaveSmtpPayload(deps.formData);
      const res = await deps.saveAction(payload);
      if (res.success) {
        deps.setSummary(res.data);
        deps.setFormData(initialSmtpFormData(res.data, deps.envFallback));
        deps.setSuccessMessage(deps.t('smtp.savedSuccess'));
        deps.router.refresh();
      } else {
        // Preserve all user inputs on server errors (SSRF, vault, validation)
        deps.setServerError(deps.t(mapSmtpErrorCodeToKey(res.code)));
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

  const handleOpenResetDialog = () => {
    deps.setIsResetDialogOpen(true);
  };

  const handleCloseResetDialog = () => {
    deps.setIsResetDialogOpen(false);
  };

  const handleResetDialogOpenChange = (open: boolean) => {
    if (!open) {
      deps.setIsResetDialogOpen(false);
    }
  };

  const handleResetDialogCloseAutoFocus = (e: Event) => {
    restoreFocusByTestId(e, 'smtp-reset-btn');
  };

  const confirmReset = async () => {
    deps.setServerError(null);
    deps.setSuccessMessage(null);
    deps.setIsResetting(true);
    try {
      const res = await deps.clearAction();
      if (res.success) {
        deps.setSummary(EMPTY_SUMMARY_AFTER_RESET);
        deps.setFormData(initialSmtpFormData(EMPTY_SUMMARY_AFTER_RESET, deps.envFallback));
        deps.setIsResetDialogOpen(false);
        deps.setSuccessMessage(deps.t('smtp.resetSuccess'));
        deps.router.refresh();
      } else {
        deps.setIsResetDialogOpen(false);
        deps.setServerError(deps.t(mapSmtpErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setIsResetDialogOpen(false);
      deps.setServerError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsResetting(false);
    }
  };

  const handleConfirmReset = () => {
    void confirmReset();
  };

  return {
    handleIsEnabledChange,
    handleHostChange,
    handlePortChange,
    handleSecurityModeChange,
    handleUsernameChange,
    handlePasswordChange,
    handleClearPasswordChange,
    handleFromNameChange,
    handleFromEmailChange,
    handleReplyToEmailChange,
    submitForm,
    handleSubmit,
    handleOpenResetDialog,
    handleCloseResetDialog,
    handleResetDialogOpenChange,
    handleResetDialogCloseAutoFocus,
    confirmReset,
    handleConfirmReset,
  };
}

export interface SendTestEmailControllerDeps {
  recipientEmail: string;
  locale: 'en' | 'de';
  setIsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setRecipientEmail: React.Dispatch<React.SetStateAction<string>>;
  setRecipientError: React.Dispatch<React.SetStateAction<string | null>>;
  setIsSending: React.Dispatch<React.SetStateAction<boolean>>;
  setFeedback: React.Dispatch<React.SetStateAction<SendTestEmailFeedback | null>>;
  sendAction: (input: {
    recipientEmail: string;
    locale: 'en' | 'de';
  }) => Promise<SmtpActionResult<TestSmtpConnectionResult>>;
  router: { refresh: () => void };
  onTestCompleted?: () => void;
  t: TranslationFunction;
}

/**
 * Pure controller factory for `SendTestEmailDialog` handlers.
 */
export function createSendTestEmailController(deps: SendTestEmailControllerDeps) {
  const handleOpenDialog = () => {
    deps.setFeedback(null);
    deps.setRecipientError(null);
    deps.setIsOpen(true);
  };

  const handleCloseDialog = () => {
    deps.setIsOpen(false);
  };

  const handleOpenChange = (open: boolean) => {
    deps.setIsOpen(open);
  };

  const handleCloseAutoFocus = (e: Event) => {
    restoreFocusByTestId(e, 'open-send-test-email-btn');
  };

  const handleRecipientChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setRecipientEmail(e.target.value);
    deps.setRecipientError(null);
    deps.setFeedback(null);
  };

  const submitTestEmail = async () => {
    deps.setFeedback(null);

    const validationError = validateTestEmailRecipient(deps.recipientEmail, deps.t);
    if (validationError) {
      deps.setRecipientError(validationError);
      return;
    }

    deps.setRecipientError(null);
    deps.setIsSending(true);
    try {
      const targetEmail = deps.recipientEmail.trim();
      const res = await deps.sendAction({
        recipientEmail: targetEmail,
        locale: deps.locale,
      });

      if (res.success) {
        if (res.data.sent) {
          deps.setFeedback({
            kind: 'success',
            message: deps.t('testDialog.successMessage', { recipient: targetEmail }),
          });
        } else {
          const reason = res.data.errorSummary?.trim();
          deps.setFeedback({
            kind: 'error',
            message: reason
              ? deps.t('testDialog.failureWithReason', { reason })
              : deps.t('testDialog.failureGeneric'),
          });
        }
        deps.onTestCompleted?.();
        deps.router.refresh();
      } else {
        deps.setFeedback({
          kind: 'error',
          message: deps.t(mapSmtpErrorCodeToKey(res.code)),
        });
      }
    } catch {
      deps.setFeedback({
        kind: 'error',
        message: deps.t('errors.INTERNAL_ERROR'),
      });
    } finally {
      deps.setIsSending(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitTestEmail();
  };

  return {
    handleOpenDialog,
    handleCloseDialog,
    handleOpenChange,
    handleCloseAutoFocus,
    handleRecipientChange,
    submitTestEmail,
    handleSubmit,
  };
}
