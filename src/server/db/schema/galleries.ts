import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  bigint,
  text,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql, relations } from 'drizzle-orm';
import { generateUuidV7 } from '@/lib/id';
import { projects } from './projects';
import { clients, clientContacts } from './clients';

export const GALLERY_STATUSES = ['draft', 'published', 'expired', 'archived'] as const;
export type GalleryStatus = (typeof GALLERY_STATUSES)[number];

export const GALLERY_WATERMARK_POSITIONS = ['center', 'bottom_right', 'tiled'] as const;
export type GalleryWatermarkPosition = (typeof GALLERY_WATERMARK_POSITIONS)[number];

export const GALLERY_PROOFING_STATUSES = ['open', 'submitted'] as const;
export type GalleryProofingStatus = (typeof GALLERY_PROOFING_STATUSES)[number];

export const GALLERY_MEDIA_TYPES = ['image', 'video'] as const;
export type GalleryMediaType = (typeof GALLERY_MEDIA_TYPES)[number];

export const GALLERY_ASSET_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
] as const;
export type GalleryAssetMimeType = (typeof GALLERY_ASSET_MIME_TYPES)[number];

export const GALLERY_DERIVATIVES_STATUSES = ['pending', 'processing', 'ready', 'failed'] as const;
export type GalleryDerivativesStatus = (typeof GALLERY_DERIVATIVES_STATUSES)[number];

export const GALLERY_UPLOAD_SESSION_STATUSES = [
  'uploading',
  'assembling',
  'completed',
  'aborted',
  'failed',
] as const;
export type GalleryUploadSessionStatus = (typeof GALLERY_UPLOAD_SESSION_STATUSES)[number];

export const GALLERY_ACTOR_MODES = ['portal', 'gallery_link'] as const;
export type GalleryActorMode = (typeof GALLERY_ACTOR_MODES)[number];

export const GALLERY_COMMENT_AUTHOR_ROLES = ['owner', 'client'] as const;
export type GalleryCommentAuthorRole = (typeof GALLERY_COMMENT_AUTHOR_ROLES)[number];

export interface GalleryUploadedChunkMeta {
  index: number;
  byteSize: number;
  sha256: string;
  etag?: string;
}

/**
 * Private photo and video delivery galleries scoped to a project and client
 * (TASK-0117 / ADR-0023 §2.1).
 */
export const galleries = pgTable(
  'galleries',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    projectId: uuid('project_id')
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    status: varchar('status', { length: 20 }).notNull().default('draft').$type<GalleryStatus>(),
    shareTokenHash: varchar('share_token_hash', { length: 64 }).notNull().unique(),
    shareTokenEncrypted: text('share_token_encrypted'),
    passwordHash: text('password_hash'),
    passwordVersion: integer('password_version').notNull().default(1),
    guestSharingEnabled: boolean('guest_sharing_enabled').notNull().default(true),
    coverAssetId: uuid('cover_asset_id'),
    watermarkEnabled: boolean('watermark_enabled').notNull().default(false),
    watermarkText: varchar('watermark_text', { length: 120 }),
    watermarkPosition: varchar('watermark_position', { length: 16 })
      .notNull()
      .default('center')
      .$type<GalleryWatermarkPosition>(),
    watermarkOpacity: integer('watermark_opacity').notNull().default(35),
    allowDownloads: boolean('allow_downloads').notNull().default(true),
    allowOriginalDownloads: boolean('allow_original_downloads').notNull().default(false),
    allowZipDownload: boolean('allow_zip_download').notNull().default(true),
    proofingEnabled: boolean('proofing_enabled').notNull().default(true),
    selectionLimit: integer('selection_limit'),
    proofingStatus: varchar('proofing_status', { length: 20 })
      .notNull()
      .default('open')
      .$type<GalleryProofingStatus>(),
    proofingSubmittedAt: timestamp('proofing_submitted_at', { withTimezone: true, mode: 'date' }),
    proofingSubmittedByName: varchar('proofing_submitted_by_name', { length: 120 }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    autoDeleteAfterExpiry: boolean('auto_delete_after_expiry').notNull().default(true),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'galleries_description_len_check',
      sql`description IS NULL OR char_length(description) <= 2000`,
    ),
    check('galleries_status_check', sql`status IN ('draft', 'published', 'expired', 'archived')`),
    check('galleries_password_version_check', sql`password_version >= 1`),
    check(
      'galleries_watermark_position_check',
      sql`watermark_position IN ('center', 'bottom_right', 'tiled')`,
    ),
    check('galleries_watermark_opacity_check', sql`watermark_opacity BETWEEN 10 AND 90`),
    check(
      'galleries_selection_limit_check',
      sql`selection_limit IS NULL OR selection_limit BETWEEN 1 AND 5000`,
    ),
    check('galleries_proofing_status_check', sql`proofing_status IN ('open', 'submitted')`),
    index('galleries_project_id_idx').on(table.projectId),
    index('galleries_client_id_idx').on(table.clientId),
    index('galleries_status_expires_at_idx').on(table.status, table.expiresAt),
  ],
);

