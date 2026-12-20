import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import playwrightConfig from '../../playwright.config';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

const WAVE_3_SPECS = [
  'packages-settings.spec.ts',
  'proposal-builder.spec.ts',
  'public-proposal-acceptance.spec.ts',
  'epic-e5-journey.spec.ts',
  'contract-composer.spec.ts',
  'contracts-settings.spec.ts',
  'public-client-signing.spec.ts',
  'epic-e6-journey.spec.ts',
  'settings-questionnaires.spec.ts',
  'questionnaire-composer-viewer.spec.ts',
] as const;

const WAVE_3_UNAUTH_CONTEXT_SPECS = [
  'packages-settings.spec.ts',
  'proposal-builder.spec.ts',
  'public-proposal-acceptance.spec.ts',
  'epic-e5-journey.spec.ts',
  'contract-composer.spec.ts',
  'contracts-settings.spec.ts',
  'public-client-signing.spec.ts',
  'epic-e6-journey.spec.ts',
  'settings-questionnaires.spec.ts',
  'questionnaire-composer-viewer.spec.ts',
] as const;

const WAVE_3_DIALOG_SPECS = [
  'packages-settings.spec.ts',
  'proposal-builder.spec.ts',
  'public-proposal-acceptance.spec.ts',
  'epic-e5-journey.spec.ts',
  'contract-composer.spec.ts',
  'contracts-settings.spec.ts',
  'public-client-signing.spec.ts',
  'epic-e6-journey.spec.ts',
  'settings-questionnaires.spec.ts',
  'questionnaire-composer-viewer.spec.ts',
] as const;

function readSpec(fileName: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, 'tests/e2e', fileName), 'utf8');
}

function asPatternList(value: unknown): RegExp[] {
  if (!value) return [];
  return Array.isArray(value) ? (value as RegExp[]) : [value as RegExp];
}

describe('TASK-0093: Wave 3 E5-E7 E2E spec migration & 4-project Playwright DAG restoration', () => {
  it('AC-1: restores clean 4-project Playwright DAG without authenticated-legacy and routes all Wave 3 specs through authenticated storageState', () => {
    expect(playwrightConfig.fullyParallel).toBe(false);
    expect(playwrightConfig.forbidOnly).toBe(true);
    expect(playwrightConfig.retries).toBe(0);
    expect(playwrightConfig.workers).toBe(1);
    expect(playwrightConfig.use?.reducedMotion).toBe('reduce');
    expect(playwrightConfig.use?.trace).toBe('retain-on-failure');

    const projects = playwrightConfig.projects ?? [];
    expect(projects.map((project) => project.name)).toEqual([
      'first-run',
      'setup',
      'authenticated',
      'public',
    ]);

    const byName = new Map(projects.map((project) => [project.name, project]));
    expect(byName.get('authenticated-legacy')).toBeUndefined();

    const firstRun = byName.get('first-run');
    const setup = byName.get('setup');
    const authenticated = byName.get('authenticated');
    const publicProject = byName.get('public');

    expect(firstRun?.testMatch).toEqual(/auth\.spec\.ts/);
    expect(firstRun?.use?.storageState).toEqual({ cookies: [], origins: [] });

    expect(setup?.testMatch).toEqual(/auth\.setup\.ts/);
    expect(setup?.dependencies).toEqual(['first-run']);

    expect(authenticated?.dependencies).toEqual(['setup']);
    expect(authenticated?.use?.storageState).toBe('.auth/owner.json');
    expect(authenticated?.testMatch).toBeUndefined();

    const authIgnore = asPatternList(authenticated?.testIgnore);
    const publicMatch = asPatternList(publicProject?.testMatch);

    for (const spec of WAVE_3_SPECS) {
      expect(
        authIgnore.some((pattern) => pattern.test(spec)),
        `Expected authenticated.testIgnore not to exclude ${spec}`,
      ).toBe(false);
      expect(
        publicMatch.some((pattern) => pattern.test(spec)),
        `Expected public.testMatch not to match ${spec}`,
      ).toBe(false);
    }

    expect(publicProject?.dependencies).toEqual(['setup']);
    expect(publicProject?.use?.storageState).toEqual({ cookies: [], origins: [] });
  });

  it('AC-1: removes redundant /en/setup, /en/sign-in, and owner bootstrap helpers across all 10 Wave 3 specs and isolates unauthenticated/cookieless contexts', () => {
    for (const spec of WAVE_3_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not contain /en/setup`).not.toContain('/en/setup');
      expect(content, `${spec} must not navigate to /en/sign-in`).not.toMatch(
        /goto\(['"]\/en\/sign-in['"]\)/,
      );
      expect(content, `${spec} must not contain ensureOwnerBootstrappedAndSignedIn`).not.toContain(
        'ensureOwnerBootstrappedAndSignedIn',
      );
      expect(content, `${spec} must not contain ensureOwnerSignedIn`).not.toContain(
        'ensureOwnerSignedIn',
      );
    }

    for (const spec of WAVE_3_UNAUTH_CONTEXT_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must isolate unauthenticated/cookieless contexts`).toContain(
        'storageState: { cookies: [], origins: [] }',
      );
      expect(content, `${spec} must not call bare browser.newContext()`).not.toMatch(
        /browser\.newContext\(\s*\)/,
      );
      expect(content, `${spec} must not call bare browser.newPage()`).not.toMatch(
        /browser\.newPage\(\s*\)/,
      );
    }
  });

  it('AC-2: removes all 33 waitForTimeout calls across all 10 Wave 3 specs', () => {
    for (const spec of WAVE_3_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not contain waitForTimeout(`).not.toContain('waitForTimeout(');
    }
  });

  it('AC-3: removes all control/ownlight/runs, UX_RUN_DIR, RUN_DIR_PARAM, and screenshot blocks while preserving AxeBuilder assertions', () => {
    for (const spec of WAVE_3_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not reference control/ownlight/runs`).not.toContain(
        'control/ownlight/runs',
      );
      expect(content, `${spec} must not define UX_RUN_DIR`).not.toContain('UX_RUN_DIR');
      expect(content, `${spec} must not define RUN_DIR_PARAM`).not.toContain('RUN_DIR_PARAM');
      expect(content, `${spec} must not call page.screenshot(`).not.toContain('page.screenshot(');
      expect(content, `${spec} must not call clientPage.screenshot(`).not.toContain(
        'clientPage.screenshot(',
      );
      expect(content, `${spec} must preserve AxeBuilder scans`).toContain('new AxeBuilder');
    }
  });

  it('AC-4: uses waitForDialogReady before Radix dialog interactions and AxeBuilder scans across all 10 Wave 3 specs', () => {
    for (const spec of WAVE_3_DIALOG_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must call waitForDialogReady(`).toContain('waitForDialogReady(');
    }
  });
});
