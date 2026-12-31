import {
  pgTable,
  uuid,
  varchar,
  boolean,
  text,
  timestamp,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql, relations } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import { projects } from './projects';
import { clients, clientContacts } from './clients';

export const PORTAL_MESSAGE_AUTHOR_ROLES = ['owner', 'client'] as const;
export type PortalMessageAuthorRole = (typeof PORTAL_MESSAGE_AUTHOR_ROLES)[number];

/**
 * Per-project client portal access links (TASK-0106 / ADR-0022 §1.2).
 * 1:1 with projects; stores SHA-256 token hash and optional AES-256-GCM recoverable ciphertext.
 */
export const portalLinks = pgTable(
  'portal_links',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    isEnabled: boolean('is_enabled').notNull().default(true),
    magicLinkEnabled: boolean('magic_link_enabled').notNull().default(true),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    tokenEncrypted: text('token_encrypted'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true, mode: 'date' }),
    lastInvitedAt: timestamp('last_invited_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('portal_links_client_id_idx').on(table.clientId),
    index('portal_links_enabled_expires_idx').on(table.isEnabled, table.expiresAt),
  ],
);

export type PortalLink = typeof portalLinks.$inferSelect;
export type NewPortalLink = typeof portalLinks.$inferInsert;

/**
 * Short-lived single-use magic-link tokens for email-based portal login (TASK-0106 / ADR-0022 §1.3).
 */
export const portalMagicLinkTokens = pgTable(
  'portal_magic_link_tokens',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    portalLinkId: uuid('portal_link_id')
      .notNull()
      .references(() => portalLinks.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => clientContacts.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    tokenEncrypted: text('token_encrypted'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),
    requestIpAnonymized: varchar('request_ip_anonymized', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('portal_magic_link_tokens_expires_at_idx').on(table.expiresAt),
    index('portal_magic_link_tokens_link_consumed_idx').on(table.portalLinkId, table.consumedAt),
    index('portal_magic_link_tokens_client_id_idx').on(table.clientId),
  ],
);

export type PortalMagicLinkToken = typeof portalMagicLinkTokens.$inferSelect;
export type NewPortalMagicLinkToken = typeof portalMagicLinkTokens.$inferInsert;

/**
 * Cookie-backed sessions minted after single-use magic-link consumption (TASK-0106 / ADR-0022 §1.4).
 */
export const portalSessions = pgTable(
  'portal_sessions',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    portalLinkId: uuid('portal_link_id')
      .notNull()
      .references(() => portalLinks.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references(() => clientContacts.id, { onDelete: 'set null' }),
    sessionTokenHash: varchar('session_token_hash', { length: 64 }).notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    maxExpiresAt: timestamp('max_expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('portal_sessions_expires_at_idx').on(table.expiresAt),
    index('portal_sessions_client_id_idx').on(table.clientId),
    index('portal_sessions_project_id_idx').on(table.projectId),
  ],
);

export type PortalSession = typeof portalSessions.$inferSelect;
export type NewPortalSession = typeof portalSessions.$inferInsert;

/**
 * Plain-text client-studio messaging thread per project (TASK-0106 / ADR-0022 §1.5).
 */
export const portalMessages = pgTable(
  'portal_messages',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    authorRole: varchar('author_role', { length: 16 }).notNull().$type<PortalMessageAuthorRole>(),
    contactId: uuid('contact_id').references(() => clientContacts.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    readByOwnerAt: timestamp('read_by_owner_at', { withTimezone: true, mode: 'date' }),
    readByClientAt: timestamp('read_by_client_at', { withTimezone: true, mode: 'date' }),
    senderIpAnonymized: varchar('sender_ip_anonymized', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('portal_messages_author_role_check', sql`author_role IN ('owner', 'client')`),
    check('portal_messages_body_len_check', sql`char_length(body) BETWEEN 1 AND 4000`),
    index('portal_messages_project_created_idx').on(table.projectId, table.createdAt),
    index('portal_messages_client_created_idx').on(table.clientId, table.createdAt),
    index('portal_messages_project_role_read_idx').on(
      table.projectId,
      table.authorRole,
      table.readByOwnerAt,
    ),
  ],
);

export type PortalMessage = typeof portalMessages.$inferSelect;
export type NewPortalMessage = typeof portalMessages.$inferInsert;

/**
 * Self-service marketing opt-out tokens (1:1 per client contact) (TASK-0106 / ADR-0022 §1.6).
 */
export const unsubscribeTokens = pgTable(
  'unsubscribe_tokens',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    contactId: uuid('contact_id')
      .notNull()
      .unique()
      .references(() => clientContacts.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    tokenEncrypted: text('token_encrypted'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [index('unsubscribe_tokens_client_id_idx').on(table.clientId)],
);

export type UnsubscribeToken = typeof unsubscribeTokens.$inferSelect;
export type NewUnsubscribeToken = typeof unsubscribeTokens.$inferInsert;

// --- Drizzle Relations ---

export const portalLinksRelations = relations(portalLinks, ({ one, many }) => ({
  project: one(projects, {
    fields: [portalLinks.projectId],
    references: [projects.id],
  }),
  client: one(clients, {
    fields: [portalLinks.clientId],
    references: [clients.id],
  }),
  magicLinkTokens: many(portalMagicLinkTokens),
  sessions: many(portalSessions),
}));

export const portalMagicLinkTokensRelations = relations(portalMagicLinkTokens, ({ one }) => ({
  portalLink: one(portalLinks, {
    fields: [portalMagicLinkTokens.portalLinkId],
    references: [portalLinks.id],
  }),
  client: one(clients, {
    fields: [portalMagicLinkTokens.clientId],
    references: [clients.id],
  }),
  contact: one(clientContacts, {
    fields: [portalMagicLinkTokens.contactId],
    references: [clientContacts.id],
  }),
}));

export const portalSessionsRelations = relations(portalSessions, ({ one }) => ({
  portalLink: one(portalLinks, {
    fields: [portalSessions.portalLinkId],
    references: [portalLinks.id],
  }),
  project: one(projects, {
    fields: [portalSessions.projectId],
    references: [projects.id],
  }),
  client: one(clients, {
    fields: [portalSessions.clientId],
    references: [clients.id],
  }),
  contact: one(clientContacts, {
    fields: [portalSessions.contactId],
    references: [clientContacts.id],
  }),
}));

export const portalMessagesRelations = relations(portalMessages, ({ one }) => ({
  project: one(projects, {
    fields: [portalMessages.projectId],
    references: [projects.id],
  }),
  client: one(clients, {
    fields: [portalMessages.clientId],
    references: [clients.id],
  }),
  contact: one(clientContacts, {
    fields: [portalMessages.contactId],
    references: [clientContacts.id],
  }),
}));

export const unsubscribeTokensRelations = relations(unsubscribeTokens, ({ one }) => ({
  contact: one(clientContacts, {
    fields: [unsubscribeTokens.contactId],
    references: [clientContacts.id],
  }),
  client: one(clients, {
    fields: [unsubscribeTokens.clientId],
    references: [clients.id],
  }),
}));
