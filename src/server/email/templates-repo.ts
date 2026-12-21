import 'server-only';
import { eq, and, asc, sql, type SQL } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  emailTemplates,
  type EmailTemplate,
  type EmailTemplateCategory,
} from '@/server/db/schema/automations';
import { audit } from '@/server/audit';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import {
  createEmailTemplateSchema,
  updateEmailTemplateSchema,
  type CreateEmailTemplateInput,
  type UpdateEmailTemplateInput,
} from './templates-schema';

export class EmailTemplateNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Email template not found') {
    super(message);
    this.name = 'EmailTemplateNotFoundError';
  }
}

export interface ListEmailTemplatesOptions {
  category?: EmailTemplateCategory;
  activeOnly?: boolean;
}

/**
 * Lists studio email templates ordered by name.
 * Strictly requires authenticated studio owner.
 */
export async function listEmailTemplates(
  options?: ListEmailTemplatesOptions,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate[]> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const conditions = [];
  if (options?.activeOnly) {
    conditions.push(eq(emailTemplates.isActive, true));
  }
  if (options?.category) {
    conditions.push(eq(emailTemplates.category, options.category));
  }

  const query = client.select().from(emailTemplates);
  if (conditions.length > 0) {
    return query.where(and(...conditions)).orderBy(asc(emailTemplates.name));
  }

  return query.orderBy(asc(emailTemplates.name));
}

/**
 * Retrieves a single email template by UUID.
 * Strictly requires authenticated studio owner.
 */
export async function getEmailTemplateById(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [template] = await client
    .select()
    .from(emailTemplates)
    .where(eq(emailTemplates.id, id))
    .limit(1);

  if (!template) {
    throw new EmailTemplateNotFoundError(`Email template not found: ${id}`);
  }

  return template;
}

/**
 * Retrieves a single email template by unique slug.
 * Strictly requires authenticated studio owner.
 */
export async function getEmailTemplateBySlug(
  slug: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [template] = await client
    .select()
    .from(emailTemplates)
    .where(eq(emailTemplates.slug, slug))
    .limit(1);

  if (!template) {
    throw new EmailTemplateNotFoundError(`Email template not found with slug: ${slug}`);
  }

  return template;
}

/**
 * Creates a new studio email template (`isSystem: false`, `version: 1`) and emits
 * `email_template.created` audit event.
 * Strictly requires authenticated studio owner.
 */
export async function createEmailTemplate(
  rawInput: CreateEmailTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = createEmailTemplateSchema.parse(rawInput);

  const [created] = await client
    .insert(emailTemplates)
    .values({
      slug: validated.slug,
      name: validated.name,
      category: validated.category,
      description: validated.description ?? null,
      subjectEn: validated.subjectEn,
      subjectDe: validated.subjectDe,
      bodyEn: validated.bodyEn,
      bodyDe: validated.bodyDe,
      includeHtmlPart: validated.includeHtmlPart,
      version: 1,
      isSystem: false,
      isActive: validated.isActive,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create email template');
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'email_template.created',
      targetType: 'email_template',
      targetId: created.id,
      outcome: 'success',
      metadata: {
        template_id: created.id,
        slug: created.slug,
        category: created.category,
        version: created.version,
        include_html_part: created.includeHtmlPart,
        is_active: created.isActive,
      },
    },
    client,
  );

  return created;
}

/**
 * Updates an email template, atomically incrementing `version` in PostgreSQL whenever
 * subject, body, category, or `includeHtmlPart` changes, and emits `email_template.updated`.
 * Strictly requires authenticated studio owner.
 */
export async function updateEmailTemplate(
  id: string,
  rawInput: UpdateEmailTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = updateEmailTemplateSchema.parse(rawInput);

  const existing = await getEmailTemplateById(id, auth, client);
  const now = new Date();

  const updatePayload: {
    slug?: string;
    name?: string;
    category?: EmailTemplateCategory;
    description?: string | null;
    subjectEn?: string;
    subjectDe?: string;
    bodyEn?: string;
    bodyDe?: string;
    includeHtmlPart?: boolean;
    isActive?: boolean;
    version?: number | SQL<number>;
    updatedAt: Date;
  } = {
    updatedAt: now,
  };

  const changedFields: string[] = [];
  let shouldBumpVersion = false;

  if (validated.name !== undefined) {
    updatePayload.name = validated.name;
    changedFields.push('name');
  }
  if (validated.slug !== undefined) {
    updatePayload.slug = validated.slug;
    changedFields.push('slug');
  }
  if (validated.description !== undefined) {
    updatePayload.description = validated.description;
    changedFields.push('description');
  }
  if (validated.category !== undefined) {
    updatePayload.category = validated.category;
    changedFields.push('category');
    if (validated.category !== existing.category) {
      shouldBumpVersion = true;
    }
  }
  if (validated.subjectEn !== undefined) {
    updatePayload.subjectEn = validated.subjectEn;
    changedFields.push('subjectEn');
    if (validated.subjectEn !== existing.subjectEn) {
      shouldBumpVersion = true;
    }
  }
  if (validated.subjectDe !== undefined) {
    updatePayload.subjectDe = validated.subjectDe;
    changedFields.push('subjectDe');
    if (validated.subjectDe !== existing.subjectDe) {
      shouldBumpVersion = true;
    }
  }
  if (validated.bodyEn !== undefined) {
    updatePayload.bodyEn = validated.bodyEn;
    changedFields.push('bodyEn');
    if (validated.bodyEn !== existing.bodyEn) {
      shouldBumpVersion = true;
    }
  }
  if (validated.bodyDe !== undefined) {
    updatePayload.bodyDe = validated.bodyDe;
    changedFields.push('bodyDe');
    if (validated.bodyDe !== existing.bodyDe) {
      shouldBumpVersion = true;
    }
  }
  if (validated.includeHtmlPart !== undefined) {
    updatePayload.includeHtmlPart = validated.includeHtmlPart;
    changedFields.push('includeHtmlPart');
    if (validated.includeHtmlPart !== existing.includeHtmlPart) {
      shouldBumpVersion = true;
    }
  }
  if (validated.isActive !== undefined) {
    updatePayload.isActive = validated.isActive;
    changedFields.push('isActive');
  }

  if (shouldBumpVersion) {
    updatePayload.version = sql<number>`${emailTemplates.version} + 1`;
    changedFields.push('version');
  }

  const [updated] = await client
    .update(emailTemplates)
    .set(updatePayload)
    .where(eq(emailTemplates.id, id))
    .returning();

  if (!updated) {
    throw new EmailTemplateNotFoundError(`Email template not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'email_template.updated',
      targetType: 'email_template',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        template_id: updated.id,
        slug: updated.slug,
        category: updated.category,
        version: updated.version,
        include_html_part: updated.includeHtmlPart,
        is_active: updated.isActive,
        changed_fields: changedFields,
      },
    },
    client,
  );

  return updated;
}

/**
 * Soft-archives an email template (`isActive = false`) to preserve historical
 * `email_messages.email_template_id` lineage and emits `email_template.archived`.
 * Strictly requires authenticated studio owner.
 */
export async function archiveEmailTemplate(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  await getEmailTemplateById(id, auth, client);

  const [updated] = await client
    .update(emailTemplates)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    .where(eq(emailTemplates.id, id))
    .returning();

  if (!updated) {
    throw new EmailTemplateNotFoundError(`Email template not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'email_template.archived',
      targetType: 'email_template',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        template_id: updated.id,
        slug: updated.slug,
        category: updated.category,
        version: updated.version,
      },
    },
    client,
  );

  return updated;
}
