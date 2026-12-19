import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeRemainingPowDwellMs,
  DEFAULT_POW_DWELL_MS,
  waitForRemainingPowDwell,
} from '../helpers/e2e-visibility';
import {
  E2E_BOOKING_TYPE_DISCOVERY_ID,
  E2E_BOOKING_TYPE_DISCOVERY_SLUG,
  seedAllE2eCalendar,
} from '../helpers/e2e-calendar-helper';
import { POW_MIN_DURATION_MS } from '@/server/inquiry-forms/pow';
import mfaPlaywrightConfig from '../../playwright.mfa.config';
import eslintConfig from '../../eslint.config.mjs';

vi.mock('server-only', () => ({}));

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('TASK-0090: E2E PGlite isolation, MFA split & public-booking seeding/PoW', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('AC-1: removes setE2eStudioMfaSettings, clearE2eUserMfaCredentials, and concurrent .pglite-e2e PGlite access', () => {
    const globalSetupSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/helpers/e2e-global-setup.ts'),
      'utf8',
    );
    const mfaSpecSrc = fs.readFileSync(path.join(REPO_ROOT, 'tests/e2e/mfa.spec.ts'), 'utf8');

    expect(globalSetupSrc).not.toContain('setE2eStudioMfaSettings');
    expect(globalSetupSrc).not.toContain('clearE2eUserMfaCredentials');
    expect(mfaSpecSrc).not.toContain('setE2eStudioMfaSettings');
    expect(mfaSpecSrc).not.toContain('clearE2eUserMfaCredentials');
    expect(mfaSpecSrc).not.toContain('about:blank');

    // Ensure zero concurrent PGlite constructors targeting .pglite-e2e or .pglite-e2e-mfa outside globalSetup files
    const dirs = ['tests/e2e', 'tests/e2e-mfa', 'tests/helpers'];
    for (const relDir of dirs) {
      const fullDir = path.join(REPO_ROOT, relDir);
      for (const entry of fs.readdirSync(fullDir)) {
        if (!entry.endsWith('.ts')) continue;
        const content = fs.readFileSync(path.join(fullDir, entry), 'utf8');
        if (entry === 'e2e-global-setup.ts' || entry === 'e2e-mfa-global-setup.ts') {
          const matches = content.match(/new PGlite\(/g) ?? [];
          expect(matches).toHaveLength(1);
        } else if (relDir === 'tests/helpers' && entry === 'db-test-helper.ts') {
          // Integration test helper only creates in-memory PGlite instances, never filesystem .pglite-e2e
          expect(content).not.toContain('.pglite-e2e');
        } else {
          expect(content).not.toContain('new PGlite(');
        }
      }
    }
  });

  it('AC-2: playwright.mfa.config.ts isolates AC-8 in .pglite-e2e-mfa with strict guardrails and report ignores', () => {
    expect(mfaPlaywrightConfig.testDir).toBe('./tests/e2e-mfa');
    expect(mfaPlaywrightConfig.globalSetup).toBe('./tests/helpers/e2e-mfa-global-setup.ts');
    expect(mfaPlaywrightConfig.forbidOnly).toBe(true);
    expect(mfaPlaywrightConfig.retries).toBe(0);
    expect(mfaPlaywrightConfig.workers).toBe(1);
    expect(mfaPlaywrightConfig.use?.reducedMotion).toBe('reduce');
    expect(mfaPlaywrightConfig.use?.trace).toBe('retain-on-failure');

    const reporters = mfaPlaywrightConfig.reporter as unknown[];
    expect(reporters).toContainEqual(['list']);
    expect(reporters).toContainEqual([
      'html',
      { open: 'never', outputFolder: 'playwright-report-mfa' },
    ]);

    const webServer = Array.isArray(mfaPlaywrightConfig.webServer)
      ? mfaPlaywrightConfig.webServer[0]
      : mfaPlaywrightConfig.webServer;
    expect(webServer?.env?.USE_PGLITE).toBe('true');
    expect(webServer?.env?.PGLITE_DATA_DIR).toBe('./.pglite-e2e-mfa');
    expect(webServer?.env?.PGLITE_SKIP_INIT_MIGRATIONS).toBe('true');

    const mfaEnforcementSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/e2e-mfa/mfa-enforcement.spec.ts'),
      'utf8',
    );
    expect(mfaEnforcementSrc).toContain('AC-8');
    expect(mfaEnforcementSrc).toContain('mfa_enforced=1');
    expect(mfaEnforcementSrc).toContain('role');
    expect(mfaEnforcementSrc).toContain('postpone-mfa-btn');
    expect(mfaEnforcementSrc).not.toContain('setE2eStudioMfaSettings');
    expect(mfaEnforcementSrc).not.toContain('clearE2eUserMfaCredentials');

    const mfaGlobalSetupSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/helpers/e2e-mfa-global-setup.ts'),
      'utf8',
    );
    expect(mfaGlobalSetupSrc).toContain('.pglite-e2e-mfa');
    expect(mfaGlobalSetupSrc).not.toContain('existsSync');

    // Ignore hygiene for playwright-report-mfa/ and .pglite-e2e-mfa
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
    const gitignoreLines = gitignore.split(/\r?\n/).map((l) => l.trim());
    expect(gitignoreLines).toContain('.pglite*/');
    expect(gitignoreLines).toContain('playwright-report-mfa/');

    const prettierignore = fs.readFileSync(path.join(REPO_ROOT, '.prettierignore'), 'utf8');
    const prettierLines = prettierignore.split(/\r?\n/).map((l) => l.trim());
    expect(prettierLines).toContain('playwright-report-mfa');

    const firstIgnoreBlock = eslintConfig[0] as { ignores?: string[] };
    expect(firstIgnoreBlock.ignores).toContain('playwright-report-mfa/**');
  });

  it('AC-3: mfa.spec.ts runs AC-1..AC-7 using authenticated state without ensureOwnerBootstrappedAndSignedIn or AC-8', () => {
    const mfaSpecSrc = fs.readFileSync(path.join(REPO_ROOT, 'tests/e2e/mfa.spec.ts'), 'utf8');
    expect(mfaSpecSrc).not.toContain('ensureOwnerBootstrappedAndSignedIn');
    expect(mfaSpecSrc).not.toContain('AC-8:');
    expect(mfaSpecSrc).toContain('storageState: { cookies: [], origins: [] }');
    expect(mfaSpecSrc).toContain('AC-1:');
    expect(mfaSpecSrc).toContain('AC-2:');
    expect(mfaSpecSrc).toContain('AC-5:');
    expect(mfaSpecSrc).toContain('AC-7:');
  });

  it('AC-4: computeRemainingPowDwellMs & waitForRemainingPowDwell wait >0ms when elapsed < 3100ms and 0ms when >= 3100ms', async () => {
    expect(POW_MIN_DURATION_MS).toBe(3000);
    expect(DEFAULT_POW_DWELL_MS).toBe(3100);

    // Elapsed < 3100ms -> remaining > 0
    expect(computeRemainingPowDwellMs(1000, 3100, 1500)).toBe(2600);
    expect(computeRemainingPowDwellMs(1000, 3100, 4099)).toBe(1);
    // Clock skew (loadedAt > now) -> clamped to minDwellMs
    expect(computeRemainingPowDwellMs(5000, 3100, 4000)).toBe(3100);
    // Elapsed >= 3100ms -> 0 wait
    expect(computeRemainingPowDwellMs(1000, 3100, 4100)).toBe(0);
    expect(computeRemainingPowDwellMs(1000, 3100, 8000)).toBe(0);

    // Async waitForRemainingPowDwell with fake timers
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const loadedAt = 8_500; // 1500ms elapsed -> 1600ms remaining
    let resolvedValue: number | undefined;
    const promise = waitForRemainingPowDwell(loadedAt, 3100).then((val) => {
      resolvedValue = val;
    });
    await vi.advanceTimersByTimeAsync(1599);
    expect(resolvedValue).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(resolvedValue).toBe(1600);

    // Zero wait path resolves immediately
    const zeroWait = await waitForRemainingPowDwell(1000, 3100);
    expect(zeroWait).toBe(0);
  });

  it('AC-4: seedAllE2eCalendar seeds discovery-call idempotently and public-booking.spec.ts uses empty storageState with zero waitForTimeout', async () => {
    const queries: { sql: string; params?: unknown[] }[] = [];
    const mockPglite = {
      query: vi.fn((sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return Promise.resolve({ rows: [] });
      }),
    };

    await seedAllE2eCalendar(mockPglite as unknown as Parameters<typeof seedAllE2eCalendar>[0]);

    const bookingTypeQuery = queries.find((q) => q.sql.includes('INSERT INTO booking_types'));
    expect(bookingTypeQuery).toBeDefined();
    expect(bookingTypeQuery?.sql).toContain('ON CONFLICT (id) DO UPDATE');
    expect(bookingTypeQuery?.params).toContain(E2E_BOOKING_TYPE_DISCOVERY_ID);
    expect(bookingTypeQuery?.params).toContain(E2E_BOOKING_TYPE_DISCOVERY_SLUG);

    const publicBookingSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/e2e/public-booking.spec.ts'),
      'utf8',
    );
    expect(publicBookingSrc).toContain('storageState: { cookies: [], origins: [] }');
    expect(publicBookingSrc).not.toContain('ensureOwnerBootstrappedAndSignedIn');
    expect(publicBookingSrc).not.toContain('beforeAll');
    expect(publicBookingSrc).not.toContain('afterAll');
    expect(publicBookingSrc).not.toContain('waitForTimeout(');
    expect(publicBookingSrc).toContain('waitForRemainingPowDwell(');
  });

  it('AC-5: package.json defines test:e2e:mfa and runs both suites sequentially in test:e2e', () => {
    const pkgRaw = fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { scripts: Record<string, string> };

    expect(pkg.scripts['test:e2e:mfa']).toBe('playwright test --config=playwright.mfa.config.ts');
    expect(pkg.scripts['test:e2e']).toBe('playwright test && pnpm run test:e2e:mfa');
  });
});
