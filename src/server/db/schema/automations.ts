import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  text,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import { clients, clientContacts } from './clients';
import { projects, shoots } from './projects';

export const EMAIL_TEMPLATE_CATEGORIES = ['transactional', 'marketing'] as const;
export type EmailTemplateCategory = (typeof EMAIL_TEMPLATE_CATEGORIES)[number];

export const AUTOMATION_TRIGGER_TYPES = [
  'stage_changed',
  'days_before_shoot',
  'days_after_shoot',
  'document_signed',
  'questionnaire_completed',
  'gallery_delivery_ready',
] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

export const AUTOMATION_RUN_STATUSES = [
  'scheduled',
  'held',
  'pending',
  'processing',
  'succeeded',
  'skipped',
  'cancelled',
  'failed',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const EMAIL_MESSAGE_RECIPIENT_ROLES = ['primary_contact', 'contact', 'owner'] as const;
export type EmailMessageRecipientRole = (typeof EMAIL_MESSAGE_RECIPIENT_ROLES)[number];

export const EMAIL_MESSAGE_LOCALES = ['en', 'de'] as const;
export type EmailMessageLocale = (typeof EMAIL_MESSAGE_LOCALES)[number];

export const EMAIL_MESSAGE_STATUSES = ['queued', 'sent', 'suppressed', 'failed'] as const;
export type EmailMessageStatus = (typeof EMAIL_MESSAGE_STATUSES)[number];

export type AutomationTriggerConfig =
  | { fromStageId?: string | null; toStageId: string }
  | { offsetDays: number; sendTimeLocal: string; primaryShootOnly?: boolean }
  | { contractTemplateId?: string | null }
  | { questionnaireTemplateId?: string | null }
  | Record<string, never>;

export type AutomationActionConfig =
  | {
      type: 'send_email';
      templateId: string;
      recipientMode: 'primary_contact' | 'all_contacts' | 'owner';
    }
  | {
      type: 'create_task';
      title: string;
      stageId?: string | null;
      dueOffsetDays?: number | null;
    }
  | {
      type: 'move_stage';
      targetStageId: string;
    };

export interface AutomationActionResult {
  index: number;
  type: 'send_email' | 'create_task' | 'move_stage';
  status: 'succeeded' | 'skipped' | 'failed';
  reasonCode?: string;
  outboxId?: string;
  taskId?: string;
  emailMessageId?: string;
}

/**
 * Reusable bilingual studio email templates for transactional and marketing automations
 * (TASK-0097 / ADR-0021).
 */
export const emailTemplates = pgTable(
  'email_templates',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    slug: varchar('slug', { length: 100 }).notNull().unique(),
    name: varchar('name', { length: 150 }).notNull(),
    category: varchar('category', { length: 20 })
      .notNull()
      .default('transactional')
      .$type<EmailTemplateCategory>(),
    description: varchar('description', { length: 500 }),
    subjectEn: varchar('subject_en', { length: 200 }).notNull(),
    subjectDe: varchar('subject_de', { length: 200 }).notNull(),
    bodyEn: text('body_en').notNull(),
    bodyDe: text('body_de').notNull(),
    includeHtmlPart: boolean('include_html_part').notNull().default(true),
    version: integer('version').notNull().default(1),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('email_templates_category_check', sql`category IN ('transactional', 'marketing')`),
    index('email_templates_category_active_idx').on(table.category, table.isActive),
  ],
);

export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type NewEmailTemplate = typeof emailTemplates.$inferInsert;

/**
 * Studio-defined workflow automation rules mapping one trigger to one or more actions
 * (TASK-0098 / ADR-0021 §1.3). Paused/disabled by default per GDPR Art. 25.
 */
export const workflowAutomations = pgTable(
  'workflow_automations',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    name: varchar('name', { length: 150 }).notNull(),
    description: varchar('description', { length: 500 }),
    isEnabled: boolean('is_enabled').notNull().default(false),
    triggerType: varchar('trigger_type', { length: 32 }).notNull().$type<AutomationTriggerType>(),
    triggerConfig: jsonb('trigger_config').notNull().$type<AutomationTriggerConfig>(),
    projectTypeFilter: varchar('project_type_filter', { length: 40 }),
    actionsJson: jsonb('actions_json').notNull().$type<AutomationActionConfig[]>(),
    isSystem: boolean('is_system').notNull().default(false),
    pausedAt: timestamp('paused_at', { withTimezone: true, mode: 'date' }),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'workflow_automations_trigger_type_check',
      sql`trigger_type IN ('stage_changed', 'days_before_shoot', 'days_after_shoot', 'document_signed', 'questionnaire_completed', 'gallery_delivery_ready')`,
    ),
    index('workflow_automations_trigger_type_enabled_idx').on(table.triggerType, table.isEnabled),
  ],
);

