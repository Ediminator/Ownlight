import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import * as schema from '@/server/db/schema';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { consentRecords } from '@/server/db/schema/consents';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalSessions,
  portalMessages,
  unsubscribeTokens,
} from '@/server/db/schema/portal';
import { InvalidStorageKeyError, createLocalStorageDriver } from '@/server/storage/driver';
import {
  PORTAL_BRANDING_STORAGE_POLICY,
  MAX_PORTAL_LOGO_BYTES,
  TamperedBrandingFileError,
  BrandingFileNotFoundError,
  BrandingStorageValidationError,
  buildBrandingLogoStorageKey,
  savePortalLogo,
  readPortalLogo,
  deletePortalLogo,
  validateBrandingStorageKey,
} from '@/server/portal/storage';
import {
  QuestionnaireFileTooLargeError,
  UnsupportedUploadTypeError,
} from '@/server/questionnaires/exif-strip';

function buildMinimalPng(): Buffer {
  // Minimal valid PNG with IHDR, tEXt metadata chunk (should be stripped), IDAT, IEND
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(ihdrData.byteLength, 0);
  const ihdr = Buffer.concat([ihdrLen, Buffer.from('IHDR', 'ascii'), ihdrData, Buffer.alloc(4)]);

  const textData = Buffer.from('Comment\0GPS=48.1351,11.5820', 'ascii');
  const textLen = Buffer.alloc(4);
  textLen.writeUInt32BE(textData.byteLength, 0);
  const textChunk = Buffer.concat([
    textLen,
    Buffer.from('tEXt', 'ascii'),
    textData,
    Buffer.alloc(4),
  ]);

  const idatData = Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01]);
  const idatLen = Buffer.alloc(4);
  idatLen.writeUInt32BE(idatData.byteLength, 0);
  const idat = Buffer.concat([idatLen, Buffer.from('IDAT', 'ascii'), idatData, Buffer.alloc(4)]);

  const iend = Buffer.concat([Buffer.alloc(4), Buffer.from('IEND', 'ascii'), Buffer.alloc(4)]);

  return Buffer.concat([sig, ihdr, textChunk, idat, iend]);
}

