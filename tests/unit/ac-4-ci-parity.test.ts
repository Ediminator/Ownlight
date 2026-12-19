import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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

  it('AC-4: quality-steps.json exists at repository root and is self-contained', () => {
    expect(fs.existsSync(qualityStepsPath)).toBe(true);
    const raw = fs.readFileSync(qualityStepsPath, 'utf8');

    // Must not reference files outside repository
    expect(raw).not.toMatch(/\.\.\//);
    expect(raw).not.toMatch(/control\//);

    const doc = JSON.parse(raw) as QualityStepsDoc;
    expect(doc.steps.length).toBeGreaterThanOrEqual(10);
  });

  it('AC-4: every step in quality-steps.json is invoked in ci.yml in matching order', () => {
    const doc = JSON.parse(fs.readFileSync(qualityStepsPath, 'utf8')) as QualityStepsDoc;
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');

    let lastIndex = -1;

    for (const step of doc.steps) {
      // Step cmd must be present as a run command in ci.yml
      const escapedCmd = step.cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const stepRegex = new RegExp(`run:\\s*${escapedCmd}\\b`);

      const match = stepRegex.exec(ciContent);
      expect(
        match,
        `Step "${step.id}" with command "${step.cmd}" must be invoked in ci.yml`,
      ).not.toBeNull();

      if (match) {
        expect(
          match.index,
          `Step "${step.id}" must appear after preceding steps in ci.yml`,
        ).toBeGreaterThan(lastIndex);
        lastIndex = match.index;
      }
    }
  });

  it('AC-4: ci.yml includes PostgreSQL service container with healthcheck', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    expect(ciContent).toContain('services:');
    expect(ciContent).toMatch(/image:\s*postgres:16/);
    expect(ciContent).not.toContain('public.ecr.aws');
    expect(ciContent).toContain('--health-cmd');
    expect(ciContent).toContain('pg_isready');
  });

  it('AC-4: ci.yml caches pnpm store and Playwright browsers', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    expect(ciContent).toContain('actions/cache');
    expect(ciContent).toMatch(/pnpm-store/);
    expect(ciContent).toMatch(/playwright/);
  });

  it('AC-4: ci.yml uploads Playwright report on failure and CycloneDX SBOM artifact', () => {
    const ciContent = fs.readFileSync(ciWorkflowPath, 'utf8');
    expect(ciContent).toContain('name: playwright-report');
    expect(ciContent).toContain('if: failure()');
    expect(ciContent).toMatch(/@cyclonedx\/cdxgen/);
    expect(ciContent).toContain('name: cyclonedx-sbom');
    expect(ciContent).toContain('retention-days: 14');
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