export type WorkflowAutomation = typeof workflowAutomations.$inferSelect;
export type NewWorkflowAutomation = typeof workflowAutomations.$inferInsert;

/**
 * Materialized execution and scheduling log for workflow automation runs
 * (TASK-0098 / ADR-0021 §1.4).
 */
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    automationId: uuid('automation_id')
      .notNull()
      .references((): AnyPgColumn => workflowAutomations.id, { onDelete: 'cascade' }),
    automationNameSnapshot: varchar('automation_name_snapshot', { length: 150 }).notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    shootId: uuid('shoot_id').references((): AnyPgColumn => shoots.id, { onDelete: 'cascade' }),
    triggerType: varchar('trigger_type', { length: 32 }).notNull().$type<AutomationTriggerType>(),
    triggerEntityId: uuid('trigger_entity_id'),
    dedupeKey: varchar('dedupe_key', { length: 200 }).notNull(),
    status: varchar('status', { length: 24 }).notNull().$type<AutomationRunStatus>(),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true, mode: 'date' }).notNull(),
    shootStartsAtSnapshot: timestamp('shoot_starts_at_snapshot', {
      withTimezone: true,
      mode: 'date',
    }),
    chainId: uuid('chain_id').notNull(),
    chainDepth: integer('chain_depth').notNull().default(0),
    visitedAutomationIds: jsonb('visited_automation_ids')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<string[]>(),
    actionsResult: jsonb('actions_result')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<AutomationActionResult[]>(),
    skipReason: varchar('skip_reason', { length: 64 }),
    errorCode: varchar('error_code', { length: 64 }),
    errorSummary: varchar('error_summary', { length: 500 }),
    attempts: integer('attempts').notNull().default(0),
    executedAt: timestamp('executed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'automation_runs_status_check',
      sql`status IN ('scheduled', 'held', 'pending', 'processing', 'succeeded', 'skipped', 'cancelled', 'failed')`,
    ),
    check('automation_runs_chain_depth_check', sql`chain_depth >= 0 AND chain_depth <= 3`),
    uniqueIndex('automation_runs_dedupe_key_idx').on(table.dedupeKey),
    index('automation_runs_status_scheduled_for_idx').on(table.status, table.scheduledFor),
    index('automation_runs_project_id_idx').on(table.projectId),
    index('automation_runs_client_id_idx').on(table.clientId),
    index('automation_runs_automation_id_status_idx').on(table.automationId, table.status),
  ],
);

export type AutomationRun = typeof automationRuns.$inferSelect;
export type NewAutomationRun = typeof automationRuns.$inferInsert;

/**
 * Metadata-only email delivery log (TASK-0098 / ADR-0021 §1.5 / A6).
 * Strictly omits email bodies and plaintext recipient email addresses.
 */
export const emailMessages = pgTable(
  'email_messages',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references((): AnyPgColumn => clientContacts.id, {
      onDelete: 'set null',
    }),
    projectId: uuid('project_id').references((): AnyPgColumn => projects.id, {
      onDelete: 'set null',
    }),
    emailTemplateId: uuid('email_template_id').references((): AnyPgColumn => emailTemplates.id, {
      onDelete: 'set null',
    }),
    templateVersion: integer('template_version'),
    automationRunId: uuid('automation_run_id').references((): AnyPgColumn => automationRuns.id, {
      onDelete: 'set null',
    }),
    recipientRole: varchar('recipient_role', { length: 24 })
      .notNull()
      .$type<EmailMessageRecipientRole>(),
    category: varchar('category', { length: 20 }).notNull().$type<EmailTemplateCategory>(),
    locale: varchar('locale', { length: 10 }).notNull().$type<EmailMessageLocale>(),
    subjectPreview: varchar('subject_preview', { length: 200 }),
    status: varchar('status', { length: 20 }).notNull().$type<EmailMessageStatus>(),
    suppressionReason: varchar('suppression_reason', { length: 64 }),
    errorClass: varchar('error_class', { length: 64 }),
    providerMessageId: varchar('provider_message_id', { length: 255 }),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('email_messages_category_check', sql`category IN ('transactional', 'marketing')`),
    check('email_messages_status_check', sql`status IN ('queued', 'sent', 'suppressed', 'failed')`),
    check('email_messages_locale_check', sql`locale IN ('en', 'de')`),
    check(
      'email_messages_recipient_role_check',
      sql`recipient_role IN ('primary_contact', 'contact', 'owner')`,
    ),
    index('email_messages_client_id_created_at_idx').on(table.clientId, table.createdAt),
    index('email_messages_project_id_idx').on(table.projectId),
    index('email_messages_automation_run_id_idx').on(table.automationRunId),
  ],
);

export type EmailMessage = typeof emailMessages.$inferSelect;
export type NewEmailMessage = typeof emailMessages.$inferInsert;
