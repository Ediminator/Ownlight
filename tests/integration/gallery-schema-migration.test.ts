import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import * as schema from '@/server/db/schema';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { workflowAutomations } from '@/server/db/schema/automations';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import {
  galleries,
  galleryCollections,
  galleryAssets,
  galleryUploadSessions,
  gallerySelections,
  galleryComments,
  galleryAccessSessions,
  storageDeletionOutbox,
} from '@/server/db/schema/galleries';

describe('TASK-0117: Gallery Schema, Migration 0031, Constraints & Cascades Integration (AC-1)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
  });

  afterEach(async () => {
    await testDb.destroy();
  });

  async function seedClientAndProject() {
    const [client] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Gallery Test Client',
        preferredLocale: 'en',
      })
      .returning();
    if (!client) throw new Error('Failed to create client');

    const [contact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: 'Mina',
        familyName: 'Sommer',
        email: 'mina.sommer@example.org',
        isPrimary: true,
      })
      .returning();
    if (!contact) throw new Error('Failed to create contact');

    const [stage] = await dbClient
      .insert(pipelineStages)
      .values({
        key: 'delivery',
        name: 'Delivery',
        category: 'review',
        position: 50,
      })
      .returning();
    if (!stage) throw new Error('Failed to create stage');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        title: 'Sommer Wedding',
        projectTypeKey: 'wedding',
        stageId: stage.id,
      })
      .returning();
    if (!project) throw new Error('Failed to create project');

    return { client, contact, project };
  }

  it('AC-1: creates all 8 E10 tables in schema export, applies migration 0031_*, and enforces CHECK, unique, and cascade constraints', async () => {
    expect(schema.galleries).toBeDefined();
    expect(schema.galleryCollections).toBeDefined();
    expect(schema.galleryAssets).toBeDefined();
    expect(schema.galleryUploadSessions).toBeDefined();
    expect(schema.gallerySelections).toBeDefined();
    expect(schema.galleryComments).toBeDefined();
    expect(schema.galleryAccessSessions).toBeDefined();
    expect(schema.storageDeletionOutbox).toBeDefined();

    // Verify expected Drizzle CHECK constraint names and FK onDelete actions
    const galleryTableFks = [
      { table: galleries, expectedDeletes: ['cascade', 'cascade'] },
      { table: galleryCollections, expectedDeletes: ['cascade'] },
      { table: galleryAssets, expectedDeletes: ['cascade', 'set null', 'cascade'] },
      { table: galleryUploadSessions, expectedDeletes: ['cascade'] },
      { table: gallerySelections, expectedDeletes: ['cascade', 'cascade', 'cascade', 'set null'] },
      { table: galleryComments, expectedDeletes: ['cascade', 'cascade', 'cascade', 'set null'] },
      { table: galleryAccessSessions, expectedDeletes: ['cascade', 'cascade'] },
      { table: storageDeletionOutbox, expectedDeletes: [] },
    ];
    for (const entry of galleryTableFks) {
      const cfg = getTableConfig(entry.table);
      const deletes = cfg.foreignKeys.map((fk) => {
        fk.reference();
        return fk.onDelete;
      });
      expect(deletes).toEqual(entry.expectedDeletes);
    }

    expect(getTableConfig(galleries).checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'galleries_description_len_check',
        'galleries_status_check',
        'galleries_watermark_position_check',
        'galleries_watermark_opacity_check',
        'galleries_selection_limit_check',
        'galleries_proofing_status_check',
      ]),
    );
    expect(getTableConfig(galleryComments).checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'gallery_comments_author_role_check',
        'gallery_comments_body_len_check',
      ]),
    );

    const { client, contact, project } = await seedClientAndProject();

    // 1. Insert gallery + verify defaults
    const [gallery] = await dbClient
      .insert(galleries)
      .values({
        projectId: project.id,
        clientId: client.id,
        title: 'Wedding Highlights',
        shareTokenHash: 'a'.repeat(64),
        shareTokenEncrypted: 'v1:test:cipher:payload',
      })
      .returning();
    if (!gallery) throw new Error('Failed to create gallery');
    expect(gallery.status).toBe('draft');
    expect(gallery.passwordVersion).toBe(1);
    expect(gallery.guestSharingEnabled).toBe(true);
    expect(gallery.allowDownloads).toBe(true);
    expect(gallery.allowOriginalDownloads).toBe(false);
    expect(gallery.allowZipDownload).toBe(true);
    expect(gallery.proofingEnabled).toBe(true);
    expect(gallery.proofingStatus).toBe('open');
    expect(gallery.autoDeleteAfterExpiry).toBe(true);

    // 2. Enforce CHECK constraints on galleries
    await expect(
      dbClient.insert(galleries).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Bad Opacity Low',
        shareTokenHash: 'b'.repeat(64),
        watermarkOpacity: 9,
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(galleries).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Bad Opacity High',
        shareTokenHash: 'c'.repeat(64),
        watermarkOpacity: 91,
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(galleries).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Bad Selection Limit',
        shareTokenHash: 'd'.repeat(64),
        selectionLimit: 5001,
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(galleries).values({
        projectId: project.id,
        clientId: client.id,
        title: 'Bad Description Length',
        shareTokenHash: 'e'.repeat(64),
        description: 'x'.repeat(2001),
      }),
    ).rejects.toThrow();

    // 3. Collection + Asset + Upload Session
    const [collection] = await dbClient
      .insert(galleryCollections)
      .values({
        galleryId: gallery.id,
        title: 'Ceremony',
        position: 1,
      })
      .returning();
    if (!collection) throw new Error('Failed to create collection');

    const [asset] = await dbClient
      .insert(galleryAssets)
      .values({
        galleryId: gallery.id,
        collectionId: collection.id,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'IMG_0001.jpg',
        mimeType: 'image/jpeg',
        byteSize: 4_500_000,
        width: 4000,
        height: 2667,
        sha256: 'f'.repeat(64),
        storageKeyOriginal: `galleries/${gallery.id}/orig/asset1.jpg`,
      })
      .returning();
    if (!asset) throw new Error('Failed to create asset');
    expect(asset.derivativesStatus).toBe('pending');
    expect(asset.exifStripped).toBe(false);

    const [uploadSession] = await dbClient
      .insert(galleryUploadSessions)
      .values({
        galleryId: gallery.id,
        collectionId: collection.id,
        ownerId: 'owner-1',
        originalFilename: 'clip.mp4',
        declaredMimeType: 'video/mp4',
        mediaType: 'video',
        totalBytes: 50_000_000,
        chunkSizeBytes: 5_242_880,
        totalChunks: 10,
        tempPrefix: `galleries/uploads/u1/`,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    if (!uploadSession) throw new Error('Failed to create upload session');
    expect(uploadSession.status).toBe('uploading');

    // 4. Unique (gallery_id, asset_id) in gallery_selections
    await dbClient.insert(gallerySelections).values({
      galleryId: gallery.id,
      assetId: asset.id,
      clientId: client.id,
      selectedByContactId: contact.id,
      actorMode: 'portal',
    });

    await expect(
      dbClient.insert(gallerySelections).values({
        galleryId: gallery.id,
        assetId: asset.id,
        clientId: client.id,
        actorMode: 'gallery_link',
      }),
    ).rejects.toThrow();

    // 5. gallery_comments body length CHECK (1..2000)
    await expect(
      dbClient.insert(galleryComments).values({
        galleryId: gallery.id,
        assetId: asset.id,
        clientId: client.id,
        authorRole: 'client',
        body: '',
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(galleryComments).values({
        galleryId: gallery.id,
        assetId: asset.id,
        clientId: client.id,
        authorRole: 'client',
        body: 'c'.repeat(2001),
      }),
    ).rejects.toThrow();

    await dbClient.insert(galleryComments).values({
      galleryId: gallery.id,
      assetId: asset.id,
      clientId: client.id,
      authorRole: 'client',
      contactId: contact.id,
      authorDisplayName: 'Mina',
      body: 'Love this framing!',
    });

    // 6. gallery_access_sessions + storage_deletion_outbox
    await dbClient.insert(galleryAccessSessions).values({
      galleryId: gallery.id,
      clientId: client.id,
      sessionTokenHash: '1'.repeat(64),
      passwordVersion: 1,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });

    const storageKey = `galleries/${gallery.id}/orig/orphan.jpg`;
    await dbClient.insert(storageDeletionOutbox).values({ storageKey });
    await expect(dbClient.insert(storageDeletionOutbox).values({ storageKey })).rejects.toThrow();

    // 7. workflow_automations supports gallery_delivery_ready + email_outbox supports gallery kinds & gallery_id cascade
    const [automation] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Gallery Ready Starter',
        isEnabled: false,
        triggerType: 'gallery_delivery_ready',
        triggerConfig: {},
        actionsJson: [],
      })
      .returning();
    if (!automation) throw new Error('Failed to create automation');
    expect(automation.triggerType).toBe('gallery_delivery_ready');

    for (const kind of [
      'gallery_ready',
      'gallery_proofing_submitted',
      'gallery_comment_owner',
    ] as const) {
      await dbClient.insert(emailOutbox).values({
        kind,
        galleryId: gallery.id,
        payload: { galleryId: gallery.id },
      });
    }

    // 7b. Verify Drizzle relational queries traverse all E10 relations cleanly
    const relationalGallery = await (
      dbClient as unknown as {
        query: {
          galleries: {
            findFirst: (opts: unknown) => Promise<
              | {
                  collections: unknown[];
                  assets: unknown[];
                  uploadSessions: unknown[];
                  selections: unknown[];
                  comments: unknown[];
                  accessSessions: unknown[];
                }
              | undefined
            >;
          };
        };
      }
    ).query.galleries.findFirst({
      where: eq(galleries.id, gallery.id),
      with: {
        project: true,
        client: true,
        collections: true,
        assets: {
          with: {
            gallery: true,
            collection: true,
            client: true,
            selections: true,
            comments: true,
          },
        },
        uploadSessions: { with: { gallery: true } },
        selections: { with: { gallery: true, asset: true, client: true, selectedByContact: true } },
        comments: { with: { gallery: true, asset: true, client: true, contact: true } },
        accessSessions: { with: { gallery: true, client: true } },
      },
    });
    expect(relationalGallery?.collections).toHaveLength(1);
    expect(relationalGallery?.assets).toHaveLength(1);
    expect(relationalGallery?.uploadSessions).toHaveLength(1);
    expect(relationalGallery?.selections).toHaveLength(1);
    expect(relationalGallery?.comments).toHaveLength(1);
    expect(relationalGallery?.accessSessions).toHaveLength(1);

    // 8. Deleting gallery cascades collections, assets, upload sessions, selections, comments, access sessions, and email_outbox
    await dbClient.delete(galleries).where(eq(galleries.id, gallery.id));

    expect(await dbClient.select().from(galleryCollections)).toHaveLength(0);
    expect(await dbClient.select().from(galleryAssets)).toHaveLength(0);
    expect(await dbClient.select().from(galleryUploadSessions)).toHaveLength(0);
    expect(await dbClient.select().from(gallerySelections)).toHaveLength(0);
    expect(await dbClient.select().from(galleryComments)).toHaveLength(0);
    expect(await dbClient.select().from(galleryAccessSessions)).toHaveLength(0);
    expect(await dbClient.select().from(emailOutbox)).toHaveLength(0);
  });
});
