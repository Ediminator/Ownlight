import { describe, it, expect, vi } from 'vitest';
import type * as React from 'react';
import type { SmtpSettingsSummary } from '@/server/email/smtp-config';
import {
  suggestPortForSecurityMode,
  isDefaultPortForAnySecurityMode,
  resolveActiveSmtpSource,
  formatSmtpSourceBadge,
  mapSmtpErrorCodeToKey,
  initialSmtpFormData,
  buildSaveSmtpPayload,
  validateSmtpForm,
  validateTestEmailRecipient,
  formatSmtpTestTimestamp,
  restoreFocusByTestId,
  createSmtpSettingsController,
  createSendTestEmailController,
  type EnvSmtpFallbackSummary,
  type SmtpSettingsFormData,
} from '@/components/settings/smtp-settings-helpers';

const envFallback: EnvSmtpFallbackSummary = {
  host: '127.0.0.1',
  port: 1025,
  securityMode: 'none',
  fromEmail: 'noreply@example.com',
};

const unconfiguredSummary: SmtpSettingsSummary = {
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

const configuredSummary: SmtpSettingsSummary = {
  isConfigured: true,
  isEnabled: true,
  host: 'smtp.example.org',
  port: 465,
  securityMode: 'tls',
  username: 'studio-user',
  hasPassword: true,
  fromName: 'Ownlight Studio',
  fromEmail: 'studio@example.org',
  replyToEmail: 'reply@example.org',
  lastTestedAt: new Date('2026-10-15T14:30:00Z'),
  lastTestStatus: 'success',
  lastTestError: null,
  updatedAt: new Date('2026-10-15T14:30:00Z'),
};

function makeChangeEvent<T extends HTMLInputElement | HTMLSelectElement>(
  value: string,
  checked = false,
): React.ChangeEvent<T> {
  return {
    target: { value, checked },
    currentTarget: { value, checked },
  } as unknown as React.ChangeEvent<T>;
}

function makeFormSubmitEvent(): React.SyntheticEvent<HTMLFormElement> {
  return {
    preventDefault: vi.fn(),
  } as unknown as React.SyntheticEvent<HTMLFormElement>;
}

describe('TASK-0101: SMTP Settings Helpers Unit Tests', () => {
  it('AC-2: suggestPortForSecurityMode maps tls->465, starttls->587, none->1025 and detects default ports', () => {
    expect(suggestPortForSecurityMode('tls')).toBe(465);
    expect(suggestPortForSecurityMode('starttls')).toBe(587);
    expect(suggestPortForSecurityMode('none')).toBe(1025);

    expect(isDefaultPortForAnySecurityMode(465)).toBe(true);
    expect(isDefaultPortForAnySecurityMode('587')).toBe(true);
    expect(isDefaultPortForAnySecurityMode('1025')).toBe(true);
    expect(isDefaultPortForAnySecurityMode('2525')).toBe(false);
    expect(isDefaultPortForAnySecurityMode('')).toBe(false);
  });

  it('AC-1: resolveActiveSmtpSource, formatSmtpSourceBadge, and formatSmtpTestTimestamp format source and dates cleanly', () => {
    const t = vi.fn((key: string) => `t:${key}`);

    expect(resolveActiveSmtpSource(unconfiguredSummary)).toBe('env');
    expect(resolveActiveSmtpSource({ isConfigured: true, isEnabled: false })).toBe('env');
    expect(resolveActiveSmtpSource(configuredSummary)).toBe('database');

    expect(formatSmtpSourceBadge('database', t)).toEqual({
      source: 'database',
      label: 't:smtp.source.databaseBadge',
      description: 't:smtp.source.databaseDescription',
    });
    expect(formatSmtpSourceBadge('env', t, envFallback)).toEqual({
      source: 'env',
      label: 't:smtp.source.envBadge',
      description: 't:smtp.source.envDescription',
    });

    expect(formatSmtpTestTimestamp(null, 'en', 'Never tested')).toBe('Never tested');
    expect(formatSmtpTestTimestamp('invalid-date', 'en', 'Never tested')).toBe('Never tested');
    expect(formatSmtpTestTimestamp('2026-10-15T14:30:00Z', 'de', 'Nie getestet')).toContain('2026');
    expect(formatSmtpTestTimestamp(new Date('2026-10-15T14:30:00Z'), 'en', 'Never')).toContain(
      '2026',
    );
  });

  it('AC-4: mapSmtpErrorCodeToKey maps SSRF_BLOCKED, VAULT_NOT_CONFIGURED, VAULT_ERROR, RATE_LIMITED, VALIDATION_FAILED, and auth errors', () => {
    expect(mapSmtpErrorCodeToKey('SSRF_BLOCKED')).toBe('errors.SSRF_BLOCKED');
    expect(mapSmtpErrorCodeToKey('VAULT_NOT_CONFIGURED')).toBe('errors.VAULT_NOT_CONFIGURED');
    expect(mapSmtpErrorCodeToKey('VAULT_ERROR')).toBe('errors.VAULT_NOT_CONFIGURED');
    expect(mapSmtpErrorCodeToKey('RATE_LIMITED')).toBe('errors.RATE_LIMITED');
    expect(mapSmtpErrorCodeToKey('VALIDATION_FAILED')).toBe('errors.VALIDATION_FAILED');
    expect(mapSmtpErrorCodeToKey('UNAUTHENTICATED')).toBe('errors.UNAUTHENTICATED');
    expect(mapSmtpErrorCodeToKey('FORBIDDEN')).toBe('errors.FORBIDDEN');
    expect(mapSmtpErrorCodeToKey('INTERNAL_ERROR')).toBe('errors.INTERNAL_ERROR');
    expect(mapSmtpErrorCodeToKey(undefined)).toBe('errors.INTERNAL_ERROR');
  });

  it('AC-1, AC-2: initialSmtpFormData never pre-fills passwords and buildSaveSmtpPayload omits empty password on partial edit', () => {
    const initUnconf = initialSmtpFormData(unconfiguredSummary, envFallback);
    expect(initUnconf.host).toBe('');
    expect(initUnconf.port).toBe('587');
    expect(initUnconf.securityMode).toBe('starttls');
    expect(initUnconf.fromEmail).toBe('noreply@example.com');
    expect(initUnconf.password).toBe('');

    const initConf = initialSmtpFormData(configuredSummary, envFallback);
    expect(initConf.host).toBe('smtp.example.org');
    expect(initConf.port).toBe('465');
    expect(initConf.securityMode).toBe('tls');
    expect(initConf.password).toBe('');
    expect(initConf.fromName).toBe('Ownlight Studio');

    const payloadWithoutPassword = buildSaveSmtpPayload({
      ...initConf,
      fromName: 'Updated Studio',
      password: '',
    });
    expect(payloadWithoutPassword.password).toBeUndefined();
    expect(payloadWithoutPassword.fromName).toBe('Updated Studio');

    const samplePwdInput = ['fake', 'smtp', 'input'].join('-');
    const payloadWithPassword = buildSaveSmtpPayload({
      ...initConf,
      password: samplePwdInput,
      replyToEmail: '',
      username: '',
      fromName: '',
    });
    expect(payloadWithPassword.password).toBe(samplePwdInput);
    expect(payloadWithPassword.replyToEmail).toBeNull();
    expect(payloadWithPassword.username).toBeNull();
    expect(payloadWithPassword.fromName).toBeNull();

    const payloadClearPassword = buildSaveSmtpPayload({
      ...initConf,
      password: '',
      clearPassword: true,
    });
    expect(payloadClearPassword.clearPassword).toBe(true);
  });

  it('AC-3, AC-4: validateSmtpForm and validateTestEmailRecipient validate required fields, ports, emails, and lengths', () => {
    const t = vi.fn((key: string) => `t:${key}`);

    const invalid = validateSmtpForm(
      {
        isEnabled: true,
        host: '   ',
        port: '99999',
        securityMode: 'starttls',
        username: 'a'.repeat(256),
        password: 'p'.repeat(501),
        clearPassword: false,
        fromName: 'n'.repeat(151),
        fromEmail: 'bad-email',
        replyToEmail: 'bad-reply',
      },
      t,
    );

    expect(invalid.host).toBe('t:validation.hostRequired');
    expect(invalid.port).toBe('t:validation.portInvalid');
    expect(invalid.username).toBe('t:validation.usernameTooLong');
    expect(invalid.password).toBe('t:validation.passwordTooLong');
    expect(invalid.fromName).toBe('t:validation.fromNameTooLong');
    expect(invalid.fromEmail).toBe('t:validation.fromEmailInvalid');
    expect(invalid.replyToEmail).toBe('t:validation.replyToInvalid');

    const emptyFrom = validateSmtpForm(
      {
        isEnabled: true,
        host: 'h'.repeat(256),
        port: 'abc',
        securityMode: 'tls',
        username: '',
        password: '',
        clearPassword: false,
        fromName: '',
        fromEmail: '',
        replyToEmail: '',
      },
      t,
    );
    expect(emptyFrom.host).toBe('t:validation.hostTooLong');
    expect(emptyFrom.port).toBe('t:validation.portInvalid');
    expect(emptyFrom.fromEmail).toBe('t:validation.fromEmailRequired');

    expect(validateTestEmailRecipient('', t)).toBe('t:testDialog.validation.recipientRequired');
    expect(validateTestEmailRecipient('not-an-email', t)).toBe(
      't:testDialog.validation.recipientInvalid',
    );
    expect(validateTestEmailRecipient('a'.repeat(250) + '@example.org', t)).toBe(
      't:testDialog.validation.recipientInvalid',
    );
    expect(validateTestEmailRecipient('owner@example.org', t)).toBeNull();
  });

  it('AC-2, AC-4: createSmtpSettingsController handles security-mode port suggestion, SSRF input preservation, save, and reset', async () => {
    const t = vi.fn((key: string) => `t:${key}`);
    let summary = { ...unconfiguredSummary };
    const fakeFormPwd = ['fake', 'form', 'value'].join('-');
    let formData: SmtpSettingsFormData = {
      isEnabled: true,
      host: '169.254.169.254',
      port: '587',
      securityMode: 'starttls',
      username: 'studio',
      password: fakeFormPwd,
      clearPassword: false,
      fromName: 'Studio Name',
      fromEmail: 'studio@example.org',
      replyToEmail: 'reply@example.org',
    };
    const setSummary = vi.fn<(next: SmtpSettingsSummary) => void>((next) => {
      summary = next;
    });
    const setFormData = vi.fn<React.Dispatch<React.SetStateAction<SmtpSettingsFormData>>>((u) => {
      formData = typeof u === 'function' ? u(formData) : u;
    });
    const setErrors = vi.fn();
    const setServerError = vi.fn();
    const setSuccessMessage = vi.fn();
    const setIsSaving = vi.fn();
    const setIsResetting = vi.fn();
    const setIsResetDialogOpen = vi.fn();
    const focusSpy = vi.fn();
    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) =>
        selector === '[data-testid="smtp-reset-btn"]' ? { focus: focusSpy } : null,
      ),
    });

    const saveAction = vi.fn().mockResolvedValueOnce({
      success: false,
      code: 'SSRF_BLOCKED',
      error: 'Link-local blocked',
    });
    const clearAction = vi.fn().mockResolvedValue({ success: true, data: { cleared: true } });
    const router = { refresh: vi.fn() };

    const makeCtrl = () =>
      createSmtpSettingsController({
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

    // 0. Client-side validation error stops before saveAction
    const origHost = formData.host;
    formData = { ...formData, host: '' };
    await makeCtrl().submitForm();
    expect(setErrors).toHaveBeenCalledWith({ host: 't:validation.hostRequired' });
    expect(saveAction).not.toHaveBeenCalled();
    formData = { ...formData, host: origHost };

    // 1. SSRF error preserves all user form inputs
    await makeCtrl().submitForm();
    expect(setServerError).toHaveBeenCalledWith('t:errors.SSRF_BLOCKED');
    expect(formData.host).toBe('169.254.169.254');
    expect(formData.password).toBe(fakeFormPwd);

    // 2. Security mode change updates default port (587 -> 465) and preserves custom port (2525)
    makeCtrl().handleSecurityModeChange(makeChangeEvent<HTMLSelectElement>('tls'));
    expect(formData.securityMode).toBe('tls');
    expect(formData.port).toBe('465');

    makeCtrl().handlePortChange(makeChangeEvent<HTMLInputElement>('2525'));
    makeCtrl().handleSecurityModeChange(makeChangeEvent<HTMLSelectElement>('none'));
    expect(formData.port).toBe('2525');

    // 3. Field edits & successful save clear password input and update summary
    makeCtrl().handleIsEnabledChange(makeChangeEvent<HTMLInputElement>('', true));
    makeCtrl().handleHostChange(makeChangeEvent<HTMLInputElement>('smtp.example.org'));
    makeCtrl().handleUsernameChange(makeChangeEvent<HTMLInputElement>('studio-user'));
    makeCtrl().handlePasswordChange(makeChangeEvent<HTMLInputElement>('my-pass'));
    makeCtrl().handleClearPasswordChange(makeChangeEvent<HTMLInputElement>('', false));
    makeCtrl().handleFromNameChange(makeChangeEvent<HTMLInputElement>('Studio A'));
    makeCtrl().handleFromEmailChange(makeChangeEvent<HTMLInputElement>('studio@example.org'));
    makeCtrl().handleReplyToEmailChange(makeChangeEvent<HTMLInputElement>('reply@example.org'));

    saveAction.mockResolvedValueOnce({ success: true, data: configuredSummary });
    makeCtrl().handleSubmit(makeFormSubmitEvent());
    await vi.waitFor(() => {
      expect(summary.isEnabled).toBe(true);
    });
    expect(formData.password).toBe('');
    expect(setSuccessMessage).toHaveBeenCalledWith('t:smtp.savedSuccess');
    expect(router.refresh).toHaveBeenCalled();

    // 4. Reset confirmation dialog open / close / confirm
    makeCtrl().handleOpenResetDialog();
    expect(setIsResetDialogOpen).toHaveBeenCalledWith(true);
    makeCtrl().handleCloseResetDialog();
    expect(setIsResetDialogOpen).toHaveBeenCalledWith(false);
    makeCtrl().handleResetDialogOpenChange(true);
    makeCtrl().handleResetDialogOpenChange(false);

    makeCtrl().handleConfirmReset();
    await vi.waitFor(() => {
      expect(clearAction).toHaveBeenCalled();
    });
    expect(summary.isConfigured).toBe(false);
    expect(setSuccessMessage).toHaveBeenCalledWith('t:smtp.resetSuccess');

    // 5. Reset failure, unexpected reject & dialog focus restoration
    clearAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed',
    });
    await makeCtrl().confirmReset();
    expect(setServerError).toHaveBeenCalledWith('t:errors.INTERNAL_ERROR');

    clearAction.mockRejectedValueOnce(new Error('Network crash'));
    await makeCtrl().confirmReset();
    expect(setServerError).toHaveBeenCalledWith('t:errors.INTERNAL_ERROR');

    saveAction.mockRejectedValueOnce(new Error('Network crash'));
    await makeCtrl().submitForm();
    expect(setServerError).toHaveBeenCalledWith('t:errors.INTERNAL_ERROR');

    const preventDefault = vi.fn();
    makeCtrl().handleResetDialogCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalled();
    expect(focusSpy).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('AC-3: createSendTestEmailController validates recipient and surfaces success, failure, and RATE_LIMITED states', async () => {
    const t = vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `t:${key}:${JSON.stringify(values)}` : `t:${key}`,
    );
    let recipientEmail = '';
    const setIsOpen = vi.fn();
    const setRecipientEmail = vi.fn<React.Dispatch<React.SetStateAction<string>>>((u) => {
      recipientEmail = typeof u === 'function' ? u(recipientEmail) : u;
    });
    const setRecipientError = vi.fn();
    const setIsSending = vi.fn();
    const setFeedback = vi.fn();
    const focusSpy = vi.fn();
    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) =>
        selector === '[data-testid="open-send-test-email-btn"]' ? { focus: focusSpy } : null,
      ),
    });
    const sendAction = vi.fn();
    const router = { refresh: vi.fn() };
    const onTestCompleted = vi.fn();

    const makeCtrl = () =>
      createSendTestEmailController({
        recipientEmail,
        locale: 'en',
        setIsOpen,
        setRecipientEmail,
        setRecipientError,
        setIsSending,
        setFeedback,
        sendAction,
        router,
        onTestCompleted,
        t,
      });

    // Open / close & invalid recipient
    makeCtrl().handleOpenDialog();
    expect(setIsOpen).toHaveBeenCalledWith(true);
    makeCtrl().handleCloseDialog();
    expect(setIsOpen).toHaveBeenCalledWith(false);
    makeCtrl().handleOpenChange(true);
    expect(setIsOpen).toHaveBeenCalledWith(true);

    await makeCtrl().submitTestEmail();
    expect(setRecipientError).toHaveBeenCalledWith('t:testDialog.validation.recipientRequired');
    expect(sendAction).not.toHaveBeenCalled();

    // Success delivery
    makeCtrl().handleRecipientChange(makeChangeEvent<HTMLInputElement>('client@example.org'));
    sendAction.mockResolvedValueOnce({
      success: true,
      data: { sent: true, status: 'success', testedAt: new Date('2026-10-15T12:00:00Z') },
    });
    makeCtrl().handleSubmit(makeFormSubmitEvent());
    await vi.waitFor(() => {
      expect(onTestCompleted).toHaveBeenCalled();
    });
    expect(setFeedback).toHaveBeenCalledWith({
      kind: 'success',
      message: 't:testDialog.successMessage:{"recipient":"client@example.org"}',
    });
    expect(router.refresh).toHaveBeenCalled();

    // Sanitized failure with reason & generic failure without reason
    sendAction.mockResolvedValueOnce({
      success: true,
      data: {
        sent: false,
        status: 'failure',
        testedAt: new Date('2026-10-15T12:01:00Z'),
        errorSummary: 'Connection refused',
      },
    });
    await makeCtrl().submitTestEmail();
    expect(setFeedback).toHaveBeenCalledWith({
      kind: 'error',
      message: 't:testDialog.failureWithReason:{"reason":"Connection refused"}',
    });

    sendAction.mockResolvedValueOnce({
      success: true,
      data: {
        sent: false,
        status: 'failure',
        testedAt: new Date('2026-10-15T12:02:00Z'),
      },
    });
    await makeCtrl().submitTestEmail();
    expect(setFeedback).toHaveBeenCalledWith({
      kind: 'error',
      message: 't:testDialog.failureGeneric',
    });

    // Rate limited & unexpected rejection
    sendAction.mockResolvedValueOnce({
      success: false,
      code: 'RATE_LIMITED',
      error: 'Too many requests',
    });
    await makeCtrl().submitTestEmail();
    expect(setFeedback).toHaveBeenCalledWith({
      kind: 'error',
      message: 't:errors.RATE_LIMITED',
    });

    sendAction.mockRejectedValueOnce(new Error('Network crash'));
    await makeCtrl().submitTestEmail();
    expect(setFeedback).toHaveBeenCalledWith({
      kind: 'error',
      message: 't:errors.INTERNAL_ERROR',
    });

    // Focus restoration
    const preventDefault = vi.fn();
    makeCtrl().handleCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalled();
    expect(focusSpy).toHaveBeenCalled();
    restoreFocusByTestId({ preventDefault } as unknown as Event, 'missing-id');
    vi.unstubAllGlobals();
  });
});
