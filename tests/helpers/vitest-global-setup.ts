import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPgliteSnapshotBytes, loadMigrationSql } from './db-test-helper';

const SNAPSHOT_FILE_PREFIX = 'ownlight-pglite-snap-';
const SNAPSHOT_FILE_SUFFIX = '.tar';

const defaultDrizzleDir = path.resolve(import.meta.dirname, '../../drizzle');

export interface SnapshotLifecycleOptions {
  drizzleDir?: string;
  tmpDir?: string;
  updateEnv?: boolean;
}

export interface SnapshotLifecycle {
  setup: () => Promise<void>;
  teardown: () => Promise<void>;
  getSnapshotPath: () => string;
}

/**
 * Returns the canonical snapshot filename for a given migration SHA-256 hash.
 */
export function getSnapshotFileName(hash: string): string {
  return `${SNAPSHOT_FILE_PREFIX}${hash}${SNAPSHOT_FILE_SUFFIX}`;
}

/**
 * Computes a deterministic SHA-256 cache key over drizzle/meta/_journal.json
 * and the ordered SQL migration files in drizzle/.
 */
export function computeMigrationSnapshotHash(drizzleDirPath?: string): string {
  const targetDrizzleDir = drizzleDirPath ?? defaultDrizzleDir;
  const metaJournalPath = path.resolve(targetDrizzleDir, 'meta/_journal.json');
  const hash = crypto.createHash('sha256');

  if (fs.existsSync(metaJournalPath)) {
    const journalBytes = fs.readFileSync(metaJournalPath);
    hash.update('journal:');
    hash.update(journalBytes);
    hash.update('\n');

    const journal = JSON.parse(journalBytes.toString('utf8')) as {
      entries?: { tag: string }[];
    };

    for (const entry of journal.entries ?? []) {
      const sqlFile = path.resolve(targetDrizzleDir, `${entry.tag}.sql`);
      if (fs.existsSync(sqlFile)) {
        hash.update(`sql:${entry.tag}:`);
        hash.update(fs.readFileSync(sqlFile));
        hash.update('\n');
      }
    }
  } else if (fs.existsSync(targetDrizzleDir)) {
    const sqlFiles = fs
      .readdirSync(targetDrizzleDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of sqlFiles) {
      hash.update(`sql:${file}:`);
      hash.update(fs.readFileSync(path.resolve(targetDrizzleDir, file)));
      hash.update('\n');
    }
  }

  return hash.digest('hex');
}

/**
 * Creates a globalSetup/teardown lifecycle bound to a drizzle directory and temp directory.
 */
export function createSnapshotLifecycle(options?: SnapshotLifecycleOptions): SnapshotLifecycle {
  const drizzleDir = options?.drizzleDir ?? defaultDrizzleDir;
  const tmpDir = options?.tmpDir ?? os.tmpdir();
  const updateEnv = options?.updateEnv ?? true;
  let sessionSnapshotPath: string | null = null;

  const getSnapshotPath = (): string => {
    if (sessionSnapshotPath) {
      return sessionSnapshotPath;
    }
    const hash = computeMigrationSnapshotHash(drizzleDir);
    return path.join(tmpDir, getSnapshotFileName(hash));
  };

  const setup = async (): Promise<void> => {
    const hash = computeMigrationSnapshotHash(drizzleDir);
    const snapshotPath = path.join(tmpDir, getSnapshotFileName(hash));
    sessionSnapshotPath = snapshotPath;

    fs.mkdirSync(tmpDir, { recursive: true });

    const exists = fs.existsSync(snapshotPath) && fs.statSync(snapshotPath).size > 0;
    if (!exists) {
      const migrationSql = loadMigrationSql(drizzleDir);
      const snapshotBytes = await buildPgliteSnapshotBytes(migrationSql);
      const tempPath = `${snapshotPath}.tmp.${String(process.pid)}.${String(Date.now())}`;
      try {
        fs.writeFileSync(tempPath, snapshotBytes);
        fs.renameSync(tempPath, snapshotPath);
      } catch (err) {
        fs.rmSync(tempPath, { force: true });
        throw err;
      }
    }

    if (updateEnv) {
      process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH = snapshotPath;
    }
  };

  const teardown = (): Promise<void> => {
    if (sessionSnapshotPath) {
      fs.rmSync(sessionSnapshotPath, { force: true });
      sessionSnapshotPath = null;
    }

    if (fs.existsSync(tmpDir)) {
      for (const entry of fs.readdirSync(tmpDir)) {
        if (
          entry.startsWith(SNAPSHOT_FILE_PREFIX) &&
          (entry.endsWith(SNAPSHOT_FILE_SUFFIX) || entry.includes(`${SNAPSHOT_FILE_SUFFIX}.tmp.`))
        ) {
          fs.rmSync(path.join(tmpDir, entry), { force: true });
        }
      }
    }

    if (updateEnv) {
      delete process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH;
    }

    return Promise.resolve();
  };

  return {
    setup,
    teardown,
    getSnapshotPath,
  };
}

const defaultLifecycle = createSnapshotLifecycle();

export async function setup(): Promise<void> {
  await defaultLifecycle.setup();
}

export async function teardown(): Promise<void> {
  await defaultLifecycle.teardown();
}
