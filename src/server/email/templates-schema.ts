import { z } from 'zod';
import {
  EMAIL_TEMPLATE_CATEGORIES,
  type EmailTemplateCategory,
} from '@/server/db/schema/automations';

export { EMAIL_TEMPLATE_CATEGORIES, type EmailTemplateCategory };

export const EMAIL_TEMPLATE_SLUG_REGEX = /^[a-z0-9-]+$/;

export function isValidEmailTemplateSlug(value: string): boolean {
  return (
    EMAIL_TEMPLATE_SLUG_REGEX.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-') &&
    !value.includes('--')
  );
}

const slugSchema = z
  .string()
  .trim()
  .min(1, 'Slug is required')
  .max(100, 'Slug must not exceed 100 characters')
  .refine(
    isValidEmailTemplateSlug,
    'Slug must consist of lowercase alphanumeric words separated by single hyphens',
  );

const nonEmptyBodySchema = (label: string) =>
  z
    .string()
    .min(1, `${label} is required`)
    .max(20000, `${label} must not exceed 20,000 characters`)
    .refine((val) => val.trim().length > 0, `${label} cannot be blank`);

const optionalPreviewString = z.string().max(1000).nullable().optional();

export const emailTemplateCategorySchema = z.enum(EMAIL_TEMPLATE_CATEGORIES);

export const emailPreviewSampleDataSchema = z
  .object({
    client: z
      .object({
        name: optionalPreviewString,
        company: optionalPreviewString,
        email: optionalPreviewString,
        phone: optionalPreviewString,
        address: optionalPreviewString,
        city: optionalPreviewString,
        postal_code: optionalPreviewString,
        country: optionalPreviewString,
      })
      .strict()
      .optional(),
    project: z
      .object({
        title: optionalPreviewString,
        type: optionalPreviewString,
        stage: optionalPreviewString,
        price: optionalPreviewString,
        currency: optionalPreviewString,
        notes: optionalPreviewString,
      })
      .strict()
      .optional(),
    shoot: z
      .object({
        date: optionalPreviewString,
        time: optionalPreviewString,
        timezone: optionalPreviewString,
        location: optionalPreviewString,
        address: optionalPreviewString,
      })
      .strict()
      .optional(),
    package: z
      .object({
        name: optionalPreviewString,
        deliverables: optionalPreviewString,
        total: optionalPreviewString,
        subtotal: optionalPreviewString,
        tax: optionalPreviewString,
        addons: optionalPreviewString,
      })
      .strict()
      .optional(),
    studio: z
      .object({
        name: optionalPreviewString,
        owner_name: optionalPreviewString,
        email: optionalPreviewString,
        phone: optionalPreviewString,
        address: optionalPreviewString,
        tax_number: optionalPreviewString,
        vat_id: optionalPreviewString,
      })
      .strict()
      .optional(),
    contract: z
      .object({
        number: optionalPreviewString,
        issue_date: optionalPreviewString,
        valid_until: optionalPreviewString,
      })
      .strict()
      .optional(),
    questionnaire: z
      .object({
        title: optionalPreviewString,
        due_date: optionalPreviewString,
      })
      .strict()
      .optional(),
  })
  .strict();

export type EmailPreviewSampleData = z.infer<typeof emailPreviewSampleDataSchema>;

export const listEmailTemplatesSchema = z
  .object({
    category: emailTemplateCategorySchema.optional(),
    activeOnly: z.boolean().optional(),
  })
  .strict();

export type ListEmailTemplatesInput = z.input<typeof listEmailTemplatesSchema>;

export const createEmailTemplateSchema = z
  .object({
    slug: slugSchema,
    name: z
      .string()
      .trim()
      .min(1, 'Template name is required')
      .max(150, 'Template name must not exceed 150 characters'),
    category: emailTemplateCategorySchema.default('transactional'),
    description: z
      .string()
      .trim()
      .max(500, 'Description must not exceed 500 characters')
      .nullable()
      .optional(),
    subjectEn: z
      .string()
      .trim()
      .min(1, 'English subject is required')
      .max(200, 'English subject must not exceed 200 characters'),
    subjectDe: z
      .string()
      .trim()
      .min(1, 'German subject is required')
      .max(200, 'German subject must not exceed 200 characters'),
    bodyEn: nonEmptyBodySchema('English body'),
    bodyDe: nonEmptyBodySchema('German body'),
    includeHtmlPart: z.boolean().default(true),
    isActive: z.boolean().default(true),
  })
  .strict();

