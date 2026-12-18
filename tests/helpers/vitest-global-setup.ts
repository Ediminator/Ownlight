import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPgliteSnapshotBytes, loadMigrationSql } from './db-test-helper';

const SESSION_DIR_PREFIX = 'ownlight-pglite-';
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

function isNodeErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === code
  );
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

  try {
    const journalBytes = fs.readFileSync(metaJournalPath);
    hash.update('journal:');
    hash.update(journalBytes);
    hash.update('\n');

    const journal = JSON.parse(journalBytes.toString('utf8')) as {
      entries?: { tag: string }[];
    };

    for (const entry of journal.entries ?? []) {
      const sqlFile = path.resolve(targetDrizzleDir, `${entry.tag}.sql`);
      try {
        const sqlBytes = fs.readFileSync(sqlFile);
        hash.update(`sql:${entry.tag}:`);
        hash.update(sqlBytes);
        hash.update('\n');
      } catch (err) {
        if (!isNodeErrorCode(err, 'ENOENT')) {
          throw err;
        }
      }
    }
  } catch (err) {
    if (!isNodeErrorCode(err, 'ENOENT')) {
      throw err;
    }

    try {
      const sqlFiles = fs
        .readdirSync(targetDrizzleDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      for (const file of sqlFiles) {
        hash.update(`sql:${file}:`);
        hash.update(fs.readFileSync(path.resolve(targetDrizzleDir, file)));
        hash.update('\n');
      }
    } catch (dirErr) {
      if (!isNodeErrorCode(dirErr, 'ENOENT')) {
        throw dirErr;
      }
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
  let sessionDir: string | null = null;
  let sessionHash: string | null = null;
  let sessionSnapshotPath: string | null = null;

  const getSnapshotPath = (): string => {
    if (sessionSnapshotPath) {
      return sessionSnapshotPath;
    }
    const hash = computeMigrationSnapshotHash(drizzleDir);
    return path.join(sessionDir ?? tmpDir, getSnapshotFileName(hash));
  };

  const setup = async (): Promise<void> => {
    const hash = computeMigrationSnapshotHash(drizzleDir);
    if (sessionDir && sessionHash === hash && sessionSnapshotPath) {
      if (updateEnv) {
        process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH = sessionSnapshotPath;
      }
      return;
    }

    fs.mkdirSync(tmpDir, { recursive: true });
    sessionDir ??= fs.mkdtempSync(path.join(tmpDir, SESSION_DIR_PREFIX));

    const snapshotPath = path.join(sessionDir, getSnapshotFileName(hash));
    const migrationSql = loadMigrationSql(drizzleDir);
    const snapshotBytes = await buildPgliteSnapshotBytes(migrationSql);

    try {
      fs.writeFileSync(snapshotPath, snapshotBytes, { mode: 0o600, flag: 'wx' });
    } catch (err) {
      if (!isNodeErrorCode(err, 'EEXIST')) {
        fs.rmSync(snapshotPath, { force: true });
        throw err;
      }
    }

    sessionHash = hash;
    sessionSnapshotPath = snapshotPath;

    if (updateEnv) {
      process.env.OWNLIGHT_PGLITE_SNAPSHOT_PATH = snapshotPath;
    }
  };

  const teardown = (): Promise<void> => {
    if (sessionDir) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
      sessionDir = null;
    }
    sessionHash = null;
    sessionSnapshotPath = null;

    try {
      for (const entry of fs.readdirSync(tmpDir)) {
        if (entry.startsWith(SESSION_DIR_PREFIX)) {
          fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
        }
      }
    } catch (err) {
      if (!isNodeErrorCode(err, 'ENOENT')) {
        throw err;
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
