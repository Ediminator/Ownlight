import { z } from 'zod';
import {
  CONTRACT_STATUSES,
  CONTRACT_SIGNATURE_TYPES,
  type ContractStatus,
  type ContractSignatureType,
} from '@/server/db/schema/contracts';
import {
  CONTRACT_COUNTERSIGNATURE_MODES,
  type ContractCountersignatureMode,
} from '@/server/db/schema/studio-settings';
import { validateDrawnPngDataUri, validateTypedSignatureText } from './signature-validation';

export { CONTRACT_STATUSES, CONTRACT_SIGNATURE_TYPES, CONTRACT_COUNTERSIGNATURE_MODES };
export type { ContractStatus, ContractSignatureType, ContractCountersignatureMode };

export const contractStatusSchema = z.enum(CONTRACT_STATUSES);
export type ContractStatusInput = z.infer<typeof contractStatusSchema>;

export const contractSignatureTypeSchema = z.enum(CONTRACT_SIGNATURE_TYPES);
export type ContractSignatureTypeInput = z.infer<typeof contractSignatureTypeSchema>;

export const contractCountersignatureModeSchema = z.enum(CONTRACT_COUNTERSIGNATURE_MODES);
export type ContractCountersignatureModeInput = z.infer<typeof contractCountersignatureModeSchema>;

/**
 * Regex for kebab-case slugs: lower-case alphanumeric segments joined by single hyphens.
 */
export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Allowed contract language locales.
 */
export const CONTRACT_LOCALES = ['en', 'de'] as const;
export type ContractLocale = (typeof CONTRACT_LOCALES)[number];
export const contractLocaleSchema = z.enum(CONTRACT_LOCALES);

/**
 * Schema for creating a contract template (AC-1, AC-8).
 */
export const createContractTemplateSchema = z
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
      .regex(
        SLUG_REGEX,
        'Slug must consist of lowercase alphanumeric words separated by single hyphens',
      ),
    description: z.string().max(1000, 'Description too long').nullable().optional(),
    projectTypeKey: z.string().trim().max(40, 'Project type key too long').nullable().optional(),
    contentEn: z.string().min(1, 'English content is required'),
    contentDe: z.string().min(1, 'German content is required'),
    isDefault: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .strict();

export type CreateContractTemplateInput = z.input<typeof createContractTemplateSchema>;
export type CreateContractTemplateOutput = z.output<typeof createContractTemplateSchema>;

/**
 * Schema for updating an existing contract template (AC-2, AC-8).
 */
export const updateContractTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    slug: z.string().trim().min(1).max(100).regex(SLUG_REGEX).optional(),
    description: z.string().max(1000).nullable().optional(),
    projectTypeKey: z.string().trim().max(40).nullable().optional(),
    contentEn: z.string().min(1).optional(),
    contentDe: z.string().min(1).optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateContractTemplateInput = z.input<typeof updateContractTemplateSchema>;
export type UpdateContractTemplateOutput = z.output<typeof updateContractTemplateSchema>;

/**
 * Schema for updating an existing contract template via server action (AC-4).
 */
export const updateContractTemplateActionInputSchema = updateContractTemplateSchema
  .extend({
    id: z.string().uuid('Template ID must be a valid UUID'),
  })
  .strict();

export type UpdateContractTemplateActionInput = z.input<
  typeof updateContractTemplateActionInputSchema
>;

/**
 * Schema for archiving or restoring a contract template via server action (AC-5).
 */
export const archiveContractTemplateActionInputSchema = z
  .object({
    id: z.string().uuid('Template ID must be a valid UUID'),
    isActive: z.boolean().default(false),
  })
  .strict();

export type ArchiveContractTemplateActionInput = z.input<
  typeof archiveContractTemplateActionInputSchema
>;

/**
 * Schema for creating a contract draft (AC-5, AC-8).
 */