export type CreateEmailTemplateInput = z.input<typeof createEmailTemplateSchema>;
export type CreateEmailTemplateOutput = z.output<typeof createEmailTemplateSchema>;

export const updateEmailTemplateSchema = z
  .object({
    slug: slugSchema.optional(),
    name: z
      .string()
      .trim()
      .min(1, 'Template name is required')
      .max(150, 'Template name must not exceed 150 characters')
      .optional(),
    category: emailTemplateCategorySchema.optional(),
    description: z
      .string()
      .trim()
      .max(500, 'Description must not exceed 500 characters')
      .nullable()
      .optional(),
    subjectEn: z
      .string()
      .trim()
      .min(1, 'English subject is required')
      .max(200, 'English subject must not exceed 200 characters')
      .optional(),
    subjectDe: z
      .string()
      .trim()
      .min(1, 'German subject is required')
      .max(200, 'German subject must not exceed 200 characters')
      .optional(),
    bodyEn: nonEmptyBodySchema('English body').optional(),
    bodyDe: nonEmptyBodySchema('German body').optional(),
    includeHtmlPart: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateEmailTemplateInput = z.input<typeof updateEmailTemplateSchema>;
export type UpdateEmailTemplateOutput = z.output<typeof updateEmailTemplateSchema>;

export const updateEmailTemplateActionSchema = updateEmailTemplateSchema
  .extend({
    id: z.string().uuid('Template ID must be a valid UUID'),
  })
  .strict();

export type UpdateEmailTemplateActionInput = z.input<typeof updateEmailTemplateActionSchema>;

export const duplicateEmailTemplateActionSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
    name: z
      .string()
      .trim()
      .min(1, 'Template name is required')
      .max(150, 'Template name must not exceed 150 characters')
      .optional(),
    slug: slugSchema.optional(),
  })
  .strict();

export type DuplicateEmailTemplateActionInput = z.input<typeof duplicateEmailTemplateActionSchema>;

export const archiveEmailTemplateActionSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
  })
  .strict();

export type ArchiveEmailTemplateActionInput = z.input<typeof archiveEmailTemplateActionSchema>;

export const previewEmailTemplateSchema = z
  .object({
    templateId: z.string().uuid('Template ID must be a valid UUID').optional(),
    category: emailTemplateCategorySchema.optional(),
    subjectEn: z
      .string()
      .trim()
      .min(1, 'English subject is required')
      .max(200, 'English subject must not exceed 200 characters')
      .optional(),
    subjectDe: z
      .string()
      .trim()
      .min(1, 'German subject is required')
      .max(200, 'German subject must not exceed 200 characters')
      .optional(),
    bodyEn: nonEmptyBodySchema('English body').optional(),
    bodyDe: nonEmptyBodySchema('German body').optional(),
    includeHtmlPart: z.boolean().optional(),
    sampleData: emailPreviewSampleDataSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.templateId) {
      if (!data.subjectEn) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['subjectEn'],
          message: 'English subject is required when templateId is omitted',
        });
      }
      if (!data.subjectDe) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['subjectDe'],
          message: 'German subject is required when templateId is omitted',
        });
      }
      if (!data.bodyEn) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bodyEn'],
          message: 'English body is required when templateId is omitted',
        });
      }
      if (!data.bodyDe) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bodyDe'],
          message: 'German body is required when templateId is omitted',
        });
      }
    }
  });

export type PreviewEmailTemplateInput = z.input<typeof previewEmailTemplateSchema>;
export type PreviewEmailTemplateOutput = z.output<typeof previewEmailTemplateSchema>;
