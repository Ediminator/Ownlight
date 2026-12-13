'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import {
  createQuestionnaireTemplateSchema,
  updateQuestionnaireTemplateActionSchema,
  duplicateQuestionnaireTemplateActionSchema,
  archiveQuestionnaireTemplateActionSchema,
} from './schema';
import {
  listQuestionnaireTemplates,
  getQuestionnaireTemplateById,
  createQuestionnaireTemplate,
  updateQuestionnaireTemplate,
  deleteQuestionnaireTemplate,
  QuestionnaireTemplateNotFoundError,
} from './template-repo';
import type { QuestionnaireActionResult } from './actions';

function safeRevalidateSettings(): void {
  const paths = [
    '/settings/questionnaires',
    '/en/settings/questionnaires',
    '/de/settings/questionnaires',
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
  if (error instanceof QuestionnaireTemplateNotFoundError) {
    return { success: false, code: 'NOT_FOUND', error: error.message };
  }
  if (isUniqueConstraintViolation(error)) {
    return {
      success: false,
      code: 'SLUG_TAKEN',
      error: 'A template with this slug already exists',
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

function deriveDuplicateName(sourceName: string): string {
  const suffix = ' (Copy)';
  const maxBaseLength = 150 - suffix.length;
  const trimmed = sourceName.trim();
  const base = trimmed.length > maxBaseLength ? trimmed.slice(0, maxBaseLength).trimEnd() : trimmed;
  return `${base}${suffix}`;
}

function deriveUniqueDuplicateSlug(sourceSlug: string, existingSlugs: ReadonlySet<string>): string {
  const suffix = '-copy';
  const maxBaseLength = 100 - suffix.length;
  const rawBase =
    sourceSlug.length > maxBaseLength
      ? sourceSlug.slice(0, maxBaseLength).replace(/-+$/, '')
      : sourceSlug;
  const baseCandidate = `${rawBase || 'template'}${suffix}`;
  if (!existingSlugs.has(baseCandidate)) {
    return baseCandidate;
  }

  for (let idx = 2; idx < 1000; idx += 1) {
    const numSuffix = `-${String(idx)}`;
    const maxPrefixLength = 100 - numSuffix.length;
    const prefix =
      baseCandidate.length > maxPrefixLength
        ? baseCandidate.slice(0, maxPrefixLength).replace(/-+$/, '')
        : baseCandidate;
    const candidate = `${prefix}${numSuffix}`;
    if (!existingSlugs.has(candidate)) {
      return candidate;
    }
  }

  return `${baseCandidate.slice(0, 88)}-${String(Date.now()).slice(-10)}`;
}

/**
 * Creates a new studio questionnaire template (AC-2, AC-5).
 * Strictly requires authenticated studio owner.
 */
export async function createQuestionnaireTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<QuestionnaireTemplate>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = createQuestionnaireTemplateSchema.safeParse(rawInput);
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
    const created = await createQuestionnaireTemplate(parsed.data, { auth, client }, client);
    logger.info(
      { templateId: created.id, version: created.version, outcome: 'created' },
      'Questionnaire template created',
    );
    safeRevalidateSettings();
    return { success: true, data: created };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to create questionnaire template');
  }
}

/**
 * Updates an existing studio questionnaire template, incrementing version cleanly
 * without altering existing questionnaire snapshots (AC-2, AC-5).
 * Strictly requires authenticated studio owner.
 */
export async function updateQuestionnaireTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<QuestionnaireTemplate>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = updateQuestionnaireTemplateActionSchema.safeParse(rawInput);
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
    const updated = await updateQuestionnaireTemplate(id, updateData, { auth, client }, client);
    logger.info(
      { templateId: updated.id, version: updated.version, outcome: 'updated' },
      'Questionnaire template updated',
    );
    safeRevalidateSettings();
    return { success: true, data: updated };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to update questionnaire template', id);
  }
}

/**
 * Duplicates an existing questionnaire template into a new active editable copy (AC-3, AC-5).
 * Strictly requires authenticated studio owner.
 */
export async function duplicateQuestionnaireTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<QuestionnaireTemplate>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = duplicateQuestionnaireTemplateActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  const { id, name, slug } = parsed.data;
  try {
    const source = await getQuestionnaireTemplateById(id, { auth, client }, client);
    const existingTemplates = await listQuestionnaireTemplates({}, { auth, client }, client);
    const existingSlugs = new Set(existingTemplates.map((tpl) => tpl.slug));

    const resolvedName = name ?? deriveDuplicateName(source.name);
    const resolvedSlug = slug ?? deriveUniqueDuplicateSlug(source.slug, existingSlugs);

    const duplicated = await createQuestionnaireTemplate(
      {
        name: resolvedName,
        slug: resolvedSlug,
        projectTypeKey: source.projectTypeKey,
        titleEn: source.titleEn,
        titleDe: source.titleDe,
        descriptionEn: source.descriptionEn,
        descriptionDe: source.descriptionDe,
        schemaJson: structuredClone(source.schemaJson),
        isSystem: false,
        isActive: true,
      },
      { auth, client },
      client,
    );

    logger.info(
      { templateId: duplicated.id, version: duplicated.version, outcome: 'duplicated' },
      'Questionnaire template duplicated',
    );
    safeRevalidateSettings();
    return { success: true, data: duplicated };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to duplicate questionnaire template', id);
  }
}

/**
 * Archives (`isActive = false`) or restores (`isActive = true`) a questionnaire template (AC-3, AC-5).
 * Strictly requires authenticated studio owner.
 */
export async function archiveQuestionnaireTemplateAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<QuestionnaireActionResult<{ id: string; isActive: boolean }>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = archiveQuestionnaireTemplateActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  const { id, isActive } = parsed.data;
  try {
    if (isActive) {
      const restored = await updateQuestionnaireTemplate(
        id,
        { isActive: true },
        { auth, client },
        client,
      );
      logger.info(
        { templateId: restored.id, version: restored.version, outcome: 'restored' },
        'Questionnaire template restored',
      );
      safeRevalidateSettings();
      return { success: true, data: { id: restored.id, isActive: true } };
    }

    const archived = await deleteQuestionnaireTemplate(id, { auth, client }, client);
    logger.info(
      { templateId: archived.id, version: archived.version, outcome: 'archived' },
      'Questionnaire template archived',
    );
    safeRevalidateSettings();
    return { success: true, data: { id: archived.id, isActive: false } };
  } catch (error) {
    return mapTemplateActionError(error, 'Failed to archive questionnaire template', id);
  }
}