export const createContractDraftSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    clientId: z.string().uuid('Client ID must be a valid UUID'),
    templateId: z.string().uuid('Template ID must be a valid UUID').nullable().optional(),
    proposalId: z.string().uuid('Proposal ID must be a valid UUID').nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Contract title is required')
      .max(200, 'Contract title must not exceed 200 characters'),
    locale: contractLocaleSchema.default('en'),
    renderedBody: z.string().optional(),
    mergeValuesSnapshot: z.record(z.unknown()).optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000, 'Internal notes too long').nullable().optional(),
  })
  .strict();

export type CreateContractDraftInput = z.input<typeof createContractDraftSchema>;
export type CreateContractDraftOutput = z.output<typeof createContractDraftSchema>;

/**
 * Schema for updating an editable draft contract.
 */
export const updateContractDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    locale: contractLocaleSchema.optional(),
    templateId: z.string().uuid().nullable().optional(),
    proposalId: z.string().uuid().nullable().optional(),
    renderedBody: z.string().optional(),
    mergeValuesSnapshot: z.record(z.unknown()).optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000).nullable().optional(),
  })
  .strict();

export type UpdateContractDraftInput = z.input<typeof updateContractDraftSchema>;
export type UpdateContractDraftOutput = z.output<typeof updateContractDraftSchema>;

/**
 * Schema for voiding a contract.
 */
export const voidContractSchema = z
  .object({
    reason: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type VoidContractInput = z.input<typeof voidContractSchema>;

/**
 * Schema for saving (creating or updating) a draft contract via server action (TASK-0068).
 */
export const saveContractDraftSchema = z
  .object({
    id: z.string().uuid('Contract ID must be a valid UUID').optional(),
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    clientId: z.string().uuid('Client ID must be a valid UUID').optional(),
    templateId: z.string().uuid('Template ID must be a valid UUID').nullable().optional(),
    proposalId: z.string().uuid('Proposal ID must be a valid UUID').nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Contract title is required')
      .max(200, 'Contract title must not exceed 200 characters'),
    locale: contractLocaleSchema.default('en'),
    renderedBody: z.string().max(512_000, 'Contract body exceeds maximum length').optional(),
    clauses: z.string().max(512_000, 'Contract clauses exceed maximum length').optional(),
    mergeValuesSnapshot: z.record(z.unknown()).optional(),
    mergeOverrides: z.record(z.unknown()).optional(),
    validUntil: z.coerce.date().nullable().optional(),
    internalNotes: z.string().max(5000, 'Internal notes too long').nullable().optional(),
  })
  .strict();

export type SaveContractDraftInput = z.input<typeof saveContractDraftSchema>;
export type SaveContractDraftOutput = z.output<typeof saveContractDraftSchema>;

/**
 * Schema for sending a contract to a client (TASK-0068 / AC-1).
 */
export const sendContractSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    validityDays: z
      .number()
      .int('Validity days must be a whole number')
      .min(1, 'Validity days must be at least 1')
      .max(365, 'Validity days cannot exceed 365')
      .optional(),
    validUntil: z.coerce
      .date({ message: 'Valid expiration date is required' })
      .refine((date) => date.getTime() > Date.now(), {
        message: 'Expiration date must be in the future',
      })
      .optional(),
    mergeData: z.record(z.unknown()).optional(),
  })
  .strict();

export type SendContractInput = z.input<typeof sendContractSchema>;
export type SendContractOutput = z.output<typeof sendContractSchema>;

/**
 * Schema for sending a signing reminder email (TASK-0068 / AC-2, AC-5).
 */
export const sendContractReminderSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    token: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export type SendContractReminderInput = z.input<typeof sendContractReminderSchema>;
export type SendContractReminderOutput = z.output<typeof sendContractReminderSchema>;

/**
 * Schema for revoking a contract's active signing token (TASK-0068 / AC-3).
 */
export const revokeContractTokenSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type RevokeContractTokenInput = z.input<typeof revokeContractTokenSchema>;
export type RevokeContractTokenOutput = z.output<typeof revokeContractTokenSchema>;

/**
 * Schema for owner countersigning a client-signed contract (TASK-0068 / AC-9).
 */
