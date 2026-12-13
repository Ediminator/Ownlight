import { z } from 'zod';

/**
 * Keys explicitly forbidden anywhere in questionnaire schemas or answer payloads
 * to prevent prototype pollution attacks.
 */
export const FORBIDDEN_QUESTIONNAIRE_KEYS: readonly string[] = [
  '__proto__',
  'constructor',
  'prototype',
] as const;

export const FORBIDDEN_QUESTIONNAIRE_KEY_SET: ReadonlySet<string> = new Set(
  FORBIDDEN_QUESTIONNAIRE_KEYS,
);

export const ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export type QuestionnaireUploadMimeType = (typeof ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES)[number];

export const QUESTIONNAIRE_PROJECT_TYPE_KEYS = [
  'wedding',
  'portrait',
  'commercial',
  'event',
  'video',
  'general',
] as const;

export type QuestionnaireProjectTypeKey = (typeof QUESTIONNAIRE_PROJECT_TYPE_KEYS)[number];

export const REPEATABLE_GROUP_PRESET_KINDS = ['timeline', 'shot_list', 'custom'] as const;
export type RepeatableGroupPresetKind = (typeof REPEATABLE_GROUP_PRESET_KINDS)[number];

const FIELD_ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates that a YYYY-MM-DD string represents an actual Gregorian calendar date.
 */
export function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const parts = value.split('-');
  const year = Number(parts.at(0));
  const month = Number(parts.at(1));
  const day = Number(parts.at(2));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

const safeFieldIdSchema = z
  .string()
  .trim()
  .min(1, 'Field ID is required')
  .max(64, 'Field ID must not exceed 64 characters')
  .regex(FIELD_ID_PATTERN, 'Field ID must contain only letters, digits, underscores, or hyphens')
  .refine((val) => !FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(val), {
    message: 'Field ID cannot use reserved prototype property names',
  });

const safeOptionValueSchema = z
  .string()
  .trim()
  .min(1, 'Option value is required')
  .max(100, 'Option value must not exceed 100 characters')
  .refine((val) => !FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(val), {
    message: 'Option value cannot use reserved prototype property names',
  });

export const choiceOptionSchema = z
  .object({
    value: safeOptionValueSchema,
    label_en: z.string().trim().min(1).max(150),
    label_de: z.string().trim().min(1).max(150),
  })
  .strict();

export type QuestionnaireChoiceOption = z.infer<typeof choiceOptionSchema>;

function addDuplicateOptionValueIssue(
  options: readonly QuestionnaireChoiceOption[],
  basePath: readonly (string | number)[],
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [idx, opt] of options.entries()) {
    if (seen.has(opt.value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...basePath, 'options', idx, 'value'],
        message: `Duplicate option value "${opt.value}"`,
      });
    }
    seen.add(opt.value);
  }
}

const baseAnswerableFieldShape = {
  id: safeFieldIdSchema,
  label_en: z.string().trim().min(1).max(200),
  label_de: z.string().trim().min(1).max(200),
  help_en: z.string().trim().max(500).optional(),
  help_de: z.string().trim().max(500).optional(),
  required: z.boolean().default(false),
};

export const sectionFieldSchema = z
  .object({
    id: safeFieldIdSchema,
    type: z.literal('section'),
    title_en: z.string().trim().min(1).max(200),
    title_de: z.string().trim().min(1).max(200),
    description_en: z.string().trim().max(1000).optional(),
    description_de: z.string().trim().max(1000).optional(),
  })
  .strict();

export const shortTextFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('short_text'),
    maxLength: z.number().int().min(1).max(500).default(200),
    placeholder_en: z.string().trim().max(200).optional(),
    placeholder_de: z.string().trim().max(200).optional(),
  })
  .strict();

export const longTextFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('long_text'),
    maxLength: z.number().int().min(1).max(5000).default(2000),
    placeholder_en: z.string().trim().max(300).optional(),
    placeholder_de: z.string().trim().max(300).optional(),
  })
  .strict();

export const singleChoiceFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('single_choice'),
    options: z.array(choiceOptionSchema).min(1).max(50),
    allowOther: z.boolean().default(false),
  })
  .strict();

export const multiChoiceFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('multi_choice'),
    options: z.array(choiceOptionSchema).min(1).max(50),
    minSelections: z.number().int().min(0).max(50).optional(),
    maxSelections: z.number().int().min(1).max(50).optional(),
    allowOther: z.boolean().default(false),
  })
  .strict();