export type Gallery = typeof galleries.$inferSelect;
export type NewGallery = typeof galleries.$inferInsert;

/**
 * Ordered sections/collections organizing assets inside a gallery
 * (TASK-0117 / ADR-0023 §2.2).
 */
export const galleryCollections = pgTable(
  'gallery_collections',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull(),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('gallery_collections_gallery_position_idx').on(table.galleryId, table.position),
  ],
);

export type GalleryCollection = typeof galleryCollections.$inferSelect;
export type NewGalleryCollection = typeof galleryCollections.$inferInsert;

/**
 * Delivered photo and video assets belonging to a gallery
 * (TASK-0117 / ADR-0023 §2.3).
 */
export const galleryAssets = pgTable(
  'gallery_assets',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    collectionId: uuid('collection_id').references((): AnyPgColumn => galleryCollections.id, {
      onDelete: 'set null',
    }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    mediaType: varchar('media_type', { length: 10 }).notNull().$type<GalleryMediaType>(),
    originalFilename: varchar('original_filename', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 32 }).notNull().$type<GalleryAssetMimeType>(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    width: integer('width'),
    height: integer('height'),
    durationSeconds: integer('duration_seconds'),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    storageKeyOriginal: varchar('storage_key_original', { length: 255 }).notNull(),
    storageKeyThumb: varchar('storage_key_thumb', { length: 255 }),
    storageKeyWeb: varchar('storage_key_web', { length: 255 }),
    storageKeyPreview: varchar('storage_key_preview', { length: 255 }),
    storageKeyPoster: varchar('storage_key_poster', { length: 255 }),
    derivativesStatus: varchar('derivatives_status', { length: 20 })
      .notNull()
      .default('pending')
      .$type<GalleryDerivativesStatus>(),
    derivativesAttempts: integer('derivatives_attempts').notNull().default(0),
    derivativesError: varchar('derivatives_error', { length: 255 }),
    exifStripped: boolean('exif_stripped').notNull().default(false),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('gallery_assets_media_type_check', sql`media_type IN ('image', 'video')`),
    check(
      'gallery_assets_mime_type_check',
      sql`mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')`,
    ),
    check('gallery_assets_byte_size_check', sql`byte_size > 0`),
    check(
      'gallery_assets_derivatives_status_check',
      sql`derivatives_status IN ('pending', 'processing', 'ready', 'failed')`,
    ),
    index('gallery_assets_gallery_collection_position_idx').on(
      table.galleryId,
      table.collectionId,
      table.position,
    ),
    index('gallery_assets_client_id_idx').on(table.clientId),
    index('gallery_assets_derivatives_status_created_idx').on(
      table.derivativesStatus,
      table.createdAt,
    ),
  ],
);

export type GalleryAsset = typeof galleryAssets.$inferSelect;
export type NewGalleryAsset = typeof galleryAssets.$inferInsert;

/**
 * Resumable chunked upload sessions (owner-only; zero client PII)
 * (TASK-0117 / ADR-0023 §2.4).
 */