export const countersignContractSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    studioSignerName: z.string().trim().min(1).max(200).optional(),
    studioSignerTitle: z.string().trim().max(100).optional(),
    studioSignatureData: z.string().max(350_000).optional(),
  })
  .strict();

export type CountersignContractInput = z.input<typeof countersignContractSchema>;
export type CountersignContractOutput = z.output<typeof countersignContractSchema>;

/**
 * Schema for voiding an unexecuted contract via server action (TASK-0068 / AC-8).
 */
export const voidContractActionSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    reason: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type VoidContractActionInput = z.input<typeof voidContractActionSchema>;
export type VoidContractActionOutput = z.output<typeof voidContractActionSchema>;

/**
 * Schema for loading an accepted proposal summary for the contract composer bridge (TASK-0069 / AC-1).
 */
export const getAcceptedProposalForContractSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
  })
  .strict();

export type GetAcceptedProposalForContractInput = z.input<
  typeof getAcceptedProposalForContractSchema
>;

/**
 * Schema for resolving the active public signing link for a sent contract (TASK-0071 / AC-2).
 */
export const getContractSigningLinkSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
  })
  .strict();

export type GetContractSigningLinkInput = z.input<typeof getContractSigningLinkSchema>;

/**
 * Schema for updating studio signing profile and contact details (AC-6, AC-8).
 */
export const updateStudioSigningProfileSchema = z
  .object({
    contractSignatoryName: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    contractSignatoryTitle: z
      .string()
      .trim()
      .max(100)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    contractCountersignatureMode: contractCountersignatureModeSchema.optional(),
    studioAddressLine1: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    studioAddressLine2: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    studioPostalCode: z
      .string()
      .trim()
      .max(20)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    studioCity: z
      .string()
      .trim()
      .max(100)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    studioCountryCode: z
      .string()
      .trim()
      .length(2, 'Country code must be exactly 2 characters (ISO 3166-1 alpha-2)')
      .toUpperCase()
      .optional(),
    studioPhone: z
      .string()
      .trim()
      .max(50)
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
    studioEmail: z
      .string()
      .trim()
      .max(255)
      .email('Invalid email address')
      .or(z.literal(''))
      .nullable()
      .optional()
      .transform((val) => (val === '' ? null : val)),
  })
  .strict();

export type UpdateStudioSigningProfileInput = z.input<typeof updateStudioSigningProfileSchema>;
export type UpdateStudioSigningProfileOutput = z.output<typeof updateStudioSigningProfileSchema>;

/**
 * Schema for client SES contract execution via public cookieless signing ceremony (TASK-0070 / AC-2, AC-3).
 */
export const signContractSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(1, 'Contract signing token is required')
      .max(256, 'Contract signing token exceeds maximum length'),
    signerName: z
      .string()
      .trim()
      .min(1, 'Full legal name is required')
      .max(200, 'Full legal name must not exceed 200 characters'),
    signerEmail: z
      .string()
      .trim()
      .email('Valid email address is required')
      .max(255, 'Email address must not exceed 255 characters'),
    signatureType: contractSignatureTypeSchema,
    signatureData: z
      .string()
      .min(1, 'Signature is required')
      .max(350_000, 'Signature payload exceeds maximum allowed size'),
    consentConfirmed: z.literal(true, {
      errorMap: () => ({
        message: 'You must confirm the eIDAS / BGB § 126b electronic signature acknowledgment',
      }),
    }),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.signatureType === 'drawn') {
      const check = validateDrawnPngDataUri(data.signatureData);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['signatureData'],
          message: check.reason ?? 'Invalid drawn signature payload',
        });
      }
      return;
    }

    const check = validateTypedSignatureText(data.signatureData);
    if (!check.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signatureData'],
        message: check.reason ?? 'Invalid typed signature payload',
      });
    }
  });

export type SignContractInput = z.input<typeof signContractSchema>;
export type SignContractOutput = z.output<typeof signContractSchema>;
