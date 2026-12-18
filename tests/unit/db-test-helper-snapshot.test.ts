import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createIsolatedTestDatabase,
  loadMigrationSql,
  type TestDatabaseInstance,
} from '../helpers/db-test-helper';
import {
  computeMigrationSnapshotHash,
  createSnapshotLifecycle,
  getSnapshotFileName,
} from '../helpers/vitest-global-setup';
import vitestConfig from '../../vitest.config';
import {
  auditEvents,
  clients,
  clientContacts,
  inquiryForms,
  inquiryFormNoticeVersions,
  leads,
  studioSettings,
} from '@/server/db/schema';

describe('TASK-0087: Vitest pre-migrated PGlite snapshot and testDb.reset()', () => {
  const tempDirs: string[] = [];
  const dbsToClose: TestDatabaseInstance[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (dbsToClose.length > 0) {
      const db = dbsToClose.pop();
      if (db) {
        await db.destroy();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('AC-1: vitest.config.ts registers vitest-global-setup.ts and preserves 85% coverage thresholds unchanged', () => {
    const testCfg = vitestConfig.test;
    expect(testCfg).toBeDefined();
    expect(testCfg?.globalSetup).toEqual(['./tests/helpers/vitest-global-setup.ts']);
    expect(testCfg?.globals).toBe(true);
    expect(testCfg?.environment).toBe('node');
    expect(testCfg?.testTimeout).toBe(60000);
    expect(testCfg?.hookTimeout).toBe(60000);
    expect(testCfg?.coverage).toBeDefined();
    expect(testCfg?.coverage?.thresholds).toEqual({
      lines: 85,
      branches: 85,
      functions: 85,
      statements: 85,
    });
    expect(testCfg?.coverage?.include).toEqual(['src/**']);
    expect(testCfg?.coverage?.exclude).toEqual(['src/types/**', '**/*.d.ts']);

    const hashA = computeMigrationSnapshotHash();
    const hashB = computeMigrationSnapshotHash();
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('AC-1, AC-6, I1-CI01, I1-S01: snapshot lifecycle builds snapshot once in a private mkdtempSync session dir, reuses matching file, and cleans up session dir and stale entries on teardown', async () => {
    const drizzleDir = makeTempDir('ownlight-drizzle-');
    const tmpDir = makeTempDir('ownlight-snap-tmp-');
    fs.mkdirSync(path.join(drizzleDir, 'meta'), { recursive: true });
    fs.writeFileSync(
      path.join(drizzleDir, 'meta/_journal.json'),
      JSON.stringify({
        version: '7',
        dialect: 'postgresql',
        entries: [
          { idx: 0, version: '7', when: 1700000000000, tag: '0000_init', breakpoints: true },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(drizzleDir, '0000_init.sql'),
      'CREATE TABLE sample_items (id integer PRIMARY KEY, label text NOT NULL);',
    );

    const staleFile = path.join(tmpDir, 'ownlight-pglite-snap-stale0000.tar');
    fs.writeFileSync(staleFile, 'stale-data');
    const staleDir = path.join(tmpDir, 'ownlight-pglite-stale-dir');
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, 'old.tar'), 'stale-dir-data');

    const lifecycle = createSnapshotLifecycle({
      drizzleDir,
      tmpDir,
      updateEnv: false,
    });

    await lifecycle.setup();
    const snapPath = lifecycle.getSnapshotPath();
    const sessionDir = path.dirname(snapPath);
    expect(sessionDir).not.toBe(tmpDir);
    expect(path.dirname(sessionDir)).toBe(tmpDir);
    expect(path.basename(sessionDir).startsWith('ownlight-pglite-')).toBe(true);
    expect(path.basename(snapPath)).toBe(
      getSnapshotFileName(computeMigrationSnapshotHash(drizzleDir)),
    );
    expect(fs.existsSync(snapPath)).toBe(true);
    const statBefore = fs.statSync(snapPath);
    expect(statBefore.size).toBeGreaterThan(0);

    if (process.platform !== 'win32') {
      expect(fs.statSync(sessionDir).mode & 0o777).toBe(0o700);
      expect(statBefore.mode & 0o777).toBe(0o600);
    }

    // Calling setup() a second time with same hash reuses the existing snapshot without rewriting it
    await lifecycle.setup();
    expect(lifecycle.getSnapshotPath()).toBe(snapPath);
    const statAfter = fs.statSync(snapPath);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);

    await lifecycle.teardown();
    expect(fs.existsSync(snapPath)).toBe(false);
    expect(fs.existsSync(sessionDir)).toBe(false);
    expect(fs.existsSync(staleFile)).toBe(false);
    expect(fs.existsSync(staleDir)).toBe(false);

    // Teardown remains safe when tmpDir no longer exists (ENOENT handling)
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await expect(lifecycle.teardown()).resolves.toBeUndefined();
  });

  it('I2-CI01: vitest-global-setup.ts contains zero fs.existsSync or fs.statSync TOCTOU checks', () => {
    const setupSource = fs.readFileSync(
      path.resolve(import.meta.dirname, '../helpers/vitest-global-setup.ts'),
      'utf8',
    );
    expect(setupSource).not.toContain('existsSync');
    expect(setupSource).not.toContain('statSync');
    expect(setupSource).toContain("flag: 'wx'");
  });

  it('AC-2: createIsolatedTestDatabase() loads pre-migrated snapshot when OWNLIGHT_PGLITE_SNAPSHOT_PATH is set and falls back cleanly when unset', async () => {
    const dbFromGlobal = await createIsolatedTestDatabase();
    dbsToClose.push(dbFromGlobal);

    const tablesRes = await dbFromGlobal.client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
    );
    const tableNames = tablesRes.rows.map((r) => r.table_name);
    expect(tableNames).toContain('studio_settings');
    expect(tableNames).toContain('clients');
    expect(tableNames).toContain('audit_events');

    // Negative / standalone fallback path: unset OWNLIGHT_PGLITE_SNAPSHOT_PATH
    const previousEnv = process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH;
    delete process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH;
    try {
      const dbFallback = await createIsolatedTestDatabase();
      dbsToClose.push(dbFallback);

      const fallbackTables = await dbFallback.client.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'studio_settings'",
      );
      expect(fallbackTables.rows).toHaveLength(1);
    } finally {
      if (previousEnv !== undefined) {
        process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH = previousEnv;
      }
    }
  });

  it('AC-3: createIsolatedTestDatabase({ fresh: true }) executes loadMigrationSql directly and isolates DDL mutations from subsequent instances', async () => {
    expect(loadMigrationSql().length).toBeGreaterThan(0);

    const freshDb = await createIsolatedTestDatabase({ fresh: true });
    dbsToClose.push(freshDb);

    await freshDb.client.exec('ALTER TABLE studio_settings ADD COLUMN test_ddl_marker text;');
    const freshCols = await freshDb.client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'studio_settings' AND column_name = 'test_ddl_marker'",
    );
    expect(freshCols.rows).toHaveLength(1);

    const nextDb = await createIsolatedTestDatabase();
    dbsToClose.push(nextDb);

    const nextCols = await nextDb.client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'studio_settings' AND column_name = 'test_ddl_marker'",
    );
    expect(nextCols.rows).toHaveLength(0);
  });

  it('AC-4: testDb.reset() truncates all public base tables except __drizzle_migrations with RESTART IDENTITY CASCADE without failing on audit_events_append_only', async () => {
    const testDb = await createIsolatedTestDatabase();
    dbsToClose.push(testDb);

    // Create __drizzle_migrations table in public schema to verify reset() preserves it
    await testDb.client.exec(`
      CREATE TABLE IF NOT EXISTS public.__drizzle_migrations (
        id serial PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      );
      INSERT INTO public.__drizzle_migrations (hash, created_at) VALUES ('hash-0001', 1700000000);
    `);

    const studioId = '01920000-0000-7000-8000-000000000101';
    const clientId = '01920000-0000-7000-8000-000000000102';
    const contactId = '01920000-0000-7000-8000-000000000103';
    const formId = '01920000-0000-7000-8000-000000000104';
    const noticeId = '01920000-0000-7000-8000-000000000105';
    const leadId = '01920000-0000-7000-8000-000000000106';
    const auditId = '01920000-0000-7000-8000-000000000107';

    await testDb.db.insert(studioSettings).values({
      id: studioId,
      studio_name: 'Reset Verification Studio',
      default_locale: 'en',
      timezone: 'UTC',
      currency: 'EUR',
    });

    await testDb.db.insert(clients).values({
      id: clientId,
      kind: 'person',
      displayName: 'Alex Example',
      preferredLocale: 'en',
    });

    await testDb.db.insert(clientContacts).values({
      id: contactId,
      clientId,
      givenName: 'Alex',
      familyName: 'Example',
      email: 'alex@example.com',
      emailNormalized: 'alex@example.com',
      isPrimary: true,
    });

    await testDb.db.insert(inquiryForms).values({
      id: formId,
      slug: 'resettest',
      name: 'Reset Inquiry Form',
      status: 'published',
      defaultLocale: 'en',
      fields: [{ key: 'email', enabled: true, required: true, order: 1 }],
      eventTypes: [{ key: 'wedding', label_en: 'Wedding', label_de: 'Hochzeit' }],
    });

    await testDb.db.insert(inquiryFormNoticeVersions).values({
      id: noticeId,
      formId,
      version: 1,
      acknowledgementTextEn: 'I accept the privacy notice.',
      acknowledgementTextDe: 'Ich akzeptiere den Datenschutzhinweis.',
      privacyPolicyUrl: 'https://example.com/privacy',
      createdByActorId: 'owner-1',
    });

    await testDb.db.insert(leads).values({
      id: leadId,
      clientId,
      formId,
      noticeVersionId: noticeId,
      noticeAcknowledgedAt: new Date('2026-01-01T00:00:00.000Z'),
      status: 'converted',
      verification: 'verified',
      deliveryMode: 'hosted',
      locale: 'en',
      givenName: 'Alex',
      email: 'alex@example.com',
      emailNormalized: 'alex@example.com',
    });

    await testDb.db.insert(auditEvents).values({
      id: auditId,
      actorType: 'owner',
      actorId: 'owner-1',
      action: 'client.created',
      targetType: 'client',
      targetId: clientId,
      outcome: 'success',
      metadata: { source: 'test' },
    });

    // Confirm audit_events_append_only trigger is active and blocks UPDATE
    await expect(
      testDb.client.exec("UPDATE audit_events SET action = 'tampered';"),
    ).rejects.toThrow(/audit_events rows cannot be updated/i);

    await testDb.reset();

    for (const table of [
      'audit_events',
      'studio_settings',
      'clients',
      'client_contacts',
      'leads',
      'inquiry_forms',
      'inquiry_form_notice_versions',
      'pipeline_stages',
    ]) {
      const countRes = await testDb.client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM "${table}"`,
      );
      expect(Number(countRes.rows[0]?.cnt)).toBe(0);
    }

    const migrationsRes = await testDb.client.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM public.__drizzle_migrations',
    );
    expect(Number(migrationsRes.rows[0]?.cnt)).toBe(1);

    // Trigger remains intact after reset()
    await testDb.db.insert(auditEvents).values({
      id: '01920000-0000-7000-8000-000000000108',
      actorType: 'system',
      actorId: 'reset-check',
      action: 'client.created',
      targetType: 'client',
      targetId: clientId,
      outcome: 'success',
      metadata: null,
    });
    await expect(
      testDb.client.exec("UPDATE audit_events SET action = 'tampered';"),
    ).rejects.toThrow(/audit_events rows cannot be updated/i);
  });

  it('AC-5: computeMigrationSnapshotHash produces distinct SHA-256 keys when SQL or _journal.json changes', () => {
    const dir = makeTempDir('ownlight-hash-');
    const metaDir = path.join(dir, 'meta');
    fs.mkdirSync(metaDir, { recursive: true });

    const journal = {
      version: '7',
      dialect: 'postgresql',
      entries: [
        { idx: 0, version: '7', when: 1700000000000, tag: '0000_first', breakpoints: true },
        { idx: 1, version: '7', when: 1700000001000, tag: '0001_second', breakpoints: true },
      ],
    };
    fs.writeFileSync(path.join(metaDir, '_journal.json'), JSON.stringify(journal));
    fs.writeFileSync(path.join(dir, '0000_first.sql'), 'CREATE TABLE t1 (id int);');
    fs.writeFileSync(path.join(dir, '0001_second.sql'), 'CREATE TABLE t2 (id int);');

    const baselineHash = computeMigrationSnapshotHash(dir);

    // Mutate SQL content
    fs.writeFileSync(path.join(dir, '0001_second.sql'), 'CREATE TABLE t2 (id int, note text);');
    const sqlChangedHash = computeMigrationSnapshotHash(dir);
    expect(sqlChangedHash).not.toBe(baselineHash);

    // Restore SQL, mutate _journal.json
    fs.writeFileSync(path.join(dir, '0001_second.sql'), 'CREATE TABLE t2 (id int);');
    fs.writeFileSync(
      path.join(metaDir, '_journal.json'),
      JSON.stringify({
        ...journal,
        entries: [journal.entries[1], journal.entries[0]],
      }),
    );
    const journalChangedHash = computeMigrationSnapshotHash(dir);
    expect(journalChangedHash).not.toBe(baselineHash);
    expect(journalChangedHash).not.toBe(sqlChangedHash);
  });
});
