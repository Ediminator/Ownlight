import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  text,
  timestamp,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';

export const SMTP_ALLOWED_PORTS = [25, 465, 587, 1025, 2525] as const;
export type SmtpAllowedPort = (typeof SMTP_ALLOWED_PORTS)[number];

export const SMTP_SECURITY_MODES = ['starttls', 'tls', 'none'] as const;
export type SmtpSecurityMode = (typeof SMTP_SECURITY_MODES)[number];

export const SMTP_TEST_STATUSES = ['success', 'failure'] as const;
export type SmtpTestStatus = (typeof SMTP_TEST_STATUSES)[number];

/**
 * Studio SMTP configuration singleton table (TASK-0096 / ADR-0021 §1.1).
 * Stores studio operator outbound relay configuration separately from studio_settings
 * so encrypted SMTP credentials are isolated from profile exports and general queries.
 * Contains zero client_id or contact_id columns.
 */
export const smtpSettings = pgTable(
  'smtp_settings',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    isEnabled: boolean('is_enabled').notNull().default(false),
    host: varchar('host', { length: 255 }).notNull(),
    port: integer('port').notNull(),
    securityMode: varchar('security_mode', { length: 16 })
      .notNull()
      .default('starttls')
      .$type<SmtpSecurityMode>(),
    username: varchar('username', { length: 255 }),
    passwordEncrypted: text('password_encrypted'),
    fromName: varchar('from_name', { length: 150 }),
    fromEmail: varchar('from_email', { length: 255 }).notNull(),
    replyToEmail: varchar('reply_to_email', { length: 255 }),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true, mode: 'date' }),
    lastTestStatus: varchar('last_test_status', { length: 16 }).$type<SmtpTestStatus | null>(),
    lastTestError: varchar('last_test_error', { length: 255 }),
    updatedByActorId: varchar('updated_by_actor_id', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  () => [
    check('smtp_settings_port_check', sql`port IN (25, 465, 587, 1025, 2525)`),
    check('smtp_settings_security_mode_check', sql`security_mode IN ('starttls', 'tls', 'none')`),
    check(
      'smtp_settings_last_test_status_check',
      sql`last_test_status IS NULL OR last_test_status IN ('success', 'failure')`,
    ),
  ],
);

export type SmtpSettings = typeof smtpSettings.$inferSelect;
export type NewSmtpSettings = typeof smtpSettings.$inferInsert;
