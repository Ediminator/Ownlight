export * from './templates';
export * from './templates/appointment';
export * from './outbox';
export * from './outbox-processor';
export {
  sendEmail,
  getMailTransporter,
  resetMailTransporter,
  setTestTransporter,
  getTestTransporter,
  validateRecipientAddress,
  validateHeaderValue,
  type SendEmailOptions,
  type RecipientAddress,
  type SmtpSocketDependencies,
} from '@/server/auth/email';
export {
  validateSmtpHostAndPort,
  validateSmtpHostAndPortSync,
  SmtpSsrfError,
  type ValidateSmtpHostAndPortOptions,
  type ValidatedSmtpEndpoint,
} from './smtp-ssrf';
export {
  resolveSmtpConfig,
  resolveEnvSmtpConfig,
  getSmtpSettingsSummary,
  upsertSmtpSettings,
  clearSmtpSettings,
  testSmtpConnection,
  SmtpTestRateLimitError,
  SMTP_VAULT_PURPOSE,
  type SmtpResolvedConfig,
  type SmtpSettingsSummary,
  type UpsertSmtpSettingsInput,
  type TestSmtpConnectionInput,
  type TestSmtpConnectionResult,
} from './smtp-config';
