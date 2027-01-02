import {
  pgTable,
  uuid,
  varchar,
  integer,
  timestamp,
  jsonb,
  index,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import { leads } from './leads';
import { appointments } from './calendar';
import { proposals } from './proposals';
import { contracts } from './contracts';
import { questionnaires } from './questionnaires';
import { automationRuns, emailTemplates } from './automations';
import { portalLinks } from './portal';
import { galleries } from './galleries';

export const EMAIL_OUTBOX_KINDS = [
  'lead_auto_reply',
  'appointment_confirmation',
  'appointment_cancellation',
  'proposal_sent',
  'proposal_accepted_client',
  'proposal_accepted_owner',
  'contract_sent',
  'contract_reminder',
  'contract_signed_client',
  'contract_signed_owner',
  'questionnaire_sent',
  'questionnaire_reminder',
  'questionnaire_submitted_client',
  'questionnaire_submitted_owner',
  'automation_email',
  'portal_invite',
  'portal_magic_link',
  'portal_message_client',
  'portal_message_owner',
  'gallery_ready',
  'gallery_proofing_submitted',
  'gallery_comment_owner',
] as const;
export type EmailOutboxKind = (typeof EMAIL_OUTBOX_KINDS)[number];

export const EMAIL_OUTBOX_STATUSES = ['PENDING', 'PROCESSING', 'FAILED'] as const;
export type EmailOutboxStatus = (typeof EMAIL_OUTBOX_STATUSES)[number];

/**
 * Transactional Email Outbox table (TASK-0030 / TASK-0041 / TASK-0060 / TASK-0068 / TASK-0080 / ADR-0015 §7 / ADR-0018 §5 / ADR-0019 §5.2 / ADR-0020 §7).
 * Ephemeral queue for transactional email dispatch with zero copied PII.
 */
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    kind: varchar('kind', { length: 48 }).notNull().$type<EmailOutboxKind>(),
    leadId: uuid('lead_id').references((): AnyPgColumn => leads.id, { onDelete: 'cascade' }),
    appointmentId: uuid('appointment_id').references((): AnyPgColumn => appointments.id, {
      onDelete: 'cascade',
    }),
    proposalId: uuid('proposal_id').references((): AnyPgColumn => proposals.id, {
      onDelete: 'cascade',
    }),
    contractId: uuid('contract_id').references((): AnyPgColumn => contracts.id, {
      onDelete: 'cascade',
    }),
    questionnaireId: uuid('questionnaire_id').references((): AnyPgColumn => questionnaires.id, {
      onDelete: 'cascade',
    }),
    automationRunId: uuid('automation_run_id').references((): AnyPgColumn => automationRuns.id, {
      onDelete: 'cascade',
    }),
    emailTemplateId: uuid('email_template_id').references((): AnyPgColumn => emailTemplates.id, {
      onDelete: 'set null',
    }),
    portalLinkId: uuid('portal_link_id').references((): AnyPgColumn => portalLinks.id, {
      onDelete: 'cascade',
    }),
    galleryId: uuid('gallery_id').references((): AnyPgColumn => galleries.id, {
      onDelete: 'cascade',
    }),
    recipient: varchar('recipient', { length: 255 }),
    payload: jsonb('payload').$type<Record<string, unknown> | null>(),
    status: varchar('status', { length: 20 })
      .notNull()
      .default('PENDING')
      .$type<EmailOutboxStatus>(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lastError: varchar('last_error', { length: 500 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'email_outbox_kind_check',
      sql`kind IN ('lead_auto_reply', 'appointment_confirmation', 'appointment_cancellation', 'proposal_sent', 'proposal_accepted_client', 'proposal_accepted_owner', 'contract_sent', 'contract_reminder', 'contract_signed_client', 'contract_signed_owner', 'questionnaire_sent', 'questionnaire_reminder', 'questionnaire_submitted_client', 'questionnaire_submitted_owner', 'automation_email', 'portal_invite', 'portal_magic_link', 'portal_message_client', 'portal_message_owner', 'gallery_ready', 'gallery_proofing_submitted', 'gallery_comment_owner')`,
    ),
    check('email_outbox_status_check', sql`status IN ('PENDING', 'PROCESSING', 'FAILED')`),
    index('email_outbox_status_next_attempt_idx').on(table.status, table.nextAttemptAt),
    index('email_outbox_appointment_id_idx').on(table.appointmentId),
    index('email_outbox_proposal_id_idx').on(table.proposalId),
    index('email_outbox_contract_id_idx').on(table.contractId),
    index('email_outbox_questionnaire_id_idx').on(table.questionnaireId),
    index('email_outbox_automation_run_id_idx').on(table.automationRunId),
    index('email_outbox_email_template_id_idx').on(table.emailTemplateId),
    index('email_outbox_portal_link_id_idx').on(table.portalLinkId),
    index('email_outbox_gallery_id_idx').on(table.galleryId),
  ],
);

export const email_outbox = emailOutbox;
export type EmailOutboxItem = typeof emailOutbox.$inferSelect;
export type NewEmailOutboxItem = typeof emailOutbox.$inferInsert;
