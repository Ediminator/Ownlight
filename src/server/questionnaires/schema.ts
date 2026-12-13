import { z } from 'zod';
import {
  QUESTIONNAIRE_LOCALES,
  QUESTIONNAIRE_STATUSES,
  type QuestionnaireLocale,
  type QuestionnaireStatus,
} from '@/server/db/schema/questionnaires';
import {
  ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES,
  QUESTIONNAIRE_PROJECT_TYPE_KEYS,
  questionnaireFormSchema,
  type QuestionnaireProjectTypeKey,
} from '@/lib/questionnaires/schema';

export {
  QUESTIONNAIRE_LOCALES,
  QUESTIONNAIRE_STATUSES,
  QUESTIONNAIRE_PROJECT_TYPE_KEYS,
  type QuestionnaireLocale,
  type QuestionnaireStatus,
  type QuestionnaireProjectTypeKey,
};

export const SLUG_REGEX = /^[a-z0-9-]+$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

function isValidKebabSlug(value: string): boolean {
  return (
    SLUG_REGEX.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-') &&
    !value.includes('--')
  );
}

export const questionnaireLocaleSchema = z.enum(QUESTIONNAIRE_LOCALES);
export const questionnaireStatusSchema = z.enum(QUESTIONNAIRE_STATUSES);
export const questionnaireProjectTypeKeySchema = z.enum(QUESTIONNAIRE_PROJECT_TYPE_KEYS);

export const createQuestionnaireTemplateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Template name is required')
      .max(150, 'Template name must not exceed 150 characters'),
    slug: z
      .string()
      .trim()
      .min(1, 'Slug is required')
      .max(100, 'Slug must not exceed 100 characters')
      .refine(
        isValidKebabSlug,
        'Slug must consist of lowercase alphanumeric words separated by single hyphens',
      ),
    projectTypeKey: questionnaireProjectTypeKeySchema.nullable().optional(),
    titleEn: z
      .string()
      .trim()
      .min(1, 'English title is required')
      .max(200, 'English title must not exceed 200 characters'),
    titleDe: z
      .string()
      .trim()
      .min(1, 'German title is required')
      .max(200, 'German title must not exceed 200 characters'),
    descriptionEn: z.string().max(2000, 'English description too long').nullable().optional(),
    descriptionDe: z.string().max(2000, 'German description too long').nullable().optional(),
    schemaJson: questionnaireFormSchema,
    isSystem: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .strict();

export type CreateQuestionnaireTemplateInput = z.input<typeof createQuestionnaireTemplateSchema>;
export type CreateQuestionnaireTemplateOutput = z.output<typeof createQuestionnaireTemplateSchema>;

export const updateQuestionnaireTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(
        isValidKebabSlug,
        'Slug must consist of lowercase alphanumeric words separated by single hyphens',
      )
      .optional(),
    projectTypeKey: questionnaireProjectTypeKeySchema.nullable().optional(),
    titleEn: z.string().trim().min(1).max(200).optional(),
    titleDe: z.string().trim().min(1).max(200).optional(),
    descriptionEn: z.string().max(2000).nullable().optional(),
    descriptionDe: z.string().max(2000).nullable().optional(),
    schemaJson: questionnaireFormSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateQuestionnaireTemplateInput = z.input<typeof updateQuestionnaireTemplateSchema>;
export type UpdateQuestionnaireTemplateOutput = z.output<typeof updateQuestionnaireTemplateSchema>;

export const updateQuestionnaireTemplateActionSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
    name: z.string().trim().min(1).max(150).optional(),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(
        isValidKebabSlug,
        'Slug must consist of lowercase alphanumeric words separated by single hyphens',
      )
      .optional(),
    projectTypeKey: questionnaireProjectTypeKeySchema.nullable().optional(),
    titleEn: z.string().trim().min(1).max(200).optional(),
    titleDe: z.string().trim().min(1).max(200).optional(),
    descriptionEn: z.string().max(2000).nullable().optional(),
    descriptionDe: z.string().max(2000).nullable().optional(),
    schemaJson: questionnaireFormSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateQuestionnaireTemplateActionInput = z.input<
  typeof updateQuestionnaireTemplateActionSchema
>;

export const duplicateQuestionnaireTemplateActionSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
    name: z
      .string()
      .trim()
      .min(1, 'Template name is required')
      .max(150, 'Template name must not exceed 150 characters')
      .optional(),
    slug: z
      .string()
      .trim()
      .min(1, 'Slug is required')
      .max(100, 'Slug must not exceed 100 characters')
      .refine(
        isValidKebabSlug,
        'Slug must consist of lowercase alphanumeric words separated by single hyphens',
      )
      .optional(),
  })
  .strict();

export type DuplicateQuestionnaireTemplateActionInput = z.input<
  typeof duplicateQuestionnaireTemplateActionSchema
>;

export const archiveQuestionnaireTemplateActionSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
    isActive: z.boolean().default(false),
  })
  .strict();

export type ArchiveQuestionnaireTemplateActionInput = z.input<
  typeof archiveQuestionnaireTemplateActionSchema
>;

export const createQuestionnaireDraftSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    clientId: z.string().uuid('Client ID must be a valid UUID').optional(),
    templateId: z.string().uuid('Template ID must be a valid UUID').nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Questionnaire title is required')
      .max(200, 'Questionnaire title must not exceed 200 characters')
      .optional(),
    description: z.string().max(2000, 'Description too long').nullable().optional(),
    locale: questionnaireLocaleSchema.default('en'),
    schemaSnapshot: questionnaireFormSchema.optional(),
    dueAt: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000, 'Internal notes too long').nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.templateId && !data.title) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['title'],
        message: 'Title is required when creating a questionnaire without a template',
      });
    }
    if (!data.templateId && !data.schemaSnapshot) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['schemaSnapshot'],
        message: 'schemaSnapshot is required when creating a questionnaire without a template',
      });
    }
  });

