import { z } from 'zod';
import {
  validateDrawnPngDataUri,
  validateTypedSignatureText,
} from '@/server/contracts/signature-validation';
import { CONTRACT_SIGNATURE_TYPES } from '@/server/db/schema/contracts';

export const PORTAL_MESSAGE_MAX_LENGTH = 4000;

/**
 * Normalizes line breaks (`\r\n`/`\r` -> `\n`), strips C0/C1 control characters
 * (preserving `\n` and `\t`), and trims surrounding whitespace for plain-text storage.
 */
export function sanitizePortalMessageBody(raw: string): string {
  return raw
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u0080-\u009F]/g, '')
    .trim();
}

export const projectPortalIdSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
  })
  .strict();

export type ProjectPortalIdInput = z.infer<typeof projectPortalIdSchema>;

export const rotatePortalLinkSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
  })
  .strict();

export type RotatePortalLinkInput = z.infer<typeof rotatePortalLinkSchema>;

export const updatePortalLinkSettingsInputSchema = z
  .object({
    isEnabled: z.boolean().optional(),
    magicLinkEnabled: z.boolean().optional(),
    expiresAt: z.coerce.date().nullable().optional(),
  })
  .strict();

export const updatePortalLinkSettingsSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    isEnabled: z.boolean().optional(),
    magicLinkEnabled: z.boolean().optional(),
    expiresAt: z.coerce.date().nullable().optional(),
  })
  .strict();

export type UpdatePortalLinkSettingsInput = z.input<typeof updatePortalLinkSettingsSchema>;
export type UpdatePortalLinkSettingsOutput = z.output<typeof updatePortalLinkSettingsSchema>;

const plainTextMessageBodySchema = z
  .string()
  .max(PORTAL_MESSAGE_MAX_LENGTH, 'Message must not exceed 4,000 characters')
  .transform((val) => sanitizePortalMessageBody(val))
  .refine((val) => val.length >= 1, 'Message body is required')
  .refine(
    (val) => val.length <= PORTAL_MESSAGE_MAX_LENGTH,
    'Message must not exceed 4,000 characters',
  );

export const sendOwnerPortalMessageSchema = z
  .object({
    projectId: z.string().uuid('Project ID must be a valid UUID'),
    body: plainTextMessageBodySchema,
  })
  .strict();

export type SendOwnerPortalMessageInput = z.input<typeof sendOwnerPortalMessageSchema>;
export type SendOwnerPortalMessageOutput = z.output<typeof sendOwnerPortalMessageSchema>;

export const sendPortalMessageSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
    body: plainTextMessageBodySchema,
    honeypot: z.string().max(500).optional(),
    website: z.string().max(500).optional(),
  })
  .strict();

export type SendPortalMessageInput = z.input<typeof sendPortalMessageSchema>;
export type SendPortalMessageOutput = z.output<typeof sendPortalMessageSchema>;

export const requestMagicLinkSchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(1, 'Email address is required')
      .max(254, 'Email address is too long')
      .email('Valid email address is required'),
    portalLinkId: z.string().uuid('Portal link ID must be a valid UUID').optional(),
    locale: z.enum(['en', 'de']).optional(),
    honeypot: z.string().max(500).optional(),
    website: z.string().max(500).optional(),
  })
  .strict();

export type RequestMagicLinkInput = z.input<typeof requestMagicLinkSchema>;
export type RequestMagicLinkOutput = z.output<typeof requestMagicLinkSchema>;

export const exchangePortalMagicLinkSchema = z
  .object({
    token: z.string().trim().min(1, 'Magic-link token is required').max(256),
  })
  .strict();

export type ExchangePortalMagicLinkInput = z.infer<typeof exchangePortalMagicLinkSchema>;

export const markPortalMessagesReadByClientSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export type MarkPortalMessagesReadByClientInput = z.infer<
  typeof markPortalMessagesReadByClientSchema
>;

const portalAcceptedOptionItemSchema = z
  .object({
    id: z.string().uuid('Option ID must be a valid UUID'),
    quantity: z.number().int().min(1, 'Quantity must be at least 1').default(1),
  })
  .strict();

export const portalAcceptProposalSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
    proposalId: z.string().uuid('Proposal ID must be a valid UUID'),
    acceptedByName: z
      .string()
      .trim()
      .min(1, 'Full name is required')
      .max(200, 'Name cannot exceed 200 characters'),
    acceptedByEmail: z
      .string()
      .trim()
      .email('Invalid email address')
      .max(255, 'Email cannot exceed 255 characters'),
    selectedOptions: z.array(portalAcceptedOptionItemSchema).optional().default([]),
    selectedOptionIds: z
      .union([
        z.array(z.string().uuid('Option ID must be a valid UUID')),
        z.array(portalAcceptedOptionItemSchema),
      ])
      .optional(),
    agreementConfirmed: z.boolean().optional().default(true),
  })
  .strict()
  .refine((data) => data.agreementConfirmed, {
    message: 'Agreement checkbox must be confirmed',
    path: ['agreementConfirmed'],
  });

export type PortalAcceptProposalInput = z.input<typeof portalAcceptProposalSchema>;
export type PortalAcceptProposalOutput = z.output<typeof portalAcceptProposalSchema>;

export const portalSignContractSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
    contractId: z.string().uuid('Contract ID must be a valid UUID'),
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
    signatureType: z.enum(CONTRACT_SIGNATURE_TYPES),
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

export type PortalSignContractInput = z.input<typeof portalSignContractSchema>;
export type PortalSignContractOutput = z.output<typeof portalSignContractSchema>;

export const portalSaveQuestionnaireDraftSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    expectedRevision: z.number().int().min(0, 'Revision must be a non-negative integer'),
    answers: z.record(z.unknown()),
  })
  .strict();

export type PortalSaveQuestionnaireDraftInput = z.input<typeof portalSaveQuestionnaireDraftSchema>;

export const portalSubmitQuestionnaireSchema = z
  .object({
    portalToken: z.string().trim().min(1).max(256).optional(),
    questionnaireId: z.string().uuid('Questionnaire ID must be a valid UUID'),
    expectedRevision: z.number().int().min(0, 'Revision must be a non-negative integer'),
    answers: z.record(z.unknown()),
  })
  .strict();

export type PortalSubmitQuestionnaireInput = z.input<typeof portalSubmitQuestionnaireSchema>;