describe('TASK-0106: Portal Schema, Migration 0029, Branding Storage & Docs Integration (AC-1, AC-4, AC-5)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let tmpStorageDir: string;
  const origPortalStorageDir = process.env.PORTAL_STORAGE_DIR;
  const origStorageDir = process.env.STORAGE_LOCAL_DIR;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    tmpStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ownlight-portal-storage-'));
    process.env.PORTAL_STORAGE_DIR = tmpStorageDir;
    delete process.env.STORAGE_LOCAL_DIR;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origPortalStorageDir === undefined) delete process.env.PORTAL_STORAGE_DIR;
    else process.env.PORTAL_STORAGE_DIR = origPortalStorageDir;
    if (origStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = origStorageDir;
    await fsp.rm(tmpStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  it('AC-1: creates portal tables, studio_settings branding columns, consent unsubscribe_link check, unique indexes, and cascade foreign keys', async () => {
    // Exported via src/server/db/schema/index.ts
    expect(schema.portalLinks).toBeDefined();
    expect(schema.portalMagicLinkTokens).toBeDefined();
    expect(schema.portalSessions).toBeDefined();
    expect(schema.portalMessages).toBeDefined();
    expect(schema.unsubscribeTokens).toBeDefined();

    // Verify Drizzle table configs, FK onDelete actions, and check constraints
    const studioCfg = getTableConfig(studioSettings);
    expect(studioCfg.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'studio_settings_portal_logo_mime_check',
        'studio_settings_portal_logo_byte_size_check',
        'studio_settings_portal_default_expiry_days_check',
      ]),
    );
    const portalTableFks = [
      { table: portalLinks, expectedDeletes: ['cascade', 'cascade'] },
      { table: portalMagicLinkTokens, expectedDeletes: ['cascade', 'cascade', 'cascade'] },
      { table: portalSessions, expectedDeletes: ['cascade', 'cascade', 'cascade', 'set null'] },
      { table: portalMessages, expectedDeletes: ['cascade', 'cascade', 'set null'] },
      { table: unsubscribeTokens, expectedDeletes: ['cascade', 'cascade'] },
    ];
    for (const entry of portalTableFks) {
      const cfg = getTableConfig(entry.table);
      const deletes = cfg.foreignKeys.map((fk) => {
        fk.reference();
        return fk.onDelete;
      });
      expect(deletes).toEqual(entry.expectedDeletes);
    }

    // studio_settings branding columns & CHECK constraints
    const [settings] = await dbClient
      .insert(studioSettings)
      .values({
        studio_name: 'Portal Test Studio',
        portal_logo_storage_key: 'branding/studio-logo-test.png',
        portal_logo_sha256: 'a'.repeat(64),
        portal_logo_mime_type: 'image/png',
        portal_logo_byte_size: 1024,
        portal_brand_accent_hex: '#1D4ED8',
        portal_welcome_en: 'Welcome to your client portal.',
        portal_welcome_de: 'Willkommen in Ihrem Kundenportal.',
        portal_magic_link_enabled_default: true,
        portal_default_expiry_days: 90,
      })
      .returning();
    expect(settings?.portal_logo_mime_type).toBe('image/png');
    expect(settings?.portal_magic_link_enabled_default).toBe(true);

    // Invalid MIME type on studio_settings rejected
    await expect(
      dbClient.insert(studioSettings).values({
        studio_name: 'Bad MIME Studio',
        portal_logo_mime_type: 'image/svg+xml' as 'image/png',
      }),
    ).rejects.toThrow();

    // Byte size > 2 MiB rejected
    await expect(
      dbClient.insert(studioSettings).values({
        studio_name: 'Oversized Logo Studio',
        portal_logo_byte_size: 2_097_153,
      }),
    ).rejects.toThrow();

    // Expiry days outside 1..365 rejected
    await expect(
      dbClient.insert(studioSettings).values({
        studio_name: 'Bad Expiry Studio',
        portal_default_expiry_days: 0,
      }),
    ).rejects.toThrow();
    await expect(
      dbClient.insert(studioSettings).values({
        studio_name: 'Bad Expiry Studio 2',
        portal_default_expiry_days: 366,
      }),
    ).rejects.toThrow();

    // Setup stage, client, contact, project
    let [stage] = await dbClient.select().from(pipelineStages).limit(1);
    if (!stage) {
      [stage] = await dbClient
        .insert(pipelineStages)
        .values({
          id: '01930000-0000-7000-8000-000000000001',
          key: 'inquiry',
          name: 'Inquiry',
          position: 1,
          category: 'inquiry',
        })
        .returning();
    }
    if (!stage) throw new Error('Expected pipeline stage');

    const [client] = await dbClient
      .insert(clients)
      .values({ kind: 'person', displayName: 'Portal Client', preferredLocale: 'en' })
      .returning();
    if (!client) throw new Error('Expected client');

    const [contact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: 'Alex',
        familyName: 'Example',
        email: 'alex@example.com',
        emailNormalized: 'alex@example.com',
        isPrimary: true,
      })
      .returning();
    if (!contact) throw new Error('Expected contact');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        stageId: stage.id,
        title: 'Example Wedding',
        projectTypeKey: 'wedding',
      })
      .returning();
    if (!project) throw new Error('Expected project');

    // consent_records accepts 'unsubscribe_link'
    const [consent] = await dbClient
      .insert(consentRecords)
      .values({
        contactId: contact.id,
        purpose: 'marketing',
        status: 'withdrawn',
        effectiveOn: '2026-12-31',
        method: 'unsubscribe_link',
        recordedByActorType: 'token',
      })
      .returning();
    expect(consent?.method).toBe('unsubscribe_link');

    // portal_links 1:1 unique project_id and unique token_hash
    const [link] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: project.id,
        clientId: client.id,
        tokenHash: '1'.repeat(64),
        tokenEncrypted: 'v1:encrypted',
      })
      .returning();
    if (!link) throw new Error('Expected portal_link');

    await expect(
      dbClient.insert(portalLinks).values({
        projectId: project.id,
        clientId: client.id,
        tokenHash: '2'.repeat(64),
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(portalLinks).values({
        projectId: project.id,
        clientId: client.id,
        tokenHash: '1'.repeat(64),
      }),
    ).rejects.toThrow();

    // portal_magic_link_tokens
    const [magic] = await dbClient
      .insert(portalMagicLinkTokens)
      .values({
        portalLinkId: link.id,
        clientId: client.id,
        contactId: contact.id,
        tokenHash: '3'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        requestIpAnonymized: '198.51.100.0',
      })
      .returning();
    expect(magic?.tokenHash).toBe('3'.repeat(64));

    // portal_sessions
    const [session] = await dbClient
      .insert(portalSessions)
      .values({
        portalLinkId: link.id,
        projectId: project.id,
        clientId: client.id,
        contactId: contact.id,
        sessionTokenHash: '4'.repeat(64),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        maxExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
      .returning();
    expect(session?.sessionTokenHash).toBe('4'.repeat(64));

    // portal_messages CHECK constraints (body 1..4000, author_role)
    await expect(
      dbClient.insert(portalMessages).values({
        projectId: project.id,
        clientId: client.id,
        authorRole: 'client',
        contactId: contact.id,
        body: '',
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(portalMessages).values({
        projectId: project.id,
        clientId: client.id,
        authorRole: 'client',
        contactId: contact.id,
        body: 'x'.repeat(4001),
      }),
    ).rejects.toThrow();

    await expect(
      dbClient.insert(portalMessages).values({
        projectId: project.id,
        clientId: client.id,
        authorRole: 'admin' as 'owner',
        body: 'Invalid role',
      }),
    ).rejects.toThrow();

    const [msg] = await dbClient
      .insert(portalMessages)
      .values({
        projectId: project.id,
        clientId: client.id,
        authorRole: 'client',
        contactId: contact.id,
        body: 'Hello studio, looking forward to the shoot!',
        senderIpAnonymized: '198.51.100.0',
      })
      .returning();
    expect(msg?.body).toContain('looking forward');

    // unsubscribe_tokens 1:1 unique contact_id and unique token_hash
    const [unsub] = await dbClient
      .insert(unsubscribeTokens)
      .values({
        contactId: contact.id,
        clientId: client.id,
        tokenHash: '5'.repeat(64),
        tokenEncrypted: 'v1:unsub',
      })
      .returning();
    expect(unsub?.tokenHash).toBe('5'.repeat(64));

    await expect(
      dbClient.insert(unsubscribeTokens).values({
        contactId: contact.id,
        clientId: client.id,
        tokenHash: '6'.repeat(64),
      }),
    ).rejects.toThrow();

    // Verify Drizzle relational queries resolve cleanly across all 5 portal tables
    const relLink = await dbClient.query.portalLinks.findFirst({
      with: { project: true, client: true, magicLinkTokens: true, sessions: true },
    });
    expect(relLink?.id).toBe(link.id);
    const relMagic = await dbClient.query.portalMagicLinkTokens.findFirst({
      with: { portalLink: true, client: true, contact: true },
    });
    expect(relMagic?.id).toBe(magic?.id);
    const relSession = await dbClient.query.portalSessions.findFirst({
      with: { portalLink: true, project: true, client: true, contact: true },
    });
    expect(relSession?.id).toBe(session?.id);
    const relMsg = await dbClient.query.portalMessages.findFirst({
      with: { project: true, client: true, contact: true },
    });
    expect(relMsg?.id).toBe(msg?.id);
    const relUnsub = await dbClient.query.unsubscribeTokens.findFirst({
      with: { contact: true, client: true },
    });
    expect(relUnsub?.id).toBe(unsub?.id);

    // Cascade delete from project removes portal_links, magic links, sessions, messages
    await dbClient.delete(projects).where(eq(projects.id, project.id));
    expect(await dbClient.select().from(portalLinks)).toHaveLength(0);
    expect(await dbClient.select().from(portalMagicLinkTokens)).toHaveLength(0);
    expect(await dbClient.select().from(portalSessions)).toHaveLength(0);
    expect(await dbClient.select().from(portalMessages)).toHaveLength(0);

    // Cascade delete from client_contacts removes unsubscribe_tokens
    await dbClient.delete(clientContacts).where(eq(clientContacts.id, contact.id));
    expect(await dbClient.select().from(unsubscribeTokens)).toHaveLength(0);
  });

  it('AC-4: stores, reads, verifies SHA-256, and deletes branding logos under branding/ while rejecting SVG, traversal, and > 2 MiB payloads', async () => {
    const rawPng = buildMinimalPng();
    const saved = await savePortalLogo({
      storageKey: 'branding/studio-logo-test.png',
      rawBuffer: rawPng,
    });

    expect(saved.storageKey).toBe('branding/studio-logo-test.png');
    expect(saved.mimeType).toBe('image/png');
    expect(saved.exifStripped).toBe(true);
    expect(saved.byteSize).toBeLessThan(rawPng.byteLength);

    const diskPath = path.resolve(tmpStorageDir, saved.storageKey);
    const diskBytes = await fsp.readFile(diskPath);
    expect(diskBytes.toString('ascii')).not.toContain('GPS=48.1351');
    expect(createHash('sha256').update(diskBytes).digest('hex')).toBe(saved.sha256);

    const readBack = await readPortalLogo(saved.storageKey, saved.sha256);
    expect(readBack.equals(diskBytes)).toBe(true);

    // Tamper detection
    const mutated = Buffer.from(diskBytes);
    mutated[mutated.byteLength - 1] = (mutated[mutated.byteLength - 1] ?? 0) ^ 0xff;
    await fsp.writeFile(diskPath, mutated);
    await expect(readPortalLogo(saved.storageKey, saved.sha256)).rejects.toThrow(
      TamperedBrandingFileError,
    );

    // Delete idempotently & missing file throws BrandingFileNotFoundError
    await deletePortalLogo(saved.storageKey);
    await expect(readPortalLogo(saved.storageKey, saved.sha256)).rejects.toThrow(
      BrandingFileNotFoundError,
    );

    // Reject SVG, traversal, cross-domain, and > 2 MiB payloads fail-closed
    expect(() => validateBrandingStorageKey('branding/logo.svg')).toThrow(InvalidStorageKeyError);
    expect(() => validateBrandingStorageKey('branding/../secrets')).toThrow(InvalidStorageKeyError);
    expect(() => validateBrandingStorageKey('questionnaires/2026/q1/f1.png')).toThrow(
      InvalidStorageKeyError,
    );

    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    await expect(
      savePortalLogo({ storageKey: 'branding/studio-logo-test.png', rawBuffer: svgPayload }),
    ).rejects.toThrow(UnsupportedUploadTypeError);

    const oversized = Buffer.alloc(MAX_PORTAL_LOGO_BYTES + 1, 0x00);
    await expect(
      savePortalLogo({ storageKey: 'branding/studio-logo-test.png', rawBuffer: oversized }),
    ).rejects.toThrow(QuestionnaireFileTooLargeError);

    await expect(readPortalLogo('branding/studio-logo-test.png', 'invalid-sha')).rejects.toThrow(
      BrandingStorageValidationError,
    );

    // logoId builder, explicit driver, extension mismatch, and small-limit StorageValidationError mapping
    expect(buildBrandingLogoStorageKey('abc-123', '.webp')).toBe(
      'branding/studio-logo-abc-123.webp',
    );
    expect(() => buildBrandingLogoStorageKey('../bad', '.png')).toThrow(
      BrandingStorageValidationError,
    );
    expect(() => buildBrandingLogoStorageKey('ok', '.svg' as '.png')).toThrow(
      BrandingStorageValidationError,
    );

    await expect(savePortalLogo({ rawBuffer: rawPng })).rejects.toThrow(
      BrandingStorageValidationError,
    );
    await expect(
      savePortalLogo({ storageKey: 'branding/studio-logo-test.jpg', rawBuffer: rawPng }),
    ).rejects.toThrow(BrandingStorageValidationError);

    const savedById = await savePortalLogo({
      logoId: 'by-id-01',
      rawBuffer: rawPng,
      storageDir: tmpStorageDir,
    });
    expect(savedById.storageKey).toBe('branding/studio-logo-by-id-01.png');

    const explicitDriver = createLocalStorageDriver({
      ...PORTAL_BRANDING_STORAGE_POLICY,
      storageDir: tmpStorageDir,
    });
    const viaDriver = await readPortalLogo(savedById.storageKey, savedById.sha256, explicitDriver);
    expect(viaDriver.byteLength).toBe(savedById.byteSize);

    const smallDriver = createLocalStorageDriver({
      ...PORTAL_BRANDING_STORAGE_POLICY,
      storageDir: tmpStorageDir,
      maxByteSize: 8,
    });
    await expect(
      readPortalLogo(savedById.storageKey, savedById.sha256, smallDriver),
    ).rejects.toThrow(BrandingStorageValidationError);

    await deletePortalLogo(savedById.storageKey, explicitDriver);
  });

  it('AC-5: ADR-0022 is Accepted (D1(a)-D8(a)) and data-inventory.md §15 documents all E9 tables and branding columns', async () => {
    const adrPath = path.resolve(process.cwd(), 'docs/architecture/adr/0022-client-portal.md');
    expect(fs.existsSync(adrPath)).toBe(true);
    const adrContent = fs.readFileSync(adrPath, 'utf8');
    expect(adrContent).toMatch(/Status:\s*Accepted/);
    expect(adrContent).toContain('D1(a)');
    expect(adrContent).toContain('D8(a)');

    const inventoryPath = path.resolve(process.cwd(), 'docs/privacy/data-inventory.md');
    const inventoryContent = fs.readFileSync(inventoryPath, 'utf8');
    expect(inventoryContent).toContain('## 15.');
    expect(inventoryContent).toContain('studio_settings.portal_logo_storage_key');
    expect(inventoryContent).toContain('studio_settings.portal_brand_accent_hex');
    expect(inventoryContent).toContain('studio_settings.portal_default_expiry_days');
    expect(inventoryContent).toContain('portal_links.');
    expect(inventoryContent).toContain('portal_magic_link_tokens.');
    expect(inventoryContent).toContain('portal_sessions.');
    expect(inventoryContent).toContain('portal_messages.');
    expect(inventoryContent).toContain('unsubscribe_tokens.');

    // Retention worker bundle builds cleanly with zero next/headers references
    const buildRetentionMod = (await import('../../scripts/build-retention.mjs')) as {
      buildRetention: () => Promise<{ errors: unknown[] }>;
    };
    const buildRes = await buildRetentionMod.buildRetention();
    expect(buildRes.errors).toHaveLength(0);
    const workerBundle = fs.readFileSync(
      path.resolve(process.cwd(), 'dist/retention/worker.mjs'),
      'utf8',
    );
    expect(workerBundle).not.toContain('next/headers');
  });
});
