import 'server-only';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { smtpSettings } from '@/server/db/schema/smtp-settings';
import { decryptSecret, parseMasterKey } from '@/server/crypto/vault';
import { env } from '@/env';
import {
  validateSmtpHostAndPort,
  isSmtpPrivateHostsAllowed,
  SmtpSsrfError,
  type ValidateSmtpHostAndPortOptions,
} from './smtp-ssrf';
import { resolveEnvSmtpConfig, type SmtpResolvedConfig } from './smtp-env';

export { resolveEnvSmtpConfig, type SmtpResolvedConfig };

export const SMTP_VAULT_PURPOSE = 'ownlight:vault:smtp' as const;

export interface ResolveSmtpConfigOptions extends ValidateSmtpHostAndPortOptions {
  masterKeyOverride?: string;
}

/**
 * Resolves the raw ENCRYPTION_KEY for SMTP credential encryption/decryption.
 * Unlike OAuth dev fallbacks, SMTP credentials NEVER fall back to AUTH_SECRET when
 * USE_PGLITE=true, guaranteeing fail-closed VaultConfigurationError behavior (AC-2).
 */
export function getSmtpMasterKeyRaw(masterKeyOverride?: string): string {
  if (masterKeyOverride !== undefined) {
    return masterKeyOverride;
  }
  if (process.env.ENCRYPTION_KEY !== undefined) {
    return process.env.ENCRYPTION_KEY;
  }
  if (process.env.NODE_ENV === 'test') {
    return '';
  }
  try {
    return env.ENCRYPTION_KEY ?? '';
  } catch {
    return '';
  }
}

/**
 * Resolves the active SMTP configuration:
 * - Reads enabled `smtp_settings` singleton row, validates SSRF/port guard, decrypts password via vault.ts.
 * - Falls back cleanly to `env.SMTP_*` when `smtp_settings` is absent or `is_enabled === false`.
 * - Fails closed on missing `ENCRYPTION_KEY`, decryption tampering, or SSRF violation.
 */
export async function resolveSmtpConfig(
  dbClient?: DbClient,
  options: ResolveSmtpConfigOptions = {},
): Promise<SmtpResolvedConfig> {
  const shouldSkipDbInPureUnitTest =
    !dbClient &&
    process.env.NODE_ENV === 'test' &&
    process.env.USE_PGLITE !== 'true' &&
    !process.env.DATABASE_URL;

  if (shouldSkipDbInPureUnitTest) {
    return resolveEnvSmtpConfig();
  }

  const client = dbClient ?? defaultDb;
  const rows = await client.select().from(smtpSettings).limit(1);
  const row = rows[0];

  if (!row?.isEnabled) {
    return resolveEnvSmtpConfig();
  }

  const allowPrivateHosts = options.allowPrivateHosts ?? isSmtpPrivateHostsAllowed();
  const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';

  const validated = await validateSmtpHostAndPort(row.host, row.port, {
    ...options,
    allowPrivateHosts,
    isProduction: isProd,
    requireDnsResolution: options.requireDnsResolution ?? true,
  });

  if (row.securityMode === 'none' && isProd && !allowPrivateHosts) {
    throw new SmtpSsrfError('Plaintext SMTP security mode "none" is not permitted in production.');
  }

  let pass: string | undefined;
  if (row.passwordEncrypted) {
    const masterKeyRaw = getSmtpMasterKeyRaw(options.masterKeyOverride);
    parseMasterKey(masterKeyRaw);
    pass = await decryptSecret(row.passwordEncrypted, SMTP_VAULT_PURPOSE, masterKeyRaw);
  }

  return {
    source: 'db',
    host: validated.host,
    resolvedAddresses: validated.resolvedAddresses,
    port: validated.port,
    securityMode: row.securityMode,
    user: row.username ?? undefined,
    pass,
    fromEmail: row.fromEmail,
    fromName: row.fromName ?? undefined,
    replyToEmail: row.replyToEmail ?? undefined,
  };
}
