import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isNetworkUnreachableError, probeLivePostgres } from '../helpers/live-role-privilege-probe';
import {
  assertValidIdentifier,
  buildCiRoleStatements,
  quoteLiteral,
} from '../../scripts/init-ci-roles.mjs';

interface QualityStep {
  id: string;
  name: string;
  cmd: string;
}

interface QualityStepsDoc {
  name: string;
  steps: QualityStep[];
}

const UNIFIED_LINT_STEP_NAME =
  'Lint & SAST (ESLint incl. security, no-unsanitized, a11y + actions)';

const UPSTREAM_JOBS = ['static-checks', 'unit-integration', 'build', 'e2e', 'sbom'] as const;

function splitCiJobs(ciContent: string): Map<string, string> {
  const lines = ciContent.split(/\r?\n/);
  const jobs = new Map<string, string[]>();
  let inJobs = false;
  let currentJob: string | null = null;

  for (const line of lines) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (inJobs && /^\S/.test(line) && line.trim().length > 0) {
      inJobs = false;
      currentJob = null;
    }
    if (!inJobs) {
      continue;
    }

    const jobMatch = /^ {2}([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (jobMatch?.[1]) {
      currentJob = jobMatch[1];
      jobs.set(currentJob, []);
      continue;
    }

    if (currentJob) {
      jobs.get(currentJob)?.push(line);
    }
  }

  return new Map(Array.from(jobs.entries(), ([jobId, jobLines]) => [jobId, jobLines.join('\n')]));
}

function evaluateQualityGateResults(results: Map<(typeof UPSTREAM_JOBS)[number], string>): boolean {
  return UPSTREAM_JOBS.every((jobId) => results.get(jobId) === 'success');
}

function validateCiLintDeduplication(ciContent: string, doc: QualityStepsDoc): string[] {
  const errors: string[] = [];

  const lintSteps = doc.steps.filter((s) => s.cmd === 'pnpm run lint');
  if (lintSteps.length !== 1) {
    errors.push(
      `quality-steps.json must define "pnpm run lint" once (found ${String(lintSteps.length)})`,
    );
  } else if (lintSteps[0]?.name !== UNIFIED_LINT_STEP_NAME) {
    errors.push(`quality-steps.json lint step must be named "${UNIFIED_LINT_STEP_NAME}"`);
  }

  if (doc.steps.some((s) => s.id === 'sast' || s.cmd === 'pnpm run scan:sast')) {
    errors.push('quality-steps.json must not duplicate "pnpm run scan:sast"');
  }

  const ciLintMatches = ciContent.match(/run:\s*pnpm run lint\b/g) ?? [];
  if (ciLintMatches.length !== 1) {
    errors.push(`ci.yml must run "pnpm run lint" once (found ${String(ciLintMatches.length)})`);
  }

  const ciSastMatches = ciContent.match(/run:\s*pnpm run scan:sast\b/g) ?? [];
  if (ciSastMatches.length !== 0) {
    errors.push(
      `ci.yml must not run duplicate "pnpm run scan:sast" (found ${String(ciSastMatches.length)})`,
    );
  }

  if (!ciContent.includes(`name: ${UNIFIED_LINT_STEP_NAME}`)) {
    errors.push(`ci.yml must name the lint step "${UNIFIED_LINT_STEP_NAME}"`);
  }

  return errors;
}

function validateEslintSastPlugins(eslintConfig: string): string[] {
  const errors: string[] = [];

  if (
    !eslintConfig.includes('eslint-plugin-security') ||
    !eslintConfig.includes('securityPlugin.configs.recommended.rules')
  ) {
    errors.push('eslint.config.mjs must enable eslint-plugin-security recommended rules');
  }

  if (
    !eslintConfig.includes('eslint-plugin-no-unsanitized') ||
    !eslintConfig.includes('noUnsanitizedPlugin.configs.recommended.rules')
  ) {
    errors.push('eslint.config.mjs must enable eslint-plugin-no-unsanitized recommended rules');
  }

  return errors;
}

describe('AC-4: Gate parity between quality-steps.json and ci.yml', () => {
  const rootDir = path.resolve(import.meta.dirname, '../..');
  const qualityStepsPath = path.resolve(rootDir, 'quality-steps.json');
  const ciWorkflowPath = path.resolve(rootDir, '.github/workflows/ci.yml');
  const packageJsonPath = path.resolve(rootDir, 'package.json');
  const eslintConfigPath = path.resolve(rootDir, 'eslint.config.mjs');
  const readmePath = path.resolve(rootDir, 'README.md');
  const rolePrivTestPath = path.resolve(rootDir, 'tests/integration/ac-2-role-privileges.test.ts');

  it('AC-4: quality-steps.json exists at repository root and is self-contained', () => {
    expect(fs.existsSync(qualityStepsPath)).toBe(true);
    const raw = fs.readFileSync(qualityStepsPath, 'utf8');

    // Must not reference files outside repository
    expect(raw).not.toMatch(/\.\.\//);
    expect(raw).not.toMatch(/control\//);

    const doc = JSON.parse(raw) as QualityStepsDoc;
    expect(doc.steps.length).toBeGreaterThanOrEqual(10);
  });

  it('AC-5: every step in quality-steps.json is executed in parallelized ci.yml jobs in valid order', () => {
    const doc = JSON.parse(fs.readFileSync(qualityStepsPath, 'utf8')) as QualityStepsDoc;
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const jobs = splitCiJobs(ciContent);

    const staticChecksBody = jobs.get('static-checks') ?? '';
    const unitIntegrationBody = jobs.get('unit-integration') ?? '';
    const buildBody = jobs.get('build') ?? '';
    const e2eBody = jobs.get('e2e') ?? '';
    const sbomBody = jobs.get('sbom') ?? '';

    const staticSteps = [
      'install',
      'format',
      'lint',
      'typecheck',
      'i18n',
      'secrets',
      'deps',
      'licenses',
    ];
    let lastStaticIdx = -1;

    for (const step of doc.steps) {
      if (staticSteps.includes(step.id)) {
        const escapedCmd = step.cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = new RegExp(`run:\\s*${escapedCmd}\\b`).exec(staticChecksBody);
        expect(match, `static-checks must invoke "${step.cmd}"`).not.toBeNull();
        if (match) {
          expect(match.index).toBeGreaterThan(lastStaticIdx);
          lastStaticIdx = match.index;
        }
      } else if (step.id === 'test') {
        expect(unitIntegrationBody).toContain('run: pnpm install --frozen-lockfile');
        expect(unitIntegrationBody).toMatch(/^\s+pnpm run test:coverage$/m);
      } else if (step.id === 'build') {
        expect(buildBody).toContain('run: pnpm install --frozen-lockfile');
        expect(buildBody).toContain('run: pnpm run build');
      } else if (step.id === 'e2e') {
        expect(e2eBody).toContain('needs: [build]');
        expect(e2eBody).toContain('run: pnpm install --frozen-lockfile');
        expect(e2eBody).toMatch(/playwright test --shard=/);
        expect(e2eBody).toContain('pnpm run test:e2e:mfa');
      } else {
        throw new Error(`Unhandled quality step in parity test: ${step.id}`);
      }
    }

    expect(sbomBody).toContain('run: pnpm install --frozen-lockfile');
  });

  it('AC-1: ci.yml defines parallelized jobs and Quality Gate (full profile) aggregator requiring all 5 upstream jobs', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const jobs = splitCiJobs(ciContent);

    expect(ciContent).not.toContain('paths-ignore');
    expect(ciContent).not.toContain('continue-on-error');
    expect(ciContent).toMatch(/^permissions:\s*\{\s*\}\s*$/m);

    for (const jobId of [...UPSTREAM_JOBS, 'quality-gate']) {
      expect(jobs.get(jobId), `Missing job "${jobId}" in ci.yml`).toBeDefined();
    }

    const aggregator = jobs.get('quality-gate') ?? '';
    expect(aggregator).toContain('name: Quality Gate (full profile)');
    expect(aggregator).toContain('if: always()');
    expect(aggregator).toContain('permissions: {}');
    expect(aggregator).toContain('needs: [static-checks, unit-integration, build, e2e, sbom]');
    expect(aggregator).toContain('timeout-minutes: 5');

    for (const upstream of UPSTREAM_JOBS) {
      expect(aggregator).toContain(`needs.${upstream}.result`);
    }

    expect(aggregator).toContain('!= "success"');
    expect(aggregator).toContain('exit 1');

    // Negative & positive evaluation checks for the aggregator condition
    expect(
      evaluateQualityGateResults(
        new Map([
          ['static-checks', 'success'],
          ['unit-integration', 'success'],
          ['build', 'success'],
          ['e2e', 'success'],
          ['sbom', 'success'],
        ]),
      ),
    ).toBe(true);

    for (const badStatus of ['failure', 'cancelled', 'skipped']) {
      for (const failingJob of UPSTREAM_JOBS) {
        const scenario = new Map<(typeof UPSTREAM_JOBS)[number], string>([
          ['static-checks', 'success'],
          ['unit-integration', 'success'],
          ['build', 'success'],
          ['e2e', 'success'],
          ['sbom', 'success'],
        ]);
        scenario.set(failingJob, badStatus);
        expect(
          evaluateQualityGateResults(scenario),
          `Aggregator must fail when ${failingJob} is ${badStatus}`,
        ).toBe(false);
      }
    }
  });

  it('AC-2: build uploads .next cleanly and e2e runs 4 shards with @playwright/test version cache and failure artifacts', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const jobs = splitCiJobs(ciContent);
    const buildJob = jobs.get('build') ?? '';
    const e2eJob = jobs.get('e2e') ?? '';

    expect(buildJob).toContain('actions/upload-artifact@');
    expect(buildJob).toContain('name: next-build');
    expect(buildJob).toContain('.next/');
    expect(buildJob).toContain('!.next/cache/');
    expect(buildJob).toContain('include-hidden-files: true');
    expect(buildJob).toContain('if-no-files-found: error');
    expect(buildJob).toContain('retention-days: 1');

    expect(e2eJob).toContain('needs: [build]');
    expect(e2eJob).toContain('fail-fast: false');
    expect(e2eJob).toContain('shard: [1, 2, 3, 4]');
    expect(e2eJob).toContain('actions/download-artifact@');
    expect(e2eJob).toContain('test -f .next/BUILD_ID');

    expect(e2eJob).toContain('@playwright/test');
    expect(e2eJob).toContain('steps.pw-version.outputs.version');
    expect(e2eJob).toContain(
      'key: ${{ runner.os }}-playwright-${{ steps.pw-version.outputs.version }}',
    );
    expect(e2eJob).not.toMatch(/playwright-\$\{\{\s*hashFiles\(['"]\*\*\/pnpm-lock\.yaml['"]\)/);

    expect(e2eJob).toContain('SHARD: ${{ matrix.shard }}');
    expect(e2eJob).toContain('playwright test --shard="${SHARD}/4"');
    expect(e2eJob).toContain('pnpm run test:e2e:mfa');

    expect(e2eJob).toContain('if: failure()');
    expect(e2eJob).toContain('name: playwright-report-shard-${{ matrix.shard }}');
    expect(e2eJob).toContain('name: test-results-shard-${{ matrix.shard }}');
    expect(e2eJob).toContain('retention-days: 14');
  });

  it('AC-3: unit-integration scopes Postgres 16.8, initializes least-privilege roles, migrates as migrator, and tests as ownlight_app', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const jobs = splitCiJobs(ciContent);
    const unitJob = jobs.get('unit-integration') ?? '';

    // Postgres service container must be scoped only to unit-integration
    for (const otherJob of ['static-checks', 'build', 'e2e', 'sbom', 'quality-gate'] as const) {
      expect(jobs.get(otherJob) ?? '').not.toContain('services:');
    }

    expect(unitJob).toContain('services:');
    expect(unitJob).toMatch(/image:\s*postgres:16\.8-alpine3\.21/);
    expect(unitJob).not.toContain('public.ecr.aws');
    expect(unitJob).toContain('POSTGRES_DB: ownlight_test');
    expect(unitJob).toContain('POSTGRES_USER: postgres');
    expect(unitJob).toContain('--health-cmd "pg_isready -U postgres -d ownlight_test"');

    expect(unitJob).toContain('node scripts/init-ci-roles.mjs');
    expect(unitJob).toContain('ownlight_migrator');
    expect(unitJob).toContain('pnpm run db:migrate');
    expect(unitJob).toContain('ownlight_app');
    expect(unitJob).toMatch(/^\s+pnpm run test:coverage$/m);

    const statements = buildCiRoleStatements({
      dbName: 'ownlight_test',
      adminUser: 'postgres',
      migratorUser: 'ownlight_migrator',
      migratorPassword: 'pw1',
      appUser: 'ownlight_app',
      appPassword: "pw'2",
      retentionUser: 'ownlight_retention',
    });
    const joinedSql = statements.join('\n');
    expect(joinedSql).toContain('ownlight_migrator');
    expect(joinedSql).toContain('ownlight_app');
    expect(joinedSql).toContain('ownlight_retention');
    expect(joinedSql).toContain('NOSUPERUSER NOCREATEDB NOCREATEROLE');
    expect(joinedSql).toContain('REVOKE CREATE ON SCHEMA public FROM "ownlight_app"');
    expect(joinedSql).toContain('ALTER SCHEMA public OWNER TO "ownlight_migrator"');
    expect(joinedSql).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE "ownlight_migrator"');
    expect(quoteLiteral("a'b")).toBe("'a''b'");
    expect(() => assertValidIdentifier('bad; DROP TABLE users;--', 'POSTGRES_DB')).toThrow(
      /Invalid PostgreSQL identifier/,
    );
  });

  it('AC-4: ac-2-role-privileges live probe never swallows assertion errors and only skips offline network errors outside CI', async () => {
    const testSource = fs.readFileSync(rolePrivTestPath, 'utf8');
    expect(testSource).toContain('probeLivePostgres');
    expect(testSource).toMatch(/finally\s*\{\s*await sql\.end\(\)/);
    expect(testSource).not.toMatch(/catch\s*\{\s*\/\/\s*live db connection/i);

    // Offline outside CI: network unreachable errors skip cleanly
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'EAI_AGAIN']) {
      const err = Object.assign(new Error(`connect ${code}`), { code });
      expect(isNetworkUnreachableError(err)).toBe(true);
      await expect(probeLivePostgres(() => Promise.reject(err), { ci: undefined })).resolves.toBe(
        false,
      );
    }

    // AggregateError wrapping ECONNREFUSED also skips cleanly outside CI
    const aggErr = new AggregateError(
      [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
      'Aggregate connection error',
    );
    await expect(probeLivePostgres(() => Promise.reject(aggErr), { ci: undefined })).resolves.toBe(
      false,
    );

    // Negative guard: in CI, ECONNREFUSED must NEVER be skipped
    const ciOfflineErr = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    await expect(
      probeLivePostgres(() => Promise.reject(ciOfflineErr), { ci: 'true' }),
    ).rejects.toThrow('connect ECONNREFUSED');

    // Negative guard: non-network error (e.g., assertion failure or auth error) is NEVER swallowed
    const authErr = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    await expect(
      probeLivePostgres(() => Promise.reject(authErr), { ci: undefined }),
    ).rejects.toThrow('password authentication failed');
  });

  it('AC-5: ci.yml pins all actions with 40-char SHAs, passes expressions via env:, and uploads CycloneDX SBOM', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const lines = ciContent.split(/\r?\n/);

    const usesLines = lines
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- uses:') || line.startsWith('uses:'));

    expect(usesLines.length).toBeGreaterThanOrEqual(6);
    const seenRepos = new Set<string>();

    for (const line of usesLines) {
      const normalized = line.startsWith('- ') ? line.slice(2).trim() : line;
      const usesMatch = /^uses:\s*(\S+)@([0-9a-f]{40})\s+#\s+v\d+\.\d+\.\d+$/.exec(normalized);
      expect(usesMatch, `Action ref must be 40-char SHA + semver comment: ${line}`).not.toBeNull();
      const repo = usesMatch?.[1] ?? '';
      expect(repo).toMatch(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/);
      seenRepos.add(repo);
    }

    expect(seenRepos.has('actions/checkout')).toBe(true);
    expect(seenRepos.has('actions/cache')).toBe(true);
    expect(seenRepos.has('actions/upload-artifact')).toBe(true);
    expect(seenRepos.has('actions/download-artifact')).toBe(true);

    // Verify no ${{ ... }} template expressions appear inside any run: script block
    let inRunBlock = false;
    let runIndent = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      const indent = line.search(/\S/);
      if (trimmed.startsWith('run: |') || trimmed.startsWith('- run: |')) {
        inRunBlock = true;
        runIndent = indent;
        expect(line).not.toContain('${{');
        continue;
      }
      if (trimmed.startsWith('run: ') || trimmed.startsWith('- run: ')) {
        expect(line).not.toContain('${{');
        inRunBlock = false;
        continue;
      }
      if (inRunBlock) {
        if (trimmed.length > 0 && indent <= runIndent) {
          inRunBlock = false;
        } else {
          expect(line, `Direct template interpolation forbidden inside run: ${line}`).not.toContain(
            '${{',
          );
        }
      }
    }

    const jobs = splitCiJobs(ciContent);
    const sbomJob = jobs.get('sbom') ?? '';
    expect(sbomJob).toContain('@cyclonedx/cdxgen@12.8.5');
    expect(sbomJob).toContain('name: cyclonedx-sbom');
    expect(sbomJob).toContain('retention-days: 14');
  });

  it('AC-1: quality-steps.json and ci.yml deduplicate scan:sast and use unified Lint & SAST step', () => {
    const doc = JSON.parse(fs.readFileSync(qualityStepsPath, 'utf8')) as QualityStepsDoc;
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');

    expect(doc.steps).toHaveLength(11);
    expect(validateCiLintDeduplication(ciContent, doc)).toEqual([]);
    expect(ciContent).toContain('name: Quality Gate (full profile)');
  });

  it('AC-2: package.json retains standalone scan:sast and eslint.config.mjs enforces SAST plugins', () => {
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
      scripts: Record<string, string>;
    };
    const eslintConfig = fs.readFileSync(eslintConfigPath, 'utf8');

    expect(pkg.scripts['scan:sast']).toBe('eslint .');
    expect(pkg.scripts.lint).toBe('eslint . && node scripts/lint-actions.mjs');
    expect(validateEslintSastPlugins(eslintConfig)).toEqual([]);
    expect(eslintConfig).toContain('strictTypeChecked');
    expect(eslintConfig).toContain('stylisticTypeChecked');
    expect(eslintConfig).toContain('jsx-a11y');
    expect(eslintConfig).toContain('react-hooks');
  });

  it('AC-3: negative guard fails if SAST plugins are removed or ci.yml drops lint or duplicates scan:sast', () => {
    const doc = JSON.parse(fs.readFileSync(qualityStepsPath, 'utf8')) as QualityStepsDoc;
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    const eslintConfig = fs.readFileSync(eslintConfigPath, 'utf8');

    const withoutSecurity = eslintConfig.replaceAll('eslint-plugin-security', 'removed-plugin');
    expect(validateEslintSastPlugins(withoutSecurity)).toContainEqual(
      expect.stringContaining('eslint-plugin-security'),
    );

    const withoutNoUnsanitized = eslintConfig.replaceAll(
      'eslint-plugin-no-unsanitized',
      'removed-plugin',
    );
    expect(validateEslintSastPlugins(withoutNoUnsanitized)).toContainEqual(
      expect.stringContaining('eslint-plugin-no-unsanitized'),
    );

    const withoutLint = ciContent.replace('run: pnpm run lint', 'run: echo skipped');
    expect(validateCiLintDeduplication(withoutLint, doc)).toContainEqual(
      expect.stringContaining('pnpm run lint'),
    );

    const withDuplicateSast = `${ciContent}\n      - run: pnpm run scan:sast\n`;
    expect(validateCiLintDeduplication(withDuplicateSast, doc)).toContainEqual(
      expect.stringContaining('scan:sast'),
    );
  });

  it('AC-5: README.md documents unified Lint & SAST on pnpm run lint and standalone pnpm run scan:sast', () => {
    const readme = fs.readFileSync(readmePath, 'utf8');

    expect(readme).toMatch(
      /`pnpm run lint`.*eslint-plugin-security.*eslint-plugin-no-unsanitized.*lint:actions/i,
    );
    expect(readme).toMatch(/`pnpm run scan:sast`.*standalone/i);
  });
});