export type CreateQuestionnaireDraftInput = z.input<typeof createQuestionnaireDraftSchema>;
export type CreateQuestionnaireDraftOutput = z.output<typeof createQuestionnaireDraftSchema>;

export const updateQuestionnaireDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    locale: questionnaireLocaleSchema.optional(),
    schemaSnapshot: questionnaireFormSchema.optional(),
    dueAt: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000).nullable().optional(),
  })
  .strict();

export type UpdateQuestionnaireDraftInput = z.input<typeof updateQuestionnaireDraftSchema>;
export type UpdateQuestionnaireDraftOutput = z.output<typeof updateQuestionnaireDraftSchema>;

export const createQuestionnaireFileRecordSchema = z
  .object({
    id: z.string().uuid('File ID must be a valid UUID').optional(),
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    clientId: z.string().uuid('Client ID must be a valid UUID').optional(),
    fieldId: z.string().trim().min(1).max(64),
    originalFilename: z.string().trim().min(1).max(255),
    mimeType: z.enum(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES),
    byteSize: z
      .number()
      .int()
      .min(1)
      .max(10 * 1024 * 1024),
    sha256: z.string().regex(SHA256_HEX_REGEX, 'SHA-256 must be a 64-character hex string'),
    storageKey: z.string().trim().min(1).max(255),
    exifStripped: z.boolean().default(false),
  })
  .strict();

export type CreateQuestionnaireFileRecordInput = z.input<
  typeof createQuestionnaireFileRecordSchema
>;
export type CreateQuestionnaireFileRecordOutput = z.output<
  typeof createQuestionnaireFileRecordSchema
>;

export const createQuestionnaireActionSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    clientId: z.string().uuid('Client ID must be a valid UUID').optional(),
    templateId: z.string().uuid('Template ID must be a valid UUID').nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Questionnaire title is required')
      .max(200, 'Questionnaire title must not exceed 200 characters')
      .optional(),
    description: z.string().max(2000, 'Description too long').nullable().optional(),
    locale: questionnaireLocaleSchema.default('en'),
    schemaSnapshot: questionnaireFormSchema.optional(),
    dueAt: z.coerce.date().nullable().optional(),
    dueDate: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000, 'Internal notes too long').nullable().optional(),
  })
  .strict();

export type CreateQuestionnaireActionInput = z.input<typeof createQuestionnaireActionSchema>;
export type CreateQuestionnaireActionOutput = z.output<typeof createQuestionnaireActionSchema>;

export const updateQuestionnaireActionSchema = z
  .object({
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    locale: questionnaireLocaleSchema.optional(),
    schemaSnapshot: questionnaireFormSchema.optional(),
    dueAt: z.coerce.date().nullable().optional(),
    dueDate: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000).nullable().optional(),
  })
  .strict();

export type UpdateQuestionnaireActionInput = z.input<typeof updateQuestionnaireActionSchema>;
export type UpdateQuestionnaireActionOutput = z.output<typeof updateQuestionnaireActionSchema>;

export const sendQuestionnaireSchema = z
  .object({
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    dueAt: z.coerce.date().nullable().optional(),
    dueDate: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    validityDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

export type SendQuestionnaireInput = z.input<typeof sendQuestionnaireSchema>;
export type SendQuestionnaireOutput = z.output<typeof sendQuestionnaireSchema>;

export const questionnaireIdActionSchema = z
  .object({
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
  })
  .strict();

export type QuestionnaireIdActionInput = z.input<typeof questionnaireIdActionSchema>;

export const TIMELINE_SYNC_MODES = ['append', 'replace_all'] as const;
export type TimelineSyncMode = (typeof TIMELINE_SYNC_MODES)[number];

export const questionnaireTimelineSyncSchema = z
  .object({
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    shootId: z.string().uuid('Shoot ID must be a valid UUID'),
    mode: z.enum(TIMELINE_SYNC_MODES).default('append'),
  })
  .strict();

export type QuestionnaireTimelineSyncInput = z.input<typeof questionnaireTimelineSyncSchema>;
export type QuestionnaireTimelineSyncOutput = z.output<typeof questionnaireTimelineSyncSchema>;

export const saveQuestionnaireDraftSchema = z
  .object({
    token: z.string().trim().min(1, 'Questionnaire access token is required').max(256),
    answers: z.unknown(),
    expectedRevision: z.number().int().min(0),
  })
  .strict();

export type SaveQuestionnaireDraftInput = z.input<typeof saveQuestionnaireDraftSchema>;
export type SaveQuestionnaireDraftOutput = z.output<typeof saveQuestionnaireDraftSchema>;

export const submitQuestionnaireSchema = z
  .object({
    token: z.string().trim().min(1, 'Questionnaire access token is required').max(256),
    answers: z.unknown(),
    expectedRevision: z.number().int().min(0),
  })
  .strict();

export type SubmitQuestionnaireInput = z.input<typeof submitQuestionnaireSchema>;
export type SubmitQuestionnaireOutput = z.output<typeof submitQuestionnaireSchema>;

export const QUESTIONNAIRE_EXPORT_FORMATS = ['pdf', 'md', 'json'] as const;
export type QuestionnaireExportFormat = (typeof QUESTIONNAIRE_EXPORT_FORMATS)[number];

export const questionnaireExportFormatSchema = z.enum(QUESTIONNAIRE_EXPORT_FORMATS);
