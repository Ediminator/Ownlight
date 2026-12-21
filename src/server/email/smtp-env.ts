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

function nonEmpty(value: string | undefined): string | undefined {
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
  let host = '127.0.0.1';
  let port = 1025;
  let user: string | undefined;
  let pass: string | undefined;
  let fromEmail = 'noreply@example.com';
  let smtpSecure: 'true' | 'false' | undefined;
  let isProd = false;

  try {
    host = env.SMTP_HOST;
    port = env.SMTP_PORT;
    user = nonEmpty(env.SMTP_USER);
    pass = nonEmpty(env.SMTP_PASSWORD);
    fromEmail = env.SMTP_FROM;
    smtpSecure = env.SMTP_SECURE;
    isProd = env.NODE_ENV === 'production';
  } catch {
    host = nonEmpty(process.env.SMTP_HOST) ?? '127.0.0.1';
    port = Number(process.env.SMTP_PORT) || 1025;
    user = nonEmpty(process.env.SMTP_USER);
    pass = nonEmpty(process.env.SMTP_PASSWORD);
    fromEmail = nonEmpty(process.env.SMTP_FROM) ?? 'noreply@example.com';
    const rawSecure = process.env.SMTP_SECURE;
    smtpSecure = rawSecure === 'true' || rawSecure === 'false' ? rawSecure : undefined;
    isProd = process.env.NODE_ENV === 'production';
  }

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
