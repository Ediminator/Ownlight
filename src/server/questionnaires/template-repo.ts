import 'server-only';
import { eq, and, asc, isNull } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  questionnaireTemplates,
  type QuestionnaireTemplate,
  type NewQuestionnaireTemplate,
} from '@/server/db/schema/questionnaires';
import { audit } from '@/server/audit';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { QuestionnaireTemplateNotFoundError } from './errors';
import {
  createQuestionnaireTemplateSchema,
  updateQuestionnaireTemplateSchema,
  type CreateQuestionnaireTemplateInput,
  type UpdateQuestionnaireTemplateInput,
  type QuestionnaireProjectTypeKey,
} from './schema';

export { QuestionnaireTemplateNotFoundError };

export interface ListQuestionnaireTemplatesOptions {
  activeOnly?: boolean;
  projectTypeKey?: QuestionnaireProjectTypeKey | null;
}

/**
 * Lists questionnaire templates ordered by name.
 * Strictly requires authenticated studio owner.
 */
export async function listQuestionnaireTemplates(
  options?: ListQuestionnaireTemplatesOptions,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate[]> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const conditions = [];
  if (options?.activeOnly) {
    conditions.push(eq(questionnaireTemplates.isActive, true));
  }
  if (options?.projectTypeKey !== undefined) {
    if (options.projectTypeKey === null) {
      conditions.push(isNull(questionnaireTemplates.projectTypeKey));
    } else {
      conditions.push(eq(questionnaireTemplates.projectTypeKey, options.projectTypeKey));
    }
  }

  const query = client.select().from(questionnaireTemplates);
  if (conditions.length > 0) {
    return query.where(and(...conditions)).orderBy(asc(questionnaireTemplates.name));
  }

  return query.orderBy(asc(questionnaireTemplates.name));
}

/**
 * Retrieves a single questionnaire template by UUID.
 * Strictly requires authenticated studio owner.
 */
export async function getQuestionnaireTemplateById(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [template] = await client
    .select()
    .from(questionnaireTemplates)
    .where(eq(questionnaireTemplates.id, id))
    .limit(1);

  if (!template) {
    throw new QuestionnaireTemplateNotFoundError(`Questionnaire template not found: ${id}`);
  }

  return template;
}

/**
 * Retrieves a single questionnaire template by unique slug.
 * Strictly requires authenticated studio owner.
 */
export async function getQuestionnaireTemplateBySlug(
  slug: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);

  const [template] = await client
    .select()
    .from(questionnaireTemplates)
    .where(eq(questionnaireTemplates.slug, slug))
    .limit(1);

  if (!template) {
    throw new QuestionnaireTemplateNotFoundError(
      `Questionnaire template not found with slug: ${slug}`,
    );
  }

  return template;
}

/**
 * Creates a new questionnaire template and records `questionnaire_template.created` audit event.
 * Strictly requires authenticated studio owner.
 */
export async function createQuestionnaireTemplate(
  rawInput: CreateQuestionnaireTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = createQuestionnaireTemplateSchema.parse(rawInput);

  const [created] = await client
    .insert(questionnaireTemplates)
    .values({
      name: validated.name,
      slug: validated.slug,
      projectTypeKey: validated.projectTypeKey ?? null,
      titleEn: validated.titleEn,
      titleDe: validated.titleDe,
      descriptionEn: validated.descriptionEn ?? null,
      descriptionDe: validated.descriptionDe ?? null,
      schemaJson: structuredClone(validated.schemaJson),
      version: 1,
      isSystem: validated.isSystem,
      isActive: validated.isActive,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create questionnaire template');
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'questionnaire_template.created',
      targetType: 'questionnaire_template',
      targetId: created.id,
      outcome: 'success',
      metadata: {
        template_id: created.id,
        slug: created.slug,
        project_type_key: created.projectTypeKey ?? undefined,
        version: created.version,
        is_active: created.isActive,
      },
    },
    client,
  );

  return created;
}

/**
 * Updates an existing questionnaire template, incrementing `version` when schema, title,
 * or description changes without altering any existing `questionnaires.schema_snapshot`.
 * Strictly requires authenticated studio owner.
 */
export async function updateQuestionnaireTemplate(
  id: string,
  rawInput: UpdateQuestionnaireTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = updateQuestionnaireTemplateSchema.parse(rawInput);

  const existing = await getQuestionnaireTemplateById(id, auth, client);
  const now = new Date();

  const updatePayload: Partial<NewQuestionnaireTemplate> = {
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
  if (validated.projectTypeKey !== undefined) {
    updatePayload.projectTypeKey = validated.projectTypeKey;
    changedFields.push('projectTypeKey');
  }
  if (validated.titleEn !== undefined) {
    updatePayload.titleEn = validated.titleEn;
    changedFields.push('titleEn');
    shouldBumpVersion = true;
  }
  if (validated.titleDe !== undefined) {
    updatePayload.titleDe = validated.titleDe;
    changedFields.push('titleDe');
    shouldBumpVersion = true;
  }
  if (validated.descriptionEn !== undefined) {
    updatePayload.descriptionEn = validated.descriptionEn;
    changedFields.push('descriptionEn');
    shouldBumpVersion = true;
  }
  if (validated.descriptionDe !== undefined) {
    updatePayload.descriptionDe = validated.descriptionDe;
    changedFields.push('descriptionDe');
    shouldBumpVersion = true;
  }
  if (validated.schemaJson !== undefined) {
    updatePayload.schemaJson = structuredClone(validated.schemaJson);
    changedFields.push('schemaJson');
    shouldBumpVersion = true;
  }
  if (validated.isActive !== undefined) {
    updatePayload.isActive = validated.isActive;
    changedFields.push('isActive');
  }

  if (shouldBumpVersion) {
    updatePayload.version = existing.version + 1;
    changedFields.push('version');
  }

  const [updated] = await client
    .update(questionnaireTemplates)
    .set(updatePayload)
    .where(eq(questionnaireTemplates.id, id))
    .returning();

  if (!updated) {
    throw new QuestionnaireTemplateNotFoundError(`Questionnaire template not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'questionnaire_template.updated',
      targetType: 'questionnaire_template',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        template_id: updated.id,
        slug: updated.slug,
        version: updated.version,
        is_active: updated.isActive,
        changed_fields: changedFields,
      },
    },
    client,
  );

  return updated;
}

/**
 * Soft-deactivates a questionnaire template (`isActive = false`) and emits
 * `questionnaire_template.deleted` audit event.
 * Strictly requires authenticated studio owner.
 */
export async function deleteQuestionnaireTemplate(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  await getQuestionnaireTemplateById(id, auth, client);

  const [updated] = await client
    .update(questionnaireTemplates)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    .where(eq(questionnaireTemplates.id, id))
    .returning();

  if (!updated) {
    throw new QuestionnaireTemplateNotFoundError(`Questionnaire template not found: ${id}`);
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'questionnaire_template.deleted',
      targetType: 'questionnaire_template',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        template_id: updated.id,
        slug: updated.slug,
      },
    },
    client,
  );

  return updated;
}
