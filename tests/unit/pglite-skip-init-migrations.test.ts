import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { mockExec, mockPgliteConstructor, mockDrizzlePglite } = vi.hoisted(() => ({
  mockExec: vi.fn().mockResolvedValue(undefined),
  mockPgliteConstructor: vi.fn(),
  mockDrizzlePglite: vi.fn(() => ({ __mockPgliteDb: true })),
}));

vi.mock('@electric-sql/pglite', () => {
  return {
    PGlite: class MockPGlite {
      exec = mockExec;
      constructor(dataDir?: string) {
        mockPgliteConstructor(dataDir);
      }
    },
  };
});

vi.mock('drizzle-orm/pglite', () => ({
  drizzle: mockDrizzlePglite,
}));

import { getDb } from '@/server/db/client';
import playwrightConfig from '../../playwright.config';

const globalForDb = globalThis as unknown as {
  rawSql: unknown;
  db: unknown;
  pglite: unknown;
};

describe('TASK-0089: Playwright 4-project DAG, auth state & PGLITE_SKIP_INIT_MIGRATIONS', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    globalForDb.rawSql = undefined;
    globalForDb.db = undefined;
    globalForDb.pglite = undefined;
    mockExec.mockClear();
    mockPgliteConstructor.mockClear();
    mockDrizzlePglite.mockClear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalForDb.rawSql = undefined;
    globalForDb.db = undefined;
    globalForDb.pglite = undefined;
    vi.restoreAllMocks();
  });

  it('AC-1: playwright.config.ts defines the transitional 5-project DAG without weakening guardrails', () => {
    expect(playwrightConfig.fullyParallel).toBe(false);
    expect(playwrightConfig.forbidOnly).toBe(true);
    expect(playwrightConfig.retries).toBe(0);
    expect(playwrightConfig.workers).toBe(1);
    expect(playwrightConfig.timeout).toBe(30 * 1000);
    expect(playwrightConfig.expect?.timeout).toBe(5000);
    expect(playwrightConfig.use?.reducedMotion).toBe('reduce');
    expect(playwrightConfig.use?.trace).toBe('retain-on-failure');

    expect(Array.isArray(playwrightConfig.reporter)).toBe(true);
    const reporters = playwrightConfig.reporter as unknown[];
    expect(reporters).toContainEqual(['list']);
    expect(reporters).toContainEqual(['html', { open: 'never' }]);

    const webServer = Array.isArray(playwrightConfig.webServer)
      ? playwrightConfig.webServer[0]
      : playwrightConfig.webServer;
    expect(webServer?.env?.PGLITE_SKIP_INIT_MIGRATIONS).toBe('true');

    const projects = playwrightConfig.projects ?? [];
    expect(projects.map((p) => p.name)).toEqual([
      'first-run',
      'setup',
      'authenticated-legacy',
      'authenticated',
      'public',
    ]);

    const byName = new Map(projects.map((p) => [p.name, p]));
    const firstRun = byName.get('first-run');
    const setup = byName.get('setup');
    const authenticated = byName.get('authenticated');
    const publicProject = byName.get('public');
    const authenticatedLegacy = byName.get('authenticated-legacy');

    expect(firstRun?.dependencies).toBeUndefined();
    expect(firstRun?.testMatch).toEqual(/auth\.spec\.ts/);
    expect(firstRun?.use?.storageState).toEqual({ cookies: [], origins: [] });

    expect(setup?.dependencies).toEqual(['first-run']);
    expect(setup?.testMatch).toEqual(/auth\.setup\.ts/);

    expect(authenticated?.dependencies).toEqual(['setup']);
    expect(authenticated?.testMatch).toEqual([
      /clients\.upsert\.spec\.ts/,
      /mfa\.spec\.ts/,
      /clients\.spec\.ts/,
      /consent\.spec\.ts/,
      /dsar-export\.spec\.ts/,
      /erasure\.spec\.ts/,
      /legal-hold\.spec\.ts/,
      /timeline\.spec\.ts/,
      /google-calendar-settings\.spec\.ts/,
      /google-contacts-sync-toggle\.spec\.ts/,
      /google-integration\.spec\.ts/,
      /inquiry-forms\.spec\.ts/,
      /inquiry-embed-and-share\.spec\.ts/,
      /leads\.spec\.ts/,
      /lead-conversion\.spec\.ts/,
      /epic-e2-smoke\.spec\.ts/,
      /projects-directory\.spec\.ts/,
      /projects-kanban\.spec\.ts/,
      /epic-e3-journey\.spec\.ts/,
      /availability-settings\.spec\.ts/,
      /calendar\.spec\.ts/,
      /calendar-feed-settings\.spec\.ts/,
      /caldav-settings\.spec\.ts/,
      /epic-e4-journey\.spec\.ts/,
    ]);
    expect(authenticated?.use?.storageState).toBe('.auth/owner.json');

    expect(publicProject?.dependencies).toEqual(['setup']);
    expect(publicProject?.testMatch).toEqual([
      /app-shell\.spec\.ts/,
      /health-and-home\.spec\.ts/,
      /hosted-inquiry-form\.spec\.ts/,
      /public-booking\.spec\.ts/,
    ]);
    expect(publicProject?.use?.storageState).toEqual({ cookies: [], origins: [] });

    expect(authenticatedLegacy?.dependencies).toEqual(['setup']);
    expect(authenticatedLegacy?.use?.storageState).toEqual({ cookies: [], origins: [] });
    expect(authenticatedLegacy?.testIgnore).toEqual([
      /auth\.spec\.ts/,
      /auth\.setup\.ts/,
      /clients\.upsert\.spec\.ts/,
      /mfa\.spec\.ts/,
      /clients\.spec\.ts/,
      /consent\.spec\.ts/,
      /dsar-export\.spec\.ts/,
      /erasure\.spec\.ts/,
      /legal-hold\.spec\.ts/,
      /timeline\.spec\.ts/,
      /google-calendar-settings\.spec\.ts/,
      /google-contacts-sync-toggle\.spec\.ts/,
      /google-integration\.spec\.ts/,
      /inquiry-forms\.spec\.ts/,
      /inquiry-embed-and-share\.spec\.ts/,
      /leads\.spec\.ts/,
      /lead-conversion\.spec\.ts/,
      /epic-e2-smoke\.spec\.ts/,
      /projects-directory\.spec\.ts/,
      /projects-kanban\.spec\.ts/,
      /epic-e3-journey\.spec\.ts/,
      /availability-settings\.spec\.ts/,
      /calendar\.spec\.ts/,
      /calendar-feed-settings\.spec\.ts/,
      /caldav-settings\.spec\.ts/,
      /epic-e4-journey\.spec\.ts/,
      /app-shell\.spec\.ts/,
      /health-and-home\.spec\.ts/,
      /hosted-inquiry-form\.spec\.ts/,
      /public-booking\.spec\.ts/,
    ]);
  });

  it('AC-2: getDb() skips drizzle/*.sql replay when PGLITE_SKIP_INIT_MIGRATIONS=true', () => {
    process.env.USE_PGLITE = 'true';
    process.env.PGLITE_DATA_DIR = './.pglite-e2e';
    process.env.PGLITE_SKIP_INIT_MIGRATIONS = 'true';

    const db = getDb();

    expect(db).toBeDefined();
    expect(mockPgliteConstructor).toHaveBeenCalledWith(path.resolve('./.pglite-e2e'));
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockDrizzlePglite).toHaveBeenCalledTimes(1);
  });

  it('AC-2: getDb() replays drizzle/*.sql migrations when PGLITE_SKIP_INIT_MIGRATIONS is unset', async () => {
    process.env.USE_PGLITE = 'true';
    delete process.env.PGLITE_DATA_DIR;
    delete process.env.PGLITE_SKIP_INIT_MIGRATIONS;
    mockExec.mockRejectedValueOnce(new Error('already exists'));

    const db = getDb();
    await Promise.resolve();

    expect(db).toBeDefined();
    expect(mockPgliteConstructor).toHaveBeenCalledWith(undefined);
    expect(mockExec.mock.calls.length).toBeGreaterThan(0);
    expect(mockDrizzlePglite).toHaveBeenCalledTimes(1);
  });

  it('AC-2: getDb() handles missing migration journal gracefully when PGLITE_SKIP_INIT_MIGRATIONS is unset', () => {
    process.env.USE_PGLITE = 'true';
    delete process.env.PGLITE_SKIP_INIT_MIGRATIONS;
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);

    const db = getDb();

    expect(db).toBeDefined();
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('AC-3: .gitignore ignores .auth/ so owner storageState is never tracked in git', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
    const lines = gitignore.split(/\r?\n/).map((line) => line.trim());
    expect(lines).toContain('.auth/');
  });

  it('AC-4: clients.upsert.spec.ts and hosted-inquiry-form.spec.ts are migrated without setup loops, waitForTimeout, or control/ runs paths', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const clientsUpsert = fs.readFileSync(
      path.join(repoRoot, 'tests/e2e/clients.upsert.spec.ts'),
      'utf8',
    );
    const hostedInquiry = fs.readFileSync(
      path.join(repoRoot, 'tests/e2e/hosted-inquiry-form.spec.ts'),
      'utf8',
    );

    expect(clientsUpsert).not.toContain('/en/setup');
    expect(clientsUpsert).not.toContain("goto('/en/sign-in')");
    expect(clientsUpsert).not.toContain('ensureOwnerBootstrappedAndSignedIn');
    expect(clientsUpsert).not.toContain('waitForTimeout(');
    expect(clientsUpsert).not.toContain('control/ownlight/runs/');
    expect(clientsUpsert).toContain('waitForDialogReady(');

    expect(hostedInquiry).not.toContain('control/ownlight/runs/');
  });
});
