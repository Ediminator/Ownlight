'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { SMTP_SECURITY_MODES } from '@/server/db/schema/smtp-settings';
import { VaultConfigurationError, VaultDecryptionError } from '@/server/crypto/vault';
import { RateLimitUnavailableError } from '@/server/auth/rate-limiter';
import { logger } from '@/server/log';
import { SmtpSsrfError } from './smtp-ssrf';
import {
  clearSmtpSettings,
  getSmtpSettingsSummary,
  SmtpTestRateLimitError,
  testSmtpConnection,
  upsertSmtpSettings,
  type SmtpServiceOptions,
  type SmtpSettingsSummary,
  type TestSmtpConnectionResult,
} from './smtp-config';

export type SmtpActionResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      code:
        | 'UNAUTHENTICATED'
        | 'FORBIDDEN'
        | 'VALIDATION_FAILED'
        | 'SSRF_BLOCKED'
        | 'VAULT_ERROR'
        | 'RATE_LIMITED'
        | 'INTERNAL_ERROR';
      error: string;
      fields?: string[];
    };

export interface SmtpActionExecutionOptions extends SmtpServiceOptions {
  client?: DbClient;
  headers?: Headers | Record<string, string | undefined>;
}

const optionalNullableString = (maxLen: number) =>
  z.union([z.string().trim().max(maxLen), z.null()]).optional();

const optionalEmailOrEmpty = z
  .union([z.string().trim().email().max(255), z.literal(''), z.null()])
  .optional();

const saveSmtpSettingsSchema = z
  .object({
    isEnabled: z.boolean(),
    host: z.string().trim().min(1).max(255),
    port: z.coerce.number().int().min(1).max(65535),
    securityMode: z.enum(SMTP_SECURITY_MODES),
    username: optionalNullableString(255),
    password: z.string().max(500).optional(),
    clearPassword: z.boolean().optional(),
    fromName: optionalNullableString(150),
    fromEmail: z.string().trim().email().max(255),
    replyToEmail: optionalEmailOrEmpty,
  })
  .strict();

const candidateSmtpConfigSchema = z
  .object({
    host: z.string().trim().min(1).max(255),
    port: z.coerce.number().int().min(1).max(65535),
    securityMode: z.enum(SMTP_SECURITY_MODES),
    username: optionalNullableString(255),
    password: z.string().max(500).optional(),
    fromName: optionalNullableString(150),
    fromEmail: z.string().trim().email().max(255),
    replyToEmail: optionalEmailOrEmpty,
  })
  .strict();

const sendTestEmailSchema = z
  .object({
    recipientEmail: z.string().trim().email().max(255).optional(),
    locale: z.enum(['en', 'de']).optional(),
    candidate: candidateSmtpConfigSchema.optional(),
  })
  .strict()
  .optional();

function resolveExecutionOptions(clientOrOptions?: DbClient | SmtpActionExecutionOptions): {
  client: DbClient;
  headers?: Headers | Record<string, string | undefined>;
  serviceOptions: SmtpServiceOptions;
} {
  if (!clientOrOptions) {
    return { client: defaultDb, serviceOptions: {} };
  }
  if ('select' in clientOrOptions) {
    return { client: clientOrOptions, serviceOptions: {} };
  }
  const { client, headers, ...serviceOptions } = clientOrOptions;
  return {
    client: client ?? defaultDb,
    headers,
    serviceOptions,
  };
}

function safeRevalidate(targetPath = '/settings/emails'): void {
  try {
    revalidatePath(targetPath);
  } catch {
    // Ignore outside Next.js request context (unit/integration tests)
  }
}

function mapActionError<T>(err: unknown, context: string): SmtpActionResult<T> {
  if (err instanceof SmtpSsrfError) {
    return { success: false, code: 'SSRF_BLOCKED', error: err.message };
  }
  if (err instanceof VaultConfigurationError || err instanceof VaultDecryptionError) {
    return { success: false, code: 'VAULT_ERROR', error: err.message };
  }
  if (err instanceof SmtpTestRateLimitError) {
    return { success: false, code: 'RATE_LIMITED', error: err.message };
  }
  if (err instanceof RateLimitUnavailableError) {
    return { success: false, code: 'INTERNAL_ERROR', error: err.message };
  }
  const msg = err instanceof Error ? err.message : context;
  logger.error({ error: msg }, context);
  return { success: false, code: 'INTERNAL_ERROR', error: msg };
}

/**
 * Returns the current studio SMTP configuration summary without ever returning credentials (AC-2, AC-6).
 */
export async function getSmtpSettingsAction(
  clientOrOptions?: DbClient | SmtpActionExecutionOptions,
): Promise<SmtpActionResult<SmtpSettingsSummary>> {
  const { client, headers } = resolveExecutionOptions(clientOrOptions);
  try {
    await requireOwner({ client, headers });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  try {
    const summary = await getSmtpSettingsSummary(client);
    return { success: true, data: summary };
  } catch (err) {
    return mapActionError(err, 'Failed to load SMTP settings');
  }
}

/**
 * Validates, encrypts credentials, and saves studio SMTP settings (AC-1, AC-2, AC-3, AC-6).
 */
export async function saveSmtpSettingsAction(
  rawInput: unknown,
  clientOrOptions?: DbClient | SmtpActionExecutionOptions,
): Promise<SmtpActionResult<SmtpSettingsSummary>> {
  const { client, headers, serviceOptions } = resolveExecutionOptions(clientOrOptions);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client, headers });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = saveSmtpSettingsSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((issue) => issue.path.join('.')),
    };
  }

  try {
    const summary = await upsertSmtpSettings(parsed.data, auth.user.id, client, serviceOptions);
    safeRevalidate('/settings/emails');
    return { success: true, data: summary };
  } catch (err) {
    return mapActionError(err, 'Failed to save SMTP settings');
  }
}

/**
 * Clears saved DB SMTP settings so outbound delivery falls back to `env.SMTP_*` (AC-1, AC-6).
 */
export async function clearSmtpSettingsAction(
  clientOrOptions?: DbClient | SmtpActionExecutionOptions,
): Promise<SmtpActionResult<{ cleared: boolean }>> {
  const { client, headers } = resolveExecutionOptions(clientOrOptions);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client, headers });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  try {
    const result = await clearSmtpSettings(auth.user.id, client);
    safeRevalidate('/settings/emails');
    return { success: true, data: result };
  } catch (err) {
    return mapActionError(err, 'Failed to clear SMTP settings');
  }
}

/**
 * Sends a rate-limited, tracking-free SMTP test email and records the test status (AC-5, AC-6).
 */
export async function sendTestEmailAction(
  rawInput?: unknown,
  clientOrOptions?: DbClient | SmtpActionExecutionOptions,
): Promise<SmtpActionResult<TestSmtpConnectionResult>> {
  const { client, headers, serviceOptions } = resolveExecutionOptions(clientOrOptions);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client, headers });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
    }
    return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
  }

  const parsed = sendTestEmailSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((issue) => issue.path.join('.')),
    };
  }

  const recipientEmail = parsed.data?.recipientEmail ?? auth.user.email;
  try {
    const result = await testSmtpConnection(
      {
        recipientEmail,
        locale: parsed.data?.locale,
        candidate: parsed.data?.candidate,
      },
      auth.user.id,
      client,
      serviceOptions,
    );
    safeRevalidate('/settings/emails');
    return { success: true, data: result };
  } catch (err) {
    return mapActionError(err, 'Failed to send test email');
  }
}
