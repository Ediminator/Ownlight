import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

const AFFECTED_REACT_FILES = [
  'src/components/app-nav.tsx',
  'src/components/calendar/calendar-view.tsx',
  'src/components/calendar/public/booking-closed-view.tsx',
  'src/components/calendar/public/booking-confirmation-view.tsx',
  'src/components/i18n/locale-switcher.tsx',
  'src/components/layout/sidebar.tsx',
  'src/components/layout/skip-link.tsx',
  'src/components/projects/task-warning-dialog.tsx',
  'src/components/proposals/financial-summary-section.tsx',
  'src/components/settings/settings-nav.tsx',
  'src/components/theme/theme-toggle.tsx',
  'tests/unit/ac-1-to-ac-15-client-create-edit.test.tsx',
  'tests/unit/ac-1-to-ac-16-hosted-form-ui-and-action.test.tsx',
  'tests/unit/calendar-components.test.tsx',
  'tests/unit/consent-button-a11y.test.tsx',
  'tests/unit/google-calendar-sync-card.test.tsx',
  'tests/unit/public-booking-components.test.tsx',
  'tests/unit/public-proposal-components.test.tsx',
  'tests/unit/retention-indicator.test.tsx',
] as const;

const AFFECTED_E2E_SPECS = [
  'tests/e2e/auth.setup.ts',
  'tests/e2e/calendar.spec.ts',
  'tests/e2e/contracts-settings.spec.ts',
  'tests/e2e/epic-e3-journey.spec.ts',
  'tests/e2e/epic-e4-journey.spec.ts',
  'tests/e2e/epic-e5-journey.spec.ts',
  'tests/e2e/leads.spec.ts',
  'tests/e2e/mfa.spec.ts',
  'tests/e2e/packages-settings.spec.ts',
  'tests/e2e/proposal-builder.spec.ts',
  'tests/e2e/public-proposal-acceptance.spec.ts',
] as const;

const MIGRATED_E2E_SPECS = [
  'tests/e2e/clients.upsert.spec.ts',
  'tests/e2e/public-booking.spec.ts',
  'tests/e2e/clients.spec.ts',
  'tests/e2e/consent.spec.ts',
  'tests/e2e/dsar-export.spec.ts',
  'tests/e2e/epic-e2-smoke.spec.ts',
  'tests/e2e/erasure.spec.ts',
  'tests/e2e/google-calendar-settings.spec.ts',
  'tests/e2e/google-contacts-sync-toggle.spec.ts',
  'tests/e2e/google-integration.spec.ts',
  'tests/e2e/inquiry-embed-and-share.spec.ts',
  'tests/e2e/inquiry-forms.spec.ts',
  'tests/e2e/lead-conversion.spec.ts',
  'tests/e2e/legal-hold.spec.ts',
  'tests/e2e/timeline.spec.ts',
  'tests/e2e/projects-directory.spec.ts',
  'tests/e2e/projects-kanban.spec.ts',
  'tests/e2e/availability-settings.spec.ts',
  'tests/e2e/calendar-feed-settings.spec.ts',
  'tests/e2e/caldav-settings.spec.ts',
] as const;

describe('TASK-0074 typescript-eslint 8.74 compatibility cleanup', () => {
  it('AC-3: all 19 affected modules omit unused React default or namespace imports', () => {
    const offenders: string[] = [];

    for (const relPath of AFFECTED_REACT_FILES) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      if (/^\s*import\s+(?:\*\s+as\s+React\b|React\b(?:\s*,|\s+from))/m.test(content)) {
        offenders.push(relPath);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('AC-4: eslint.config.mjs retains strict rules and touched files add zero lint suppressions', () => {
    const eslintConfig = fs.readFileSync(path.join(REPO_ROOT, 'eslint.config.mjs'), 'utf8');
    expect(eslintConfig).toContain('strictTypeChecked');
    expect(eslintConfig).toContain('stylisticTypeChecked');
    expect(eslintConfig).not.toContain('no-deprecated');
    expect(eslintConfig).not.toContain('no-unused-vars');

    const disableToken = ['eslint', 'disable'].join('-');
    const filesToCheck = [
      'src/server/db/client.ts',
      'tests/helpers/e2e-visibility.ts',
      ...AFFECTED_REACT_FILES,
    ];

    for (const relPath of filesToCheck) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      expect(content).not.toContain(disableToken);
    }
  });

  it('AC-5: package.json dependencies remain pinned and E2E specs use isVisibleWithin instead of isVisible with timeout', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      devDependencies?: Record<string, string>;
    };
    expect(pkg.devDependencies?.['typescript-eslint']).toMatch(/^\d+\.\d+\.\d+$/);

    for (const relPath of AFFECTED_E2E_SPECS) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      expect(content).not.toMatch(/\.isVisible\(\s*\{/);
      expect(content).toContain('isVisibleWithin');
    }

    for (const relPath of MIGRATED_E2E_SPECS) {
      const migratedSpec = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      expect(migratedSpec).not.toMatch(/\.isVisible\(\s*\{/);
    }
  });

  it('I1-V01: exact-pinning invariant accepts typescript-eslint 8.73.0 and 8.74.0+ without hardcoding 8.73.0', () => {
    const exactSemverPattern = /^\d+\.\d+\.\d+$/;
    expect('8.73.0').toMatch(exactSemverPattern);
    expect('8.74.0').toMatch(exactSemverPattern);
    expect('^8.74.0').not.toMatch(exactSemverPattern);
    expect('~8.74.0').not.toMatch(exactSemverPattern);
    expect('latest').not.toMatch(exactSemverPattern);

    const selfSource = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/unit/tseslint-8-74-cleanup.test.ts'),
      'utf8',
    );
    expect(selfSource).not.toMatch(/toBe\(\s*['"]8\.73\.0['"]\s*\)/);
  });

  it('AC-6: pnpm-workspace.yaml pins cross-spawn@7.1.0 override without ignoring GHSA-ghv9-86vm-4v8m', () => {
    const workspaceYaml = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
    const pkgJson = fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8');
    const lockfile = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8');

    expect(workspaceYaml).toMatch(
      /overrides:\s*\r?\n\s+['"]?cross-spawn['"]?:\s*['"]?7\.\d+\.\d+['"]?/,
    );
    expect(workspaceYaml).not.toContain('GHSA-ghv9-86vm-4v8m');
    expect(pkgJson).not.toContain('GHSA-ghv9-86vm-4v8m');
    expect(lockfile).toMatch(/cross-spawn@(?:7\.[1-9]\d*\.\d+|[89]\.\d+\.\d+|[1-9]\d+\.\d+\.\d+):/);
    expect(lockfile).not.toMatch(/cross-spawn@7\.0\./);
  });
});
