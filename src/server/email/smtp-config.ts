import 'server-only';
import { eq } from 'drizzle-orm';
import nodemailer, { type Transporter } from 'nodemailer';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  smtpSettings,
  type SmtpSecurityMode,
  type SmtpTestStatus,
} from '@/server/db/schema/smtp-settings';
import { decryptSecret, encryptSecret, parseMasterKey } from '@/server/crypto/vault';
import { consumeRateLimit } from '@/server/auth/rate-limiter';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import {
  buildNodemailerTransportOptions,
  getTestTransporter,
  resetMailTransporter,
  sendEmail,
  validateHeaderValue,
  validateRecipientAddress,
  type SmtpSocketDependencies,
} from '@/server/auth/email';
import {
  validateSmtpHostAndPort,
  isSmtpPrivateHostsAllowed,
  SmtpSsrfError,
  type ValidateSmtpHostAndPortOptions,
} from './smtp-ssrf';
import {
  getSmtpMasterKeyRaw,
  resolveEnvSmtpConfig,
  resolveSmtpConfig,
  SMTP_VAULT_PURPOSE,
  type ResolveSmtpConfigOptions,
  type SmtpResolvedConfig,
} from './smtp-resolver';

export {
  resolveSmtpConfig,
  resolveEnvSmtpConfig,
  SMTP_VAULT_PURPOSE,
  type ResolveSmtpConfigOptions,
  type SmtpResolvedConfig,
};

export const SMTP_TEST_RATE_LIMIT_MAX = 5;
export const SMTP_TEST_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export class SmtpTestRateLimitError extends Error {
  public readonly resetAt: Date;
  constructor(resetAt: Date) {
    super('Too many SMTP test emails requested. Please wait before trying again.');
    this.name = 'SmtpTestRateLimitError';
    this.resetAt = resetAt;
  }
}

export interface SmtpSettingsSummary {
  isConfigured: boolean;
  isEnabled: boolean;
  host: string;
  port: number;
  securityMode: SmtpSecurityMode;
  username: string | null;
  hasPassword: boolean;
  fromName: string | null;
  fromEmail: string;
  replyToEmail: string | null;
  lastTestedAt: Date | null;
  lastTestStatus: SmtpTestStatus | null;
  lastTestError: string | null;
  updatedAt: Date | null;
}

export interface UpsertSmtpSettingsInput {
  isEnabled: boolean;
  host: string;
  port: number;
  securityMode: SmtpSecurityMode;
  username?: string | null;
  password?: string;
  clearPassword?: boolean;
  fromName?: string | null;
  fromEmail: string;
  replyToEmail?: string | null;
}

export interface SmtpServiceOptions extends ValidateSmtpHostAndPortOptions {
  masterKeyOverride?: string;
  transporter?: Transporter;
  socketDeps?: SmtpSocketDependencies;
}

export interface TestSmtpConnectionInput {
  recipientEmail: string;
  locale?: 'en' | 'de';
  candidate?: {
    host: string;
    port: number;
    securityMode: SmtpSecurityMode;
    username?: string | null;
    password?: string;
    fromName?: string | null;
    fromEmail: string;
    replyToEmail?: string | null;
  };
}

export interface TestSmtpConnectionResult {
  sent: boolean;
  status: SmtpTestStatus;
  testedAt: Date;
  errorSummary?: string;
  errorClass?: string;
}

/**
 * Strips emails, URLs, and potential secret fragments from SMTP errors before persistence or logging.
 */
export function sanitizeSmtpError(err: unknown): { errorClass: string; summary: string } {
  const errorClass = err instanceof Error ? err.constructor.name : 'SmtpError';
  const raw = err instanceof Error ? err.message : String(err);

  const redacted = raw
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/https?:\/\/[^\s]+/g, '[REDACTED_URL]')
    .replace(/((?:password|pass|secret|token|key|auth))[:=]\s*[^\s]+/gi, '$1=[REDACTED]')
    .replace(/[\r\n\x00]+/g, ' ')
    .trim();

  return {
    errorClass: errorClass.slice(0, 64),
    summary: (redacted || errorClass).slice(0, 255),
  };
}

function sanitizeOptionalDisplayName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[\r\n\x00<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 150) : null;
}