export const galleryUploadSessions = pgTable(
  'gallery_upload_sessions',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    collectionId: uuid('collection_id'),
    ownerId: varchar('owner_id', { length: 100 }).notNull(),
    originalFilename: varchar('original_filename', { length: 255 }).notNull(),
    declaredMimeType: varchar('declared_mime_type', { length: 32 }).notNull(),
    mediaType: varchar('media_type', { length: 10 }).notNull().$type<GalleryMediaType>(),
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    chunkSizeBytes: integer('chunk_size_bytes').notNull(),
    totalChunks: integer('total_chunks').notNull(),
    receivedChunksJson: jsonb('received_chunks_json')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<GalleryUploadedChunkMeta[]>(),
    s3UploadId: text('s3_upload_id'),
    tempPrefix: varchar('temp_prefix', { length: 255 }).notNull(),
    status: varchar('status', { length: 20 })
      .notNull()
      .default('uploading')
      .$type<GalleryUploadSessionStatus>(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('gallery_upload_sessions_media_type_check', sql`media_type IN ('image', 'video')`),
    check('gallery_upload_sessions_total_bytes_check', sql`total_bytes > 0`),
    check('gallery_upload_sessions_chunk_size_check', sql`chunk_size_bytes > 0`),
    check('gallery_upload_sessions_total_chunks_check', sql`total_chunks > 0`),
    check(
      'gallery_upload_sessions_status_check',
      sql`status IN ('uploading', 'assembling', 'completed', 'aborted', 'failed')`,
    ),
    index('gallery_upload_sessions_gallery_status_idx').on(table.galleryId, table.status),
    index('gallery_upload_sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export type GalleryUploadSession = typeof galleryUploadSessions.$inferSelect;
export type NewGalleryUploadSession = typeof galleryUploadSessions.$inferInsert;

/**
 * Client proofing favourite selections (one canonical selection set per gallery)
 * (TASK-0117 / ADR-0023 §2.5).
 */
export const gallerySelections = pgTable(
  'gallery_selections',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references((): AnyPgColumn => galleryAssets.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    selectedByContactId: uuid('selected_by_contact_id').references(
      (): AnyPgColumn => clientContacts.id,
      { onDelete: 'set null' },
    ),
    actorMode: varchar('actor_mode', { length: 16 }).notNull().$type<GalleryActorMode>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('gallery_selections_actor_mode_check', sql`actor_mode IN ('portal', 'gallery_link')`),
    uniqueIndex('gallery_selections_gallery_asset_idx').on(table.galleryId, table.assetId),
    index('gallery_selections_client_id_idx').on(table.clientId),
  ],
);

export type GallerySelection = typeof gallerySelections.$inferSelect;
export type NewGallerySelection = typeof gallerySelections.$inferInsert;

/**
 * Plain-text per-asset proofing comments
 * (TASK-0117 / ADR-0023 §2.6).
 */
export const galleryComments = pgTable(
  'gallery_comments',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references((): AnyPgColumn => galleryAssets.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    authorRole: varchar('author_role', { length: 16 }).notNull().$type<GalleryCommentAuthorRole>(),
    contactId: uuid('contact_id').references((): AnyPgColumn => clientContacts.id, {
      onDelete: 'set null',
    }),
    authorDisplayName: varchar('author_display_name', { length: 120 }),
    body: text('body').notNull(),
    senderIpAnonymized: varchar('sender_ip_anonymized', { length: 64 }),
    readByOwnerAt: timestamp('read_by_owner_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    check('gallery_comments_author_role_check', sql`author_role IN ('owner', 'client')`),
    check('gallery_comments_body_len_check', sql`char_length(body) BETWEEN 1 AND 2000`),
    index('gallery_comments_gallery_asset_created_idx').on(
      table.galleryId,
      table.assetId,
      table.createdAt,
    ),
    index('gallery_comments_client_id_idx').on(table.clientId),
  ],
);

export type GalleryComment = typeof galleryComments.$inferSelect;
export type NewGalleryComment = typeof galleryComments.$inferInsert;

/**
 * Unlock cookie sessions for password-protected galleries only (TDDDG §25(2) Nr. 2)
 * (TASK-0117 / ADR-0023 §2.7).
 */
export const galleryAccessSessions = pgTable(
  'gallery_access_sessions',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    galleryId: uuid('gallery_id')
      .notNull()
      .references((): AnyPgColumn => galleries.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references((): AnyPgColumn => clients.id, { onDelete: 'cascade' }),
    sessionTokenHash: varchar('session_token_hash', { length: 64 }).notNull().unique(),
    passwordVersion: integer('password_version').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('gallery_access_sessions_expires_at_idx').on(table.expiresAt),
    index('gallery_access_sessions_client_id_idx').on(table.clientId),
    index('gallery_access_sessions_gallery_id_idx').on(table.galleryId),
  ],
);

export type GalleryAccessSession = typeof galleryAccessSessions.$inferSelect;
export type NewGalleryAccessSession = typeof galleryAccessSessions.$inferInsert;

/**
 * Durable physical storage deletion queue (zero PII) ensuring at-least-once
 * FS/S3 erasure even across transient storage failures (TASK-0117 / ADR-0023 §2.8).
 */
export const storageDeletionOutbox = pgTable(
  'storage_deletion_outbox',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => generateUuidV7()),
    storageKey: varchar('storage_key', { length: 255 }).notNull().unique(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lastError: varchar('last_error', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [index('storage_deletion_outbox_next_attempt_idx').on(table.nextAttemptAt)],
);

export type StorageDeletionOutboxItem = typeof storageDeletionOutbox.$inferSelect;
export type NewStorageDeletionOutboxItem = typeof storageDeletionOutbox.$inferInsert;

// --- Drizzle Relations ---

export const galleriesRelations = relations(galleries, ({ one, many }) => ({
  project: one(projects, {
    fields: [galleries.projectId],
    references: [projects.id],
  }),
  client: one(clients, {
    fields: [galleries.clientId],
    references: [clients.id],
  }),
  collections: many(galleryCollections),
  assets: many(galleryAssets),
  uploadSessions: many(galleryUploadSessions),
  selections: many(gallerySelections),
  comments: many(galleryComments),
  accessSessions: many(galleryAccessSessions),
}));

export const galleryCollectionsRelations = relations(galleryCollections, ({ one, many }) => ({
  gallery: one(galleries, {
    fields: [galleryCollections.galleryId],
    references: [galleries.id],
  }),
  assets: many(galleryAssets),
}));

export const galleryAssetsRelations = relations(galleryAssets, ({ one, many }) => ({
  gallery: one(galleries, {
    fields: [galleryAssets.galleryId],
    references: [galleries.id],
  }),
  collection: one(galleryCollections, {
    fields: [galleryAssets.collectionId],
    references: [galleryCollections.id],
  }),
  client: one(clients, {
    fields: [galleryAssets.clientId],
    references: [clients.id],
  }),
  selections: many(gallerySelections),
  comments: many(galleryComments),
}));

export const galleryUploadSessionsRelations = relations(galleryUploadSessions, ({ one }) => ({
  gallery: one(galleries, {
    fields: [galleryUploadSessions.galleryId],
    references: [galleries.id],
  }),
}));

export const gallerySelectionsRelations = relations(gallerySelections, ({ one }) => ({
  gallery: one(galleries, {
    fields: [gallerySelections.galleryId],
    references: [galleries.id],
  }),
  asset: one(galleryAssets, {
    fields: [gallerySelections.assetId],
    references: [galleryAssets.id],
  }),
  client: one(clients, {
    fields: [gallerySelections.clientId],
    references: [clients.id],
  }),
  selectedByContact: one(clientContacts, {
    fields: [gallerySelections.selectedByContactId],
    references: [clientContacts.id],
  }),
}));

export const galleryCommentsRelations = relations(galleryComments, ({ one }) => ({
  gallery: one(galleries, {
    fields: [galleryComments.galleryId],
    references: [galleries.id],
  }),
  asset: one(galleryAssets, {
    fields: [galleryComments.assetId],
    references: [galleryAssets.id],
  }),
  client: one(clients, {
    fields: [galleryComments.clientId],
    references: [clients.id],
  }),
  contact: one(clientContacts, {
    fields: [galleryComments.contactId],
    references: [clientContacts.id],
  }),
}));

export const galleryAccessSessionsRelations = relations(galleryAccessSessions, ({ one }) => ({
  gallery: one(galleries, {
    fields: [galleryAccessSessions.galleryId],
    references: [galleries.id],
  }),
  client: one(clients, {
    fields: [galleryAccessSessions.clientId],
    references: [clients.id],
  }),
}));
