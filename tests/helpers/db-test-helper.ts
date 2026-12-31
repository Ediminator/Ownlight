import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/server/db/schema';
import type { QueryClient } from '@/server/settings/repo';

export interface CreateIsolatedTestDatabaseOptions {
  fresh?: boolean;
  drizzleDir?: string;
}

export interface TestDatabaseInstance {
  client: PGlite;
  db: QueryClient;
  reset: () => Promise<void>;
  destroy: () => Promise<void>;
}

const defaultDrizzleDir = path.resolve(import.meta.dirname, '../../drizzle');

/**
 * Reads and concatenates all committed SQL migration files from the drizzle/ directory in order.
 */
let cachedSql: string | null = null;

export function loadMigrationSql(customDrizzleDir?: string): string {
  if (!customDrizzleDir && cachedSql) {
    return cachedSql;
  }

  const targetDrizzleDir = customDrizzleDir ?? defaultDrizzleDir;
  const metaJournalPath = path.resolve(targetDrizzleDir, 'meta/_journal.json');
  let combinedSql: string;

  if (fs.existsSync(metaJournalPath)) {
    const journal = JSON.parse(fs.readFileSync(metaJournalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    const sqlStatements: string[] = [];
    for (const entry of journal.entries) {
      const sqlFile = path.resolve(targetDrizzleDir, `${entry.tag}.sql`);
      if (fs.existsSync(sqlFile)) {
        sqlStatements.push(fs.readFileSync(sqlFile, 'utf8'));
      }
    }
    combinedSql = sqlStatements.join('\n');
  } else {
    // Fallback: read all .sql files sorted
    const sqlFiles = fs
      .readdirSync(targetDrizzleDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    combinedSql = sqlFiles
      .map((f) => fs.readFileSync(path.resolve(targetDrizzleDir, f), 'utf8'))
      .join('\n');
  }

  if (!customDrizzleDir) {
    cachedSql = combinedSql;
  }
  return combinedSql;
}

/**
 * Boots a temporary in-memory PGlite, executes the provided migration SQL,
 * and exports an uncompressed PGDATA tarball Blob via dumpDataDir('none').
 */
export async function buildPgliteSnapshotBlob(migrationSql: string): Promise<Blob> {
  const client = new PGlite();
  try {
    await client.exec(migrationSql);
    return await client.dumpDataDir('none');
  } finally {
    await client.close();
  }
}

/**
 * Boots a temporary in-memory PGlite, executes the provided migration SQL,
 * and exports an uncompressed PGDATA tarball as a Uint8Array via dumpDataDir('none').
 */
export async function buildPgliteSnapshotBytes(migrationSql: string): Promise<Uint8Array> {
  const dumped = await buildPgliteSnapshotBlob(migrationSql);
  return new Uint8Array(await dumped.arrayBuffer());
}

let cachedFileSnapshot: { path: string; blob: Blob } | null = null;
let cachedFallbackBlob: Blob | null = null;
let cachedFallbackPromise: Promise<Blob> | null = null;

async function getSnapshotBlob(): Promise<Blob> {
  const snapshotPath = process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH;
  if (snapshotPath && fs.existsSync(snapshotPath) && fs.statSync(snapshotPath).size > 0) {
    if (cachedFileSnapshot?.path === snapshotPath) {
      return cachedFileSnapshot.blob;
    }
    const blob = await fs.openAsBlob(snapshotPath);
    cachedFileSnapshot = { path: snapshotPath, blob };
    return blob;
  }

  if (cachedFallbackBlob) {
    return cachedFallbackBlob;
  }

  cachedFallbackPromise ??= buildPgliteSnapshotBlob(loadMigrationSql())
    .then((dumped) => {
      cachedFallbackBlob = dumped;
      return dumped;
    })
    .finally(() => {
      cachedFallbackPromise = null;
    });

  return cachedFallbackPromise;
}

/**
 * Truncates all base tables in the public schema except __drizzle_migrations
 * using a single batched TRUNCATE TABLE ... RESTART IDENTITY CASCADE statement.
 */
async function resetPublicTables(client: PGlite): Promise<void> {
  const tablesResult = await client.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
       AND table_name <> '__drizzle_migrations'
     ORDER BY table_name`,
  );

  if (tablesResult.rows.length === 0) {
    return;
  }

  const quotedTables = tablesResult.rows
    .map((row) => `"${row.table_name.replaceAll('"', '""')}"`)
    .join(', ');

  await client.exec(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE;`);
}

/**
 * Creates an isolated in-memory test database instance with all migrations applied.
 * Loads from the pre-migrated PGlite snapshot by default for fast boot, or executes
 * loadMigrationSql() directly when `{ fresh: true }` is passed.
 */
export async function createIsolatedTestDatabase(
  options?: CreateIsolatedTestDatabaseOptions,
): Promise<TestDatabaseInstance> {
  let client: PGlite;

  if (options?.fresh === true) {
    client = new PGlite();
    await client.exec(loadMigrationSql(options.drizzleDir));
  } else {
    const snapshotBlob = await getSnapshotBlob();
    client = new PGlite({
      loadDataDir: snapshotBlob,
    });
    await client.waitReady;
  }

  const db = drizzle(client, { schema }) as unknown as QueryClient;

  return {
    client,
    db,
    reset: async () => {
      await resetPublicTables(client);
    },
    destroy: async () => {
      await client.close();
    },
  };
}
