import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createIsolatedTestDatabase } from '../helpers/db-test-helper';

const TESTS_ROOT = path.resolve(import.meta.dirname, '..');

function collectTestFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(fullPath));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      files.push(fullPath);
    }
  }
  return files;
}

function readTestFile(relativePathFromTests: string): string {
  return fs.readFileSync(path.resolve(TESTS_ROOT, relativePathFromTests), 'utf8');
}

describe('TASK-0088: Vitest warm per-file DB lifecycle, pure unit split, and cleanup audit', () => {
  it('AC-1: targeted non-DDL suites use warm per-file beforeAll/reset/destroy lifecycle without per-test PGlite boot', () => {
    const targetedSuites = [
      'unit/calendar-branches.test.ts',
      'unit/leads-branch-coverage.test.ts',
      'unit/google-outbox-and-client-branches.test.ts',
    ];

    for (const relPath of targetedSuites) {
      const source = readTestFile(relPath);
      expect(source, `${relPath} must call createIsolatedTestDatabase() in beforeAll`).toMatch(
        /beforeAll\s*\([\s\S]*?createIsolatedTestDatabase\s*\(/,
      );
      expect(source, `${relPath} must call testDb.reset() in afterEach`).toMatch(
        /afterEach\s*\([\s\S]*?testDb\.reset\s*\(/,
      );
      expect(source, `${relPath} must call testDb.destroy() in afterAll`).toMatch(
        /afterAll\s*\([\s\S]*?testDb\.destroy\s*\(/,
      );
      const createCalls = source.match(/createIsolatedTestDatabase\s*\(/g) ?? [];
      expect(createCalls, `${relPath} should boot isolated DB once in beforeAll`).toHaveLength(1);
    }

    const googleSource = readTestFile('unit/google-outbox-and-client-branches.test.ts');
    expect(googleSource).toMatch(/fakePeople\.close\s*\(/);
  });

  it('AC-2: lead-conversion-branches.test.ts explicitly boots with { fresh: true } and destroys in afterEach to isolate DDL mutations', async () => {
    const source = readTestFile('unit/lead-conversion-branches.test.ts');
    expect(source).toMatch(/createIsolatedTestDatabase\s*\(\s*\{\s*fresh:\s*true\s*\}\s*\)/);
    expect(source).toMatch(/afterEach\s*\([\s\S]*?testDb\.destroy\s*\(/);
    expect(source).not.toMatch(/testDb\.reset\s*\(/);

    // Behavioral negative/DDL-isolation check: dropping constraints on a { fresh: true } DB
    // and destroying it must never affect a subsequent warm instance.
    const ddlDb = await createIsolatedTestDatabase({ fresh: true });
    try {
      await ddlDb.client.exec(
        'ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_form_id_inquiry_forms_id_fk;',
      );
      await ddlDb.client.exec('ALTER TABLE leads ALTER COLUMN notice_version_id DROP NOT NULL;');
    } finally {
      await ddlDb.destroy();
    }

    const warmDb = await createIsolatedTestDatabase();
    try {
      const colCheck = await warmDb.client.query<{ is_nullable: string }>(
        `SELECT is_nullable
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'leads'
           AND column_name = 'notice_version_id'`,
      );
      expect(colCheck.rows[0]?.is_nullable).toBe('NO');
    } finally {
      await warmDb.destroy();
    }
  });

  it('AC-3: extracted pure unit suites calendar-pure-branches.test.ts and leads-pure-branches.test.ts have zero DB or PGlite imports', () => {
    const pureSuites: { relPath: string; expectedFragments: string[] }[] = [
      {
        relPath: 'unit/calendar-pure-branches.test.ts',
        expectedFragments: [
          'Calendar Policy authorization guards',
          'formatIsoWithTimezone',
          'Calendar Barrel',
        ],
      },
      {
        relPath: 'unit/leads-pure-branches.test.ts',
        expectedFragments: [
          'LEAD_RETENTION_MONTHS',
          'resolveActor',
          'isAllowedLeadStatusTransition',
          'insertLeadRecord',
        ],
      },
    ];

    for (const suite of pureSuites) {
      const source = readTestFile(suite.relPath);
      expect(source, `${suite.relPath} must not import db-test-helper`).not.toContain(
        'db-test-helper',
      );
      expect(source, `${suite.relPath} must not import @electric-sql/pglite`).not.toContain(
        '@electric-sql/pglite',
      );
      expect(source, `${suite.relPath} must not call createIsolatedTestDatabase`).not.toContain(
        'createIsolatedTestDatabase',
      );
      for (const fragment of suite.expectedFragments) {
        expect(source, `${suite.relPath} should include ${fragment}`).toContain(fragment);
      }
    }
  });

  it('AC-4: every test file under tests/ calling createIsolatedTestDatabase() calls .destroy() for cleanup', () => {
    const allFiles = collectTestFiles(TESTS_ROOT);
    const missingDestroy: string[] = [];

    for (const filePath of allFiles) {
      const relPath = path.relative(TESTS_ROOT, filePath).replaceAll('\\', '/');
      if (relPath.startsWith('helpers/')) {
        continue;
      }
      const source = fs.readFileSync(filePath, 'utf8');
      if (/createIsolatedTestDatabase\s*\(/.test(source) && !/\.destroy\s*\(/.test(source)) {
        missingDestroy.push(relPath);
      }
    }

    expect(missingDestroy).toEqual([]);
  });
});
