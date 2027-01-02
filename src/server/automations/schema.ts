import { z } from 'zod';
import {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_RUN_STATUSES,
  EMAIL_TEMPLATE_CATEGORIES,
  EMAIL_MESSAGE_STATUSES,
  type AutomationTriggerType,
  type AutomationTriggerConfig,
  type AutomationActionConfig,
} from '@/server/db/schema/automations';
import { TIME_24H_PATTERN } from '@/lib/datetime/timezone';

export {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_RUN_STATUSES,
  EMAIL_TEMPLATE_CATEGORIES,
  EMAIL_MESSAGE_STATUSES,
  type AutomationTriggerType,
  type AutomationTriggerConfig,
  type AutomationActionConfig,
};

export const AUTOMATION_PROJECT_TYPES = [
  'wedding',
  'portrait',
  'commercial',
  'event',
  'video',
  'general',
] as const;
export type AutomationProjectType = (typeof AUTOMATION_PROJECT_TYPES)[number];

export const AUTOMATION_RECIPIENT_MODES = ['primary_contact', 'all_contacts', 'owner'] as const;
export type AutomationRecipientMode = (typeof AUTOMATION_RECIPIENT_MODES)[number];

export const automationTriggerTypeSchema = z.enum(AUTOMATION_TRIGGER_TYPES);
export const automationProjectTypeFilterSchema = z.enum(AUTOMATION_PROJECT_TYPES);
export const automationRecipientModeSchema = z.enum(AUTOMATION_RECIPIENT_MODES);

export const sendTimeLocalSchema = z
  .string()
  .trim()
  .regex(TIME_24H_PATTERN, 'sendTimeLocal must be a valid 24-hour HH:MM time (e.g. 09:00)');

export const stageChangedTriggerConfigSchema = z
  .object({
    fromStageId: z.string().uuid('fromStageId must be a valid UUID').nullable().optional(),
    toStageId: z.string().uuid('toStageId must be a valid UUID'),
  })
  .strict();

export const shootDateTriggerConfigSchema = z
  .object({
    offsetDays: z
      .number()
      .int('offsetDays must be an integer')
      .min(1, 'offsetDays must be at least 1')
      .max(365, 'offsetDays must not exceed 365'),
    sendTimeLocal: sendTimeLocalSchema.default('09:00'),
    primaryShootOnly: z.boolean().default(true),
  })
  .strict();

export const documentSignedTriggerConfigSchema = z
  .object({
    contractTemplateId: z
      .string()
      .uuid('contractTemplateId must be a valid UUID')
      .nullable()
      .optional(),
  })
  .strict();

export const questionnaireCompletedTriggerConfigSchema = z
  .object({
    questionnaireTemplateId: z
      .string()
      .uuid('questionnaireTemplateId must be a valid UUID')
      .nullable()
      .optional(),
  })
  .strict();

export const galleryDeliveryReadyTriggerConfigSchema = z.object({}).strict();

/**
 * Discriminated union binding every `triggerType` to its strict `triggerConfig` shape.
 */
export const automationTriggerSpecSchema = z.discriminatedUnion('triggerType', [
  z
    .object({
      triggerType: z.literal('stage_changed'),
      triggerConfig: stageChangedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      triggerType: z.literal('days_before_shoot'),
      triggerConfig: shootDateTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      triggerType: z.literal('days_after_shoot'),
      triggerConfig: shootDateTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      triggerType: z.literal('document_signed'),
      triggerConfig: documentSignedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      triggerType: z.literal('questionnaire_completed'),
      triggerConfig: questionnaireCompletedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      triggerType: z.literal('gallery_delivery_ready'),
      triggerConfig: galleryDeliveryReadyTriggerConfigSchema,
    })
    .strict(),
]);

export type AutomationTriggerSpec = z.output<typeof automationTriggerSpecSchema>;

export const sendEmailActionSchema = z
  .object({
    type: z.literal('send_email'),
    templateId: z.string().uuid('templateId must be a valid UUID'),
    recipientMode: automationRecipientModeSchema,
  })
  .strict();

export const createTaskActionSchema = z
  .object({
    type: z.literal('create_task'),
    title: z
      .string()
      .trim()
      .min(1, 'Task title is required')
      .max(255, 'Task title must not exceed 255 characters'),
    stageId: z.string().uuid('stageId must be a valid UUID').nullable().optional(),
    dueOffsetDays: z
      .number()
      .int('dueOffsetDays must be an integer')
      .min(-365, 'dueOffsetDays must be at least -365')
      .max(365, 'dueOffsetDays must not exceed 365')
      .nullable()
      .optional(),
  })
  .strict();

