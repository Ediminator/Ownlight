import { PGlite } from '@electric-sql/pglite';
import { hash } from '@node-rs/argon2';
import { drizzle } from 'drizzle-orm/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { seedDemo } from '../../scripts/seed-demo.mjs';
import { generateUuidV7 } from '../../src/lib/id';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './e2e-global-setup';

const ARGON2ID_OPTIONS = {
  memoryCost: 65536,
  timeCost: 3,
  outputLen: 32,
  parallelism: 4,
  algorithm: 2,
} as const;

/**
 * Isolated Playwright globalSetup for forced MFA enforcement E2E (AC-8).
 * Pre-seeds ./.pglite-e2e-mfa before Next.js boots so no concurrent PGlite
 * handles ever contend on the same data directory.
 */
export default async function mfaGlobalSetup(): Promise<void> {
  const dbDir = path.resolve('./.pglite-e2e-mfa');
  fs.rmSync(dbDir, { recursive: true, force: true });

  const pglite = new PGlite(dbDir);
  await pglite.waitReady;

  try {
    const drizzleDir = path.resolve('./drizzle');
    const sqlFiles = fs
      .readdirSync(drizzleDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of sqlFiles) {
      const sql = fs.readFileSync(path.join(drizzleDir, file), 'utf8');
      await pglite.exec(sql);
    }

    const dbClient = drizzle(pglite);
    await seedDemo({
      dbClient,
      seed: 42,
      forceDemo: true,
      nodeEnv: 'test',
    });

    const now = new Date().toISOString();
    const ownerId = generateUuidV7();
    const accountId = generateUuidV7();
    const passwordHash = await hash(E2E_OWNER_PASSWORD, ARGON2ID_OPTIONS);

    await pglite.query(
      `INSERT INTO "user" (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ($1, 'Studio Owner', $2, true, 'owner', $3, $3)`,
      [ownerId, E2E_OWNER_EMAIL, now],
    );

    await pglite.query(
      `INSERT INTO "account" (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES ($1, $2, 'credential', $3, $4, $5, $5)`,
      [accountId, E2E_OWNER_EMAIL, ownerId, passwordHash, now],
    );

    const postponedPast = new Date(Date.now() - 3600_000).toISOString();
    await pglite.query(
      'UPDATE studio_settings SET mfa_required = true, mfa_postponed_until = $1, updated_at = $2',
      [postponedPast, now],
    );

    await pglite.query('DELETE FROM totp_credential');
    await pglite.query('DELETE FROM passkey_credential');
    await pglite.query('DELETE FROM recovery_code');
  } finally {
    await pglite.close();
  }
}
