import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  text,
  timestamp,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';

export const EMAIL_TEMPLATE_CATEGORIES = ['transactional', 'marketing'] as const;
export type EmailTemplateCategory = (typeof EMAIL_TEMPLATE_CATEGORIES)[number];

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