const isoDateStringSchema = z
  .string()
  .trim()
  .refine(isValidIsoCalendarDate, { message: 'Date must be a valid YYYY-MM-DD calendar date' });

export const dateFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('date'),
    minDate: isoDateStringSchema.optional(),
    maxDate: isoDateStringSchema.optional(),
  })
  .strict();

export const timeFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('time'),
    stepMinutes: z.number().int().min(1).max(60).optional(),
  })
  .strict();

/**
 * Repeatable group sub-fields are strictly flat scalar fields (no nested groups or uploads).
 */
export const repeatableSubFieldSchema = z.discriminatedUnion('type', [
  shortTextFieldSchema,
  longTextFieldSchema,
  timeFieldSchema,
  singleChoiceFieldSchema,
]);

export type RepeatableSubField = z.infer<typeof repeatableSubFieldSchema>;

export const repeatableGroupFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('repeatable_group'),
    presetKind: z.enum(REPEATABLE_GROUP_PRESET_KINDS).default('custom'),
    subFields: z.array(repeatableSubFieldSchema).min(1).max(20),
    minItems: z.number().int().min(0).max(5).default(0),
    maxItems: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export const fileUploadFieldSchema = z
  .object({
    ...baseAnswerableFieldShape,
    type: z.literal('file_upload'),
    allowedMimeTypes: z
      .array(z.enum(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES))
      .min(1)
      .max(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES.length),
    maxFiles: z.number().int().min(1).max(10).default(5),
    maxFileSizeMb: z.number().int().min(1).max(10).default(10),
  })
  .strict();

export const questionnaireFieldSchema = z.discriminatedUnion('type', [
  sectionFieldSchema,
  shortTextFieldSchema,
  longTextFieldSchema,
  singleChoiceFieldSchema,
  multiChoiceFieldSchema,
  dateFieldSchema,
  timeFieldSchema,
  repeatableGroupFieldSchema,
  fileUploadFieldSchema,
]);

export type QuestionnaireField = z.infer<typeof questionnaireFieldSchema>;

export const questionnaireFormSchema = z
  .object({
    version: z.number().int().min(1).default(1),
    fields: z.array(questionnaireFieldSchema).min(1).max(100),
  })
  .strict()
  .superRefine((form, ctx) => {
    const seenIds = new Set<string>();
    for (const [idx, field] of form.fields.entries()) {
      if (seenIds.has(field.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', idx, 'id'],
          message: `Duplicate field ID "${field.id}"`,
        });
      }
      seenIds.add(field.id);

      const fieldPath = ['fields', idx] as const;

      if (field.type === 'single_choice') {
        addDuplicateOptionValueIssue(field.options, fieldPath, ctx);
      } else if (field.type === 'multi_choice') {
        addDuplicateOptionValueIssue(field.options, fieldPath, ctx);
        if (
          field.minSelections !== undefined &&
          field.maxSelections !== undefined &&
          field.minSelections > field.maxSelections
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...fieldPath, 'minSelections'],
            message: 'minSelections cannot exceed maxSelections',
          });
        }
      } else if (field.type === 'date') {
        if (field.minDate && field.maxDate && field.minDate > field.maxDate) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...fieldPath, 'minDate'],
            message: 'minDate cannot be later than maxDate',
          });
        }
      } else if (field.type === 'repeatable_group') {
        if (field.minItems > field.maxItems) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...fieldPath, 'minItems'],
            message: 'minItems cannot exceed maxItems',
          });
        }
        const seenSubIds = new Set<string>();
        for (const [subIdx, sub] of field.subFields.entries()) {
          if (seenSubIds.has(sub.id)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...fieldPath, 'subFields', subIdx, 'id'],
              message: `Duplicate sub-field ID "${sub.id}"`,
            });
          }
          seenSubIds.add(sub.id);
          if (sub.type === 'single_choice') {
            addDuplicateOptionValueIssue(sub.options, [...fieldPath, 'subFields', subIdx], ctx);
          }
        }
      } else if (field.type === 'file_upload') {
        const uniqueMimes = new Set(field.allowedMimeTypes);
        if (uniqueMimes.size !== field.allowedMimeTypes.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...fieldPath, 'allowedMimeTypes'],
            message: 'allowedMimeTypes cannot contain duplicate MIME types',
          });
        }
      }
    }
  });

export type QuestionnaireFormSchema = z.infer<typeof questionnaireFormSchema>;
