import { env } from '@/env';
import type { SmtpSecurityMode } from '@/server/db/schema/smtp-settings';

export interface SmtpResolvedConfig {
  source: 'db' | 'env';
  host: string;
  resolvedAddresses?: string[];
  port: number;
  securityMode: SmtpSecurityMode;
  user?: string;
  pass?: string;
  fromEmail: string;
  fromName?: string;
  replyToEmail?: string;
}

export function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Checks whether private/loopback SMTP hosts are explicitly permitted via env.
 */
export function isSmtpPrivateHostsAllowedFromEnv(): boolean {
  const raw = process.env.SMTP_ALLOW_PRIVATE_HOSTS;
  if (raw !== undefined) {
    return raw === 'true';
  }
  try {
    return env.SMTP_ALLOW_PRIVATE_HOSTS === 'true';
  } catch {
    return false;
  }
}

/**
 * Resolves fallback SMTP configuration from environment variables, honouring SMTP_SECURE.
 * Kept free of `server-only` and DB imports so pure unit tests and client-safe helpers
 * importing `@/server/auth/email` do not pull in server-only DB bindings prematurely.
 */
export function resolveEnvSmtpConfig(): SmtpResolvedConfig {
  let rawHost: string | undefined;
  let rawPort: unknown;
  let rawUser: string | undefined;
  let rawPass: string | undefined;
  let rawFrom: string | undefined;
  let rawSecure: string | undefined;
  let isProd = false;

  try {
    rawHost = env.SMTP_HOST;
    rawPort = env.SMTP_PORT;
    rawUser = env.SMTP_USER;
    rawPass = env.SMTP_PASSWORD;
    rawFrom = env.SMTP_FROM;
    rawSecure = env.SMTP_SECURE;
    isProd = env.NODE_ENV === 'production';
  } catch {
    rawHost = process.env.SMTP_HOST;
    rawPort = process.env.SMTP_PORT;
    rawUser = process.env.SMTP_USER;
    rawPass = process.env.SMTP_PASSWORD;
    rawFrom = process.env.SMTP_FROM;
    rawSecure = process.env.SMTP_SECURE;
    isProd = process.env.NODE_ENV === 'production';
  }

  const host = nonEmpty(rawHost) ?? '127.0.0.1';
  const parsedPort = Number(rawPort);
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 1025;
  const user = nonEmpty(rawUser);
  const pass = nonEmpty(rawPass);
  const fromEmail = nonEmpty(rawFrom) ?? 'noreply@example.com';
  const cleanedSecure = nonEmpty(rawSecure);
  const smtpSecure =
    cleanedSecure === 'true' || cleanedSecure === 'false' ? cleanedSecure : undefined;

  let securityMode: SmtpSecurityMode;
  if (smtpSecure === 'true') {
    securityMode = 'tls';
  } else if (smtpSecure === 'false') {
    securityMode = 'starttls';
  } else if (port === 465) {
    securityMode = 'tls';
  } else if (port === 1025 && !isProd) {
    securityMode = 'none';
  } else {
    securityMode = 'starttls';
  }

  return {
    source: 'env',
    host,
    port,
    securityMode,
    user,
    pass,
    fromEmail,
  };
}
