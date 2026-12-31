'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import type { EmailTemplate } from '@/server/db/schema/automations';
import { EmailTemplateNotFoundError } from './templates-repo';
import {
  listEmailTemplatesService,
  createEmailTemplateService,
  updateEmailTemplateService,
  duplicateEmailTemplateService,
  archiveEmailTemplateService,
  previewEmailTemplateService,
  type EmailTemplatePreviewResult,
} from './templates-service';
import {
  listEmailTemplatesSchema,
  createEmailTemplateSchema,
  updateEmailTemplateActionSchema,
  duplicateEmailTemplateActionSchema,
  archiveEmailTemplateActionSchema,
  previewEmailTemplateSchema,
} from './templates-schema';

export type EmailTemplateActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

function resolveDbClient(client?: DbClient): DbClient {
  if (client && typeof (client as { select?: unknown }).select === 'function') {
    return client;
  }
  return defaultDb;
}

function safeRevalidateSettings(): void {
  const paths = [
    '/settings/emails',
    '/en/settings/emails',
    '/de/settings/emails',
    '/settings/email-templates',
    '/en/settings/email-templates',
    '/de/settings/email-templates',
  ];
  for (const path of paths) {
    try {
      revalidatePath(path);
    } catch {
      // Ignore outside Next.js request context (e.g. unit/integration tests)
    }
  }
}

function mapAuthError(err: unknown): { success: false; code: string; error: string } {
  if (err instanceof ForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
  }
  return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
}

function formatValidationIssues(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: error.issues[0]?.message ?? 'Validation failed',
    fields: error.issues.map((issue) => issue.path.join('.')),
  };
}

function isUniqueConstraintViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (code === '23505') {
    return true;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object' && (cause as { code?: unknown }).code === '23505') {
    return true;
  }
  return false;
}

function mapTemplateActionError(
  error: unknown,
  logContext: string,
  templateId?: string,
): { success: false; code: string; error: string; fields?: string[] } {
  if (error instanceof EmailTemplateNotFoundError) {
    return { success: false, code: 'NOT_FOUND', error: error.message };
  }
  if (isUniqueConstraintViolation(error)) {
    return {
      success: false,
      code: 'SLUG_TAKEN',
      error: 'An email template with this slug already exists',
      fields: ['slug'],
    };
  }
  const msg = error instanceof Error ? error.message : logContext;
  logger.error({ templateId, error: msg }, logContext);
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: logContext,
  };
}

/**
 * Lists studio email templates (optionally filtered by category / activeOnly).
 * Strictly requires authenticated studio owner.
 */
export async function listEmailTemplatesAction(
  rawInput: unknown = {},
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<EmailTemplate[]>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = listEmailTemplatesSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const templates = await listEmailTemplatesService(
      parsed.data,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    return { success: true, data: templates };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to list email templates');
  }
}

/**
 * Creates a new studio email template (`isSystem: false`, `version: 1`).
 * Strictly requires authenticated studio owner.
 */
export async function createEmailTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<EmailTemplate>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = createEmailTemplateSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const created = await createEmailTemplateService(
      parsed.data,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    logger.info(
      {
        templateId: created.id,
        slug: created.slug,
        category: created.category,
        version: created.version,
        outcome: 'created',
      },
      'Email template created',
    );
    safeRevalidateSettings();
    return { success: true, data: created };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to create email template');
  }
}

/**
 * Updates an existing email template and increments `version` when content,
 * category, or `includeHtmlPart` changes.
 * Strictly requires authenticated studio owner.
 */
export async function updateEmailTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<EmailTemplate>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = updateEmailTemplateActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  const { id, ...updateData } = parsed.data;
  try {
    const updated = await updateEmailTemplateService(
      id,
      updateData,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    logger.info(
      {
        templateId: updated.id,
        slug: updated.slug,
        category: updated.category,
        version: updated.version,
        outcome: 'updated',
      },
      'Email template updated',
    );
    safeRevalidateSettings();
    return { success: true, data: updated };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to update email template', id);
  }
}

/**
 * Duplicates an email template into a new non-system, active copy at version 1.
 * Strictly requires authenticated studio owner.
 */
export async function duplicateEmailTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<EmailTemplate>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = duplicateEmailTemplateActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const duplicated = await duplicateEmailTemplateService(
      parsed.data,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    logger.info(
      {
        templateId: duplicated.id,
        slug: duplicated.slug,
        category: duplicated.category,
        version: duplicated.version,
        outcome: 'duplicated',
      },
      'Email template duplicated',
    );
    safeRevalidateSettings();
    return { success: true, data: duplicated };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to duplicate email template', parsed.data.id);
  }
}

/**
 * Soft-archives an email template (`isActive = false`).
 * Strictly requires authenticated studio owner.
 */
export async function archiveEmailTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<{ id: string; isActive: boolean }>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = archiveEmailTemplateActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  const { id } = parsed.data;
  try {
    const archived = await archiveEmailTemplateService(
      id,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    logger.info(
      {
        templateId: archived.id,
        slug: archived.slug,
        category: archived.category,
        version: archived.version,
        outcome: 'archived',
      },
      'Email template archived',
    );
    safeRevalidateSettings();
    return { success: true, data: { id: archived.id, isActive: archived.isActive } };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to archive email template', id);
  }
}

/**
 * Renders live EN/DE previews of an email template using the isomorphic dual-mode renderer.
 * Omits `html` when `includeHtmlPart === false`.
 * Strictly requires authenticated studio owner.
 */
export async function previewEmailTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<EmailTemplateActionResult<EmailTemplatePreviewResult>> {
  const resolvedClient = resolveDbClient(client);
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client: resolvedClient });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = previewEmailTemplateSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const preview = await previewEmailTemplateService(
      parsed.data,
      { auth, client: resolvedClient },
      resolvedClient,
    );
    return { success: true, data: preview };
  } catch (error) {
    return mapTemplateActionError(
      error,
      'Failed to preview email template',
      parsed.data.templateId,
    );
  }
}
