import { z } from 'zod';

export const CONTRACT_VALIDITY_MODES = ['7', '14', '30', 'custom'] as const;
export type ContractValidityMode = (typeof CONTRACT_VALIDITY_MODES)[number];

/**
 * Form validation schema for saving a contract draft in the composer (TASK-0069 / AC-4).
 */
export const contractComposerDraftSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Contract title is required')
      .max(200, 'Contract title must not exceed 200 characters'),
    locale: z.enum(['en', 'de']),
    templateId: z.string().uuid().nullable().optional(),
    proposalId: z.string().uuid().nullable().optional(),
    clauses: z
      .string()
      .trim()
      .min(1, 'Contract clauses are required')
      .max(512_000, 'Contract clauses exceed maximum length'),
    internalNotes: z
      .string()
      .max(5000, 'Internal notes cannot exceed 5000 characters')
      .nullable()
      .optional(),
  })
  .strict();

export type ContractComposerDraftFormValues = z.infer<typeof contractComposerDraftSchema>;

/**
 * Form validation schema for SendContractModal (TASK-0069 / AC-5).
 */
export const sendContractFormSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    validityMode: z.enum(CONTRACT_VALIDITY_MODES),
    validUntilDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid expiration date (YYYY-MM-DD) is required')
      .refine(
        (dateStr) => {
          const target = new Date(`${dateStr}T23:59:59.999Z`);
          return !Number.isNaN(target.getTime()) && target.getTime() > Date.now();
        },
        { message: 'Expiration date must be in the future' },
      ),
  })
  .strict();

export type SendContractFormValues = z.infer<typeof sendContractFormSchema>;

/**
 * Form validation schema for StudioCountersignModal (TASK-0069 / AC-6).
 */
export const countersignFormSchema = z
  .object({
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
    studioSignerName: z
      .string()
      .trim()
      .min(1, 'Studio signatory name is required')
      .max(200, 'Studio signatory name must not exceed 200 characters'),
    studioSignerTitle: z
      .string()
      .trim()
      .max(100, 'Studio signatory title must not exceed 100 characters')
      .optional(),
  })
  .strict();

export type CountersignFormValues = z.infer<typeof countersignFormSchema>;