export const moveStageActionSchema = z
  .object({
    type: z.literal('move_stage'),
    targetStageId: z.string().uuid('targetStageId must be a valid UUID'),
  })
  .strict();

export const automationActionSchema = z.discriminatedUnion('type', [
  sendEmailActionSchema,
  createTaskActionSchema,
  moveStageActionSchema,
]);

export const automationActionsArraySchema = z
  .array(automationActionSchema)
  .min(1, 'At least one automation action is required')
  .max(5, 'At most 5 actions are allowed per automation');

const baseAutomationFields = {
  name: z
    .string()
    .trim()
    .min(1, 'Automation name is required')
    .max(150, 'Automation name must not exceed 150 characters'),
  description: z
    .string()
    .trim()
    .max(500, 'Description must not exceed 500 characters')
    .nullable()
    .optional(),
  isEnabled: z.boolean().default(false),
  projectTypeFilter: automationProjectTypeFilterSchema.nullable().optional(),
  actionsJson: automationActionsArraySchema,
};

export const createAutomationSchema = z.discriminatedUnion('triggerType', [
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('stage_changed'),
      triggerConfig: stageChangedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('days_before_shoot'),
      triggerConfig: shootDateTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('days_after_shoot'),
      triggerConfig: shootDateTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('document_signed'),
      triggerConfig: documentSignedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('questionnaire_completed'),
      triggerConfig: questionnaireCompletedTriggerConfigSchema,
    })
    .strict(),
  z
    .object({
      ...baseAutomationFields,
      triggerType: z.literal('gallery_delivery_ready'),
      triggerConfig: galleryDeliveryReadyTriggerConfigSchema,
    })
    .strict(),
]);

export type CreateAutomationInput = z.input<typeof createAutomationSchema>;
export type CreateAutomationOutput = z.output<typeof createAutomationSchema>;

export const updateAutomationSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Automation name is required')
      .max(150, 'Automation name must not exceed 150 characters')
      .optional(),
    description: z
      .string()
      .trim()
      .max(500, 'Description must not exceed 500 characters')
      .nullable()
      .optional(),
    isEnabled: z.boolean().optional(),
    triggerType: automationTriggerTypeSchema.optional(),
    triggerConfig: z.record(z.string(), z.unknown()).optional(),
    projectTypeFilter: automationProjectTypeFilterSchema.nullable().optional(),
    actionsJson: automationActionsArraySchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.triggerType !== undefined && data.triggerConfig === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['triggerConfig'],
        message: 'triggerConfig is required when triggerType is updated',
      });
      return;
    }
    if (data.triggerType !== undefined && data.triggerConfig !== undefined) {
      const check = automationTriggerSpecSchema.safeParse({
        triggerType: data.triggerType,
        triggerConfig: data.triggerConfig,
      });
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: issue.path,
            message: issue.message,
          });
        }
      }
    }
  });

export type UpdateAutomationInput = z.input<typeof updateAutomationSchema>;
export type UpdateAutomationOutput = z.output<typeof updateAutomationSchema>;

export const updateAutomationActionSchema = z
  .object({
    id: z.string().uuid('Automation ID must be a valid UUID'),
    name: z
      .string()
      .trim()
      .min(1, 'Automation name is required')
      .max(150, 'Automation name must not exceed 150 characters')
      .optional(),
    description: z
      .string()
      .trim()
      .max(500, 'Description must not exceed 500 characters')
      .nullable()
      .optional(),
    isEnabled: z.boolean().optional(),
    triggerType: automationTriggerTypeSchema.optional(),
    triggerConfig: z.record(z.string(), z.unknown()).optional(),
    projectTypeFilter: automationProjectTypeFilterSchema.nullable().optional(),
    actionsJson: automationActionsArraySchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.triggerType !== undefined && data.triggerConfig === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['triggerConfig'],
        message: 'triggerConfig is required when triggerType is updated',
      });
      return;
    }
    if (data.triggerType !== undefined && data.triggerConfig !== undefined) {
      const check = automationTriggerSpecSchema.safeParse({
        triggerType: data.triggerType,
        triggerConfig: data.triggerConfig,
      });
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: issue.path,
            message: issue.message,
          });
        }
      }
    }
  });

export type UpdateAutomationActionInput = z.input<typeof updateAutomationActionSchema>;

export const automationIdInputSchema = z
  .object({
    id: z.string().uuid('Automation ID must be a valid UUID'),
  })
  .strict();