function toSummary(row: typeof smtpSettings.$inferSelect | undefined): SmtpSettingsSummary {
  if (!row) {
    return {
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
  }

  return {
    isConfigured: true,
    isEnabled: row.isEnabled,
    host: row.host,
    port: row.port,
    securityMode: row.securityMode,
    username: row.username ?? null,
    hasPassword: Boolean(row.passwordEncrypted),
    fromName: row.fromName ?? null,
    fromEmail: row.fromEmail,
    replyToEmail: row.replyToEmail ?? null,
    lastTestedAt: row.lastTestedAt ?? null,
    lastTestStatus: row.lastTestStatus ?? null,
    lastTestError: row.lastTestError ?? null,
    updatedAt: row.updatedAt,
  };
}

/**
 * Returns the studio SMTP settings summary without ever returning encrypted or plaintext passwords.
 */
export async function getSmtpSettingsSummary(
  dbClient: DbClient = defaultDb,
): Promise<SmtpSettingsSummary> {
  const rows = await dbClient.select().from(smtpSettings).limit(1);
  return toSummary(rows[0]);
}

/**
 * Creates or updates the singleton `smtp_settings` configuration.
 * Enforces SSRF/port guard and encrypts non-empty passwords with ENCRYPTION_KEY (`ownlight:vault:smtp`).
 */
export async function upsertSmtpSettings(
  input: UpsertSmtpSettingsInput,
  actorId: string,
  dbClient: DbClient = defaultDb,
  options: SmtpServiceOptions = {},
): Promise<SmtpSettingsSummary> {
  const allowPrivateHosts = options.allowPrivateHosts ?? isSmtpPrivateHostsAllowed();
  const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';

  const validatedEndpoint = await validateSmtpHostAndPort(input.host, input.port, {
    ...options,
    allowPrivateHosts,
    isProduction: isProd,
    requireDnsResolution: options.requireDnsResolution ?? true,
  });

  if (input.securityMode === 'none' && isProd && !allowPrivateHosts) {
    throw new SmtpSsrfError('Plaintext SMTP security mode "none" is not permitted in production.');
  }

  const cleanFromEmail = validateRecipientAddress(input.fromEmail);
  const cleanFromName = sanitizeOptionalDisplayName(input.fromName);
  const cleanReplyTo =
    input.replyToEmail && input.replyToEmail.trim().length > 0
      ? validateRecipientAddress(input.replyToEmail)
      : null;
  const cleanUsername =
    input.username && input.username.trim().length > 0
      ? validateHeaderValue(input.username.trim(), 'username').slice(0, 255)
      : null;

  const existingRows = await dbClient.select().from(smtpSettings).limit(1);
  const existing = existingRows[0];

  let nextPasswordEncrypted = existing?.passwordEncrypted ?? null;
  if (input.password !== undefined && input.password.length > 0) {
    const masterKeyRaw = getSmtpMasterKeyRaw(options.masterKeyOverride);
    parseMasterKey(masterKeyRaw);
    nextPasswordEncrypted = await encryptSecret(input.password, SMTP_VAULT_PURPOSE, masterKeyRaw);
  } else if (input.clearPassword) {
    nextPasswordEncrypted = null;
  }

  const now = new Date();
  let savedRow: typeof smtpSettings.$inferSelect;

  if (existing) {
    const [updated] = await dbClient
      .update(smtpSettings)
      .set({
        isEnabled: input.isEnabled,
        host: validatedEndpoint.host,
        port: validatedEndpoint.port,
        securityMode: input.securityMode,
        username: cleanUsername,
        passwordEncrypted: nextPasswordEncrypted,
        fromName: cleanFromName,
        fromEmail: cleanFromEmail,
        replyToEmail: cleanReplyTo,
        updatedByActorId: actorId,
        updatedAt: now,
      })
      .where(eq(smtpSettings.id, existing.id))
      .returning();

    if (!updated) {
      throw new Error('Failed to update SMTP settings row.');
    }
    savedRow = updated;
  } else {
    const [inserted] = await dbClient
      .insert(smtpSettings)
      .values({
        isEnabled: input.isEnabled,
        host: validatedEndpoint.host,
        port: validatedEndpoint.port,
        securityMode: input.securityMode,
        username: cleanUsername,
        passwordEncrypted: nextPasswordEncrypted,
        fromName: cleanFromName,
        fromEmail: cleanFromEmail,
        replyToEmail: cleanReplyTo,
        updatedByActorId: actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to insert SMTP settings row.');
    }
    savedRow = inserted;
  }

  resetMailTransporter();

  await audit(
    {
      actorType: 'owner',
      actorId,
      action: 'smtp_settings.updated',
      targetType: 'smtp_settings',
      targetId: savedRow.id,
      outcome: 'success',
      metadata: {
        host: savedRow.host,
        port: savedRow.port,
        security_mode: savedRow.securityMode,
        is_enabled: savedRow.isEnabled,
      },
    },
    dbClient,
  );

  logger.info(
    { smtpSettingsId: savedRow.id, port: savedRow.port, securityMode: savedRow.securityMode },
    'Studio SMTP settings updated',
  );

  return toSummary(savedRow);
}

/**
 * Deletes saved DB SMTP settings so outbound mail falls back cleanly to `env.SMTP_*`.
 */
export async function clearSmtpSettings(
  actorId: string,
  dbClient: DbClient = defaultDb,
): Promise<{ cleared: boolean }> {
  const existingRows = await dbClient.select().from(smtpSettings).limit(1);
  const existing = existingRows[0];

  if (existing) {
    await dbClient.delete(smtpSettings).where(eq(smtpSettings.id, existing.id));
  }

  resetMailTransporter();

  if (existing) {
    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'smtp_settings.cleared',
        targetType: 'smtp_settings',
        targetId: existing.id,
        outcome: 'success',
        metadata: {
          host: existing.host,
          port: existing.port,
          security_mode: existing.securityMode,
          is_enabled: false,
        },
      },
      dbClient,
    );
    logger.info({ smtpSettingsId: existing.id }, 'Studio SMTP settings cleared');
  }

  return { cleared: Boolean(existing) };
}

