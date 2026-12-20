import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import playwrightConfig from '../../playwright.config';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

const WAVE_1_SPECS = [
  'clients.spec.ts',
  'consent.spec.ts',
  'dsar-export.spec.ts',
  'erasure.spec.ts',
  'legal-hold.spec.ts',
  'timeline.spec.ts',
  'google-calendar-settings.spec.ts',
  'google-contacts-sync-toggle.spec.ts',
  'google-integration.spec.ts',
  'inquiry-forms.spec.ts',
  'inquiry-embed-and-share.spec.ts',
  'leads.spec.ts',
  'lead-conversion.spec.ts',
  'epic-e2-smoke.spec.ts',
] as const;

const WAVE_1_AXE_SPECS = [
  'clients.spec.ts',
  'consent.spec.ts',
  'dsar-export.spec.ts',
  'erasure.spec.ts',
  'legal-hold.spec.ts',
  'timeline.spec.ts',
  'google-calendar-settings.spec.ts',
  'google-contacts-sync-toggle.spec.ts',
  'google-integration.spec.ts',
  'inquiry-forms.spec.ts',
  'inquiry-embed-and-share.spec.ts',
  'leads.spec.ts',
  'lead-conversion.spec.ts',
] as const;

const WAVE_1_DIALOG_AXE_SPECS = [
  'consent.spec.ts',
  'dsar-export.spec.ts',
  'erasure.spec.ts',
  'legal-hold.spec.ts',
  'timeline.spec.ts',
  'google-contacts-sync-toggle.spec.ts',
  'leads.spec.ts',
  'lead-conversion.spec.ts',
] as const;

function readSpec(fileName: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, 'tests/e2e', fileName), 'utf8');
}

function asPatternList(value: unknown): RegExp[] {
  if (!value) return [];
  return Array.isArray(value) ? (value as RegExp[]) : [value as RegExp];
}

describe('TASK-0091: Wave 1 E1-E2 E2E spec migration & Playwright routing', () => {
  it('AC-1: routes all 14 Wave 1 specs through authenticated storageState in the 4-project DAG without weakening guardrails', () => {
    expect(playwrightConfig.fullyParallel).toBe(false);
    expect(playwrightConfig.forbidOnly).toBe(true);
    expect(playwrightConfig.retries).toBe(0);
    expect(playwrightConfig.workers).toBe(1);
    expect(playwrightConfig.use?.reducedMotion).toBe('reduce');
    expect(playwrightConfig.use?.trace).toBe('retain-on-failure');

    const projects = playwrightConfig.projects ?? [];
    const byName = new Map(projects.map((project) => [project.name, project]));

    const authenticated = byName.get('authenticated');
    const publicProject = byName.get('public');

    expect(authenticated).toBeDefined();
    expect(byName.get('authenticated-legacy')).toBeUndefined();
    expect(authenticated?.dependencies).toEqual(['setup']);
    expect(authenticated?.use?.storageState).toBe('.auth/owner.json');
    expect(authenticated?.testMatch).toBeUndefined();

    const authIgnore = asPatternList(authenticated?.testIgnore);
    const publicMatch = asPatternList(publicProject?.testMatch);

    for (const spec of WAVE_1_SPECS) {
      expect(
        authIgnore.some((pattern) => pattern.test(spec)),
        `Expected authenticated.testIgnore not to exclude ${spec}`,
      ).toBe(false);
      expect(
        publicMatch.some((pattern) => pattern.test(spec)),
        `Expected public.testMatch not to match ${spec}`,
      ).toBe(false);
    }
  });

  it('AC-1: removes redundant /en/setup, /en/sign-in, and owner bootstrap helpers across all 14 Wave 1 specs and isolates unauthenticated contexts', () => {
    for (const spec of WAVE_1_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not contain /en/setup`).not.toContain('/en/setup');
      expect(content, `${spec} must not contain literal /en/sign-in`).not.toContain('/en/sign-in');
      expect(content, `${spec} must not contain ensureOwnerBootstrappedAndSignedIn`).not.toContain(
        'ensureOwnerBootstrappedAndSignedIn',
      );
      expect(content, `${spec} must not contain ensureOwnerSignedIn`).not.toContain(
        'ensureOwnerSignedIn',
      );
    }

    for (const spec of [
      'clients.spec.ts',
      'epic-e2-smoke.spec.ts',
      'inquiry-embed-and-share.spec.ts',
    ]) {
      const content = readSpec(spec);
      expect(content, `${spec} must isolate unauthenticated contexts cleanly`).toContain(
        'storageState: { cookies: [], origins: [] }',
      );
      expect(content, `${spec} must not call bare browser.newContext()`).not.toMatch(
        /browser\.newContext\(\s*\)/,
      );
    }
  });

  it('AC-2: removes all waitForTimeout calls across all 14 Wave 1 specs', () => {
    for (const spec of WAVE_1_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not contain waitForTimeout(`).not.toContain('waitForTimeout(');
    }
  });

  it('AC-3: removes all control/ownlight/runs and UX_RUN_DIR blocks while preserving AxeBuilder assertions', () => {
    for (const spec of WAVE_1_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must not reference control/ownlight/runs`).not.toContain(
        'control/ownlight/runs',
      );
      expect(content, `${spec} must not define UX_RUN_DIR`).not.toContain('UX_RUN_DIR');
      expect(content, `${spec} must not define RUN_DIR_PARAM`).not.toContain('RUN_DIR_PARAM');
    }

    for (const spec of WAVE_1_AXE_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must preserve AxeBuilder scans`).toContain('new AxeBuilder');
    }
  });

  it('AC-4: uses waitForDialogReady before Radix dialog AxeBuilder scans in all dialog-scanning Wave 1 specs', () => {
    for (const spec of WAVE_1_DIALOG_AXE_SPECS) {
      const content = readSpec(spec);
      expect(content, `${spec} must call waitForDialogReady(`).toContain('waitForDialogReady(');
    }
  });
});
