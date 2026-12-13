import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  text,
  timestamp,
  index,
  uniqueIndex,
  check,
  jsonb,
} from 'drizzle-orm/pg-core';
import { sql, relations } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import type {
  QuestionnaireFormSchema,
  QuestionnaireProjectTypeKey,
} from '@/lib/questionnaires/schema';
import { projects } from './projects';
import { clients } from './clients';

export const QUESTIONNAIRE_LOCALES = ['en', 'de'] as const;
export type QuestionnaireLocale = (typeof QUESTIONNAIRE_LOCALES)[number];

export const QUESTIONNAIRE_STATUSES = [
  'draft',
  'sent',
  'in_progress',
  'completed',
  'expired',
  'archived',
] as const;
export type QuestionnaireStatus = (typeof QUESTIONNAIRE_STATUSES)[number];

/**
 * Questionnaire templates table (TASK-0077 / ADR-0020 §1.1).
 * Reusable bilingual studio questionnaire templates with versioned form schemas.
 */
export const questionnaireTemplates = pgTable(
  'questionnaire_templates',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    name: varchar('name', { length: 150 }).notNull(),
    slug: varchar('slug', { length: 100 }).notNull().unique(),
    projectTypeKey: varchar('project_type_key', {
      length: 40,
    }).$type<QuestionnaireProjectTypeKey | null>(),
    titleEn: varchar('title_en', { length: 200 }).notNull(),
    titleDe: varchar('title_de', { length: 200 }).notNull(),
    descriptionEn: text('description_en'),
    descriptionDe: text('description_de'),
    schemaJson: jsonb('schema_json').notNull().$type<QuestionnaireFormSchema>(),
    version: integer('version').notNull().default(1),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('questionnaire_templates_slug_idx').on(table.slug),
    index('questionnaire_templates_project_type_key_idx').on(table.projectTypeKey),
  ],
);

export type QuestionnaireTemplate = typeof questionnaireTemplates.$inferSelect;
export type NewQuestionnaireTemplate = typeof questionnaireTemplates.$inferInsert;

/**
 * Questionnaires table (TASK-0077 / ADR-0020 §1.2).
 * Project-scoped questionnaire instances with frozen schema snapshots and revocable tokens.
 */
export const questionnaires = pgTable(
  'questionnaires',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    templateId: uuid('template_id').references(() => questionnaireTemplates.id, {
      onDelete: 'set null',
    }),
    templateVersion: integer('template_version'),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    locale: varchar('locale', { length: 10 }).notNull().default('en').$type<QuestionnaireLocale>(),
    status: varchar('status', { length: 24 })
      .notNull()
      .default('draft')
      .$type<QuestionnaireStatus>(),
    schemaSnapshot: jsonb('schema_snapshot').notNull().$type<QuestionnaireFormSchema>(),
    schemaSha256: varchar('schema_sha256', { length: 64 }).notNull(),
    dueAt: timestamp('due_at', { withTimezone: true, mode: 'date' }),
    validUntil: timestamp('valid_until', { withTimezone: true, mode: 'date' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    tokenEncrypted: text('token_encrypted'),
    tokenRevokedAt: timestamp('token_revoked_at', { withTimezone: true, mode: 'date' }),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'date' }),
    remindedAt: timestamp('reminded_at', { withTimezone: true, mode: 'date' }),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'date' }),
    reopenedAt: timestamp('reopened_at', { withTimezone: true, mode: 'date' }),
    timelineSyncedAt: timestamp('timeline_synced_at', { withTimezone: true, mode: 'date' }),
    reminderCount: integer('reminder_count').notNull().default(0),
    internalNotes: text('internal_notes'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('questionnaires_locale_check', sql`locale IN ('en', 'de')`),
    check(
      'questionnaires_status_check',
      sql`status IN ('draft', 'sent', 'in_progress', 'completed', 'expired', 'archived')`,
    ),
    index('questionnaires_project_id_idx').on(table.projectId),
    index('questionnaires_client_id_idx').on(table.clientId),
    index('questionnaires_token_hash_idx').on(table.tokenHash),
    index('questionnaires_status_idx').on(table.status),
  ],
);