export const cancelAutomationRunSchema = z
  .object({
    runId: z.string().uuid('Run ID must be a valid UUID'),
  })
  .strict();

export const retryAutomationRunSchema = z
  .object({
    runId: z.string().uuid('Run ID must be a valid UUID'),
  })
  .strict();

export const listAutomationsSchema = z
  .object({
    triggerType: automationTriggerTypeSchema.optional(),
    isEnabled: z.boolean().optional(),
    projectTypeFilter: automationProjectTypeFilterSchema.optional(),
  })
  .strict();

export type ListAutomationsInput = z.input<typeof listAutomationsSchema>;

export const listAutomationRunsSchema = z
  .object({
    automationId: z.string().uuid('automationId must be a valid UUID').optional(),
    projectId: z.string().uuid('projectId must be a valid UUID').optional(),
    clientId: z.string().uuid('clientId must be a valid UUID').optional(),
    status: z.enum(AUTOMATION_RUN_STATUSES).optional(),
    triggerType: automationTriggerTypeSchema.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(10_000).default(0),
  })
  .strict();

export type ListAutomationRunsInput = z.input<typeof listAutomationRunsSchema>;
export type ListAutomationRunsOutput = z.output<typeof listAutomationRunsSchema>;

export const listEmailMessagesSchema = z
  .object({
    clientId: z.string().uuid('clientId must be a valid UUID').optional(),
    projectId: z.string().uuid('projectId must be a valid UUID').optional(),
    automationRunId: z.string().uuid('automationRunId must be a valid UUID').optional(),
    emailTemplateId: z.string().uuid('emailTemplateId must be a valid UUID').optional(),
    category: z.enum(EMAIL_TEMPLATE_CATEGORIES).optional(),
    status: z.enum(EMAIL_MESSAGE_STATUSES).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(10_000).default(0),
  })
  .strict();

export type ListEmailMessagesInput = z.input<typeof listEmailMessagesSchema>;
export type ListEmailMessagesOutput = z.output<typeof listEmailMessagesSchema>;

export const simulateAutomationRuleSchema = z
  .object({
    automationId: z.string().uuid('automationId must be a valid UUID').optional(),
    name: z
      .string()
      .trim()
      .min(1, 'Automation name is required')
      .max(150, 'Automation name must not exceed 150 characters')
      .optional(),
    isEnabled: z.boolean().optional(),
    triggerType: automationTriggerTypeSchema.optional(),
    triggerConfig: z.record(z.string(), z.unknown()).optional(),
    projectTypeFilter: automationProjectTypeFilterSchema.nullable().optional(),
    actionsJson: automationActionsArraySchema.optional(),
    projectId: z.string().uuid('projectId must be a valid UUID').nullable().optional(),
    fromStageId: z.string().uuid('fromStageId must be a valid UUID').nullable().optional(),
    chainDepth: z.number().int().min(0).max(10).default(0),
    visitedAutomationIds: z.array(z.string().uuid()).max(20).default([]),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.automationId) {
      if (!data.triggerType) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['triggerType'],
          message: 'triggerType is required when automationId is omitted',
        });
      }
      if (!data.triggerConfig) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['triggerConfig'],
          message: 'triggerConfig is required when automationId is omitted',
        });
      }
      if (!data.actionsJson) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['actionsJson'],
          message: 'actionsJson is required when automationId is omitted',
        });
      }
    }

    if (data.triggerType !== undefined || data.triggerConfig !== undefined) {
      if (!data.triggerType || !data.triggerConfig) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [data.triggerType ? 'triggerConfig' : 'triggerType'],
          message: 'Both triggerType and triggerConfig must be provided together',
        });
        return;
      }
      const check = automationTriggerSpecSchema.safeParse({
        triggerType: data.triggerType,
        triggerConfig: data.triggerConfig,
      });
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: issue.path,
            message: issue.message,
          });
        }
      }
    }
  });

export type SimulateAutomationRuleInput = z.input<typeof simulateAutomationRuleSchema>;
export type SimulateAutomationRuleOutput = z.output<typeof simulateAutomationRuleSchema>;

/**
 * Validates `triggerConfig` strictly against the given `triggerType` using the
 * discriminated union schema.
 */
export function parseTriggerConfigForType(
  triggerType: AutomationTriggerType,
  triggerConfig: unknown,
): AutomationTriggerConfig {
  const parsed = automationTriggerSpecSchema.parse({
    triggerType,
    triggerConfig,
  });
  return parsed.triggerConfig;
}