function buildTestEmailContent(locale: 'en' | 'de'): { subject: string; text: string } {
  if (locale === 'de') {
    return {
      subject: 'Ownlight SMTP-Testnachricht',
      text: [
        'Dies ist eine automatische Testnachricht aus Ihren Ownlight SMTP-Einstellungen.',
        'Wenn Sie diese E-Mail erhalten haben, funktioniert Ihre ausgehende E-Mail-Konfiguration.',
      ].join('\n\n'),
    };
  }

  return {
    subject: 'Ownlight SMTP test message',
    text: [
      'This is an automated test message from your Ownlight SMTP settings.',
      'If you received this email, your outbound mail configuration is working.',
    ].join('\n\n'),
  };
}

/**
 * Sends a tracking-free test email (rate-limited to 5 / 15 min per owner),
 * updates `last_tested_*` status on `smtp_settings` if present, and records an audit event.
 */
export async function testSmtpConnection(
  input: TestSmtpConnectionInput,
  actorId: string,
  dbClient: DbClient = defaultDb,
  options: SmtpServiceOptions = {},
): Promise<TestSmtpConnectionResult> {
  const rl = await consumeRateLimit(
    `smtp_test:${actorId}`,
    SMTP_TEST_RATE_LIMIT_MAX,
    SMTP_TEST_RATE_LIMIT_WINDOW_MS,
    dbClient,
  );
  if (!rl.allowed) {
    throw new SmtpTestRateLimitError(rl.resetAt);
  }

  const recipientAddress = validateRecipientAddress(input.recipientEmail);
  const locale = input.locale ?? 'en';
  const allowPrivateHosts = options.allowPrivateHosts ?? isSmtpPrivateHostsAllowed();
  const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';

  const existingRows = await dbClient.select().from(smtpSettings).limit(1);
  const existing = existingRows[0];

  let resolvedConfig: SmtpResolvedConfig;

  if (input.candidate) {
    const validated = await validateSmtpHostAndPort(input.candidate.host, input.candidate.port, {
      ...options,
      allowPrivateHosts,
      isProduction: isProd,
      requireDnsResolution: options.requireDnsResolution ?? true,
    });
    if (input.candidate.securityMode === 'none' && isProd && !allowPrivateHosts) {
      throw new SmtpSsrfError(
        'Plaintext SMTP security mode "none" is not permitted in production.',
      );
    }

    let pass = input.candidate.password;
    if ((!pass || pass.length === 0) && existing?.passwordEncrypted) {
      const masterKeyRaw = getSmtpMasterKeyRaw(options.masterKeyOverride);
      parseMasterKey(masterKeyRaw);
      pass = await decryptSecret(existing.passwordEncrypted, SMTP_VAULT_PURPOSE, masterKeyRaw);
    }

    const trimmedCandidateUser = input.candidate.username?.trim();
    resolvedConfig = {
      source: 'db',
      host: validated.host,
      resolvedAddresses: validated.resolvedAddresses,
      port: validated.port,
      securityMode: input.candidate.securityMode,
      user:
        trimmedCandidateUser && trimmedCandidateUser.length > 0 ? trimmedCandidateUser : undefined,
      pass: pass && pass.length > 0 ? pass : undefined,
      fromEmail: validateRecipientAddress(input.candidate.fromEmail),
      fromName: sanitizeOptionalDisplayName(input.candidate.fromName) ?? undefined,
      replyToEmail:
        input.candidate.replyToEmail && input.candidate.replyToEmail.trim().length > 0
          ? validateRecipientAddress(input.candidate.replyToEmail)
          : undefined,
    };
  } else {
    resolvedConfig = await resolveSmtpConfig(dbClient, {
      ...options,
      requireDnsResolution: options.requireDnsResolution ?? true,
    });
  }

  const content = buildTestEmailContent(locale);
  const testedAt = new Date();
  const fromHeader = resolvedConfig.fromName
    ? `${resolvedConfig.fromName} <${resolvedConfig.fromEmail}>`
    : resolvedConfig.fromEmail;

  try {
    const activeTransporter =
      options.transporter ??
      getTestTransporter() ??
      nodemailer.createTransport(
        buildNodemailerTransportOptions(
          resolvedConfig,
          isProd,
          allowPrivateHosts,
          options.socketDeps,
        ),
      );

    await sendEmail({
      from: fromHeader,
      replyTo: resolvedConfig.replyToEmail,
      to: recipientAddress,
      subject: content.subject,
      text: content.text,
      headers: {
        'Auto-Submitted': 'auto-generated',
        Precedence: 'bulk',
        'X-Auto-Response-Suppress': 'All',
      },
      transporter: activeTransporter,
      dbClient,
    });

    if (existing) {
      await dbClient
        .update(smtpSettings)
        .set({
          lastTestedAt: testedAt,
          lastTestStatus: 'success',
          lastTestError: null,
          updatedAt: testedAt,
        })
        .where(eq(smtpSettings.id, existing.id));
    }

    resetMailTransporter();

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'smtp_settings.tested',
        targetType: 'smtp_settings',
        targetId: existing?.id ?? 'env',
        outcome: 'success',
        metadata: {
          host: resolvedConfig.host,
          port: resolvedConfig.port,
          security_mode: resolvedConfig.securityMode,
          is_enabled: Boolean(existing?.isEnabled),
          test_status: 'success',
        },
      },
      dbClient,
    );

    logger.info(
      {
        smtpSettingsId: existing?.id ?? 'env',
        port: resolvedConfig.port,
        securityMode: resolvedConfig.securityMode,
      },
      'SMTP test email sent successfully',
    );

    return {
      sent: true,
      status: 'success',
      testedAt,
    };
  } catch (err) {
    const sanitized = sanitizeSmtpError(err);

    if (existing) {
      await dbClient
        .update(smtpSettings)
        .set({
          lastTestedAt: testedAt,
          lastTestStatus: 'failure',
          lastTestError: sanitized.summary,
          updatedAt: testedAt,
        })
        .where(eq(smtpSettings.id, existing.id));
    }

    resetMailTransporter();

    await audit(
      {
        actorType: 'owner',
        actorId,
        action: 'smtp_settings.tested',
        targetType: 'smtp_settings',
        targetId: existing?.id ?? 'env',
        outcome: 'failure',
        metadata: {
          host: resolvedConfig.host,
          port: resolvedConfig.port,
          security_mode: resolvedConfig.securityMode,
          is_enabled: Boolean(existing?.isEnabled),
          test_status: 'failure',
          error_class: sanitized.errorClass,
        },
      },
      dbClient,
    );

    logger.warn(
      {
        smtpSettingsId: existing?.id ?? 'env',
        errorClass: sanitized.errorClass,
      },
      'SMTP test email delivery failed',
    );

    return {
      sent: false,
      status: 'failure',
      testedAt,
      errorSummary: sanitized.summary,
      errorClass: sanitized.errorClass,
    };
  }
}