export type Questionnaire = typeof questionnaires.$inferSelect;
export type NewQuestionnaire = typeof questionnaires.$inferInsert;

/**
 * Questionnaire responses table (TASK-0077 / ADR-0020 §1.3).
 * Stores optimistic-concurrency draft answers and frozen submitted answer snapshots (1:1).
 */
export const questionnaireResponses = pgTable(
  'questionnaire_responses',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    questionnaireId: uuid('questionnaire_id')
      .notNull()
      .unique()
      .references(() => questionnaires.id, { onDelete: 'cascade' }),
    draftAnswers: jsonb('draft_answers').notNull().default({}).$type<Record<string, unknown>>(),
    draftRevision: integer('draft_revision').notNull().default(0),
    draftSavedAt: timestamp('draft_saved_at', { withTimezone: true, mode: 'date' }),
    submittedAnswers: jsonb('submitted_answers').$type<Record<string, unknown>>(),
    submissionCount: integer('submission_count').notNull().default(0),
    submitterIpAnonymized: varchar('submitter_ip_anonymized', { length: 64 }),
    submitterUserAgent: varchar('submitter_user_agent', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('questionnaire_responses_questionnaire_id_idx').on(table.questionnaireId),
  ],
);

export type QuestionnaireResponse = typeof questionnaireResponses.$inferSelect;
export type NewQuestionnaireResponse = typeof questionnaireResponses.$inferInsert;

/**
 * Questionnaire files table (TASK-0077 / ADR-0020 §1.4).
 * Tracks uploaded client attachments stored in private storage.
 */
export const questionnaireFiles = pgTable(
  'questionnaire_files',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    questionnaireId: uuid('questionnaire_id')
      .notNull()
      .references(() => questionnaires.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    fieldId: varchar('field_id', { length: 64 }).notNull(),
    originalFilename: varchar('original_filename', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 64 }).notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    storageKey: varchar('storage_key', { length: 255 }).notNull().unique(),
    exifStripped: boolean('exif_stripped').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('questionnaire_files_questionnaire_id_idx').on(table.questionnaireId, table.fieldId),
    index('questionnaire_files_client_id_idx').on(table.clientId),
  ],
);

export type QuestionnaireFile = typeof questionnaireFiles.$inferSelect;
export type NewQuestionnaireFile = typeof questionnaireFiles.$inferInsert;

// --- Drizzle Relations ---

export const questionnaireTemplatesRelations = relations(questionnaireTemplates, ({ many }) => ({
  questionnaires: many(questionnaires),
}));

export const questionnairesRelations = relations(questionnaires, ({ one, many }) => ({
  project: one(projects, {
    fields: [questionnaires.projectId],
    references: [projects.id],
  }),
  client: one(clients, {
    fields: [questionnaires.clientId],
    references: [clients.id],
  }),
  template: one(questionnaireTemplates, {
    fields: [questionnaires.templateId],
    references: [questionnaireTemplates.id],
  }),
  response: one(questionnaireResponses, {
    fields: [questionnaires.id],
    references: [questionnaireResponses.questionnaireId],
  }),
  files: many(questionnaireFiles),
}));

export const questionnaireResponsesRelations = relations(questionnaireResponses, ({ one }) => ({
  questionnaire: one(questionnaires, {
    fields: [questionnaireResponses.questionnaireId],
    references: [questionnaires.id],
  }),
}));

export const questionnaireFilesRelations = relations(questionnaireFiles, ({ one }) => ({
  questionnaire: one(questionnaires, {
    fields: [questionnaireFiles.questionnaireId],
    references: [questionnaires.id],
  }),
  client: one(clients, {
    fields: [questionnaireFiles.clientId],
    references: [clients.id],
  }),
}));
