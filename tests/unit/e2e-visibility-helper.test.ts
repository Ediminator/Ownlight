import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

function collectTestFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('E2E visibility helper (TASK-0074)', () => {
  it('AC-2: isVisibleWithin delegates to locator.waitFor({ state: "visible", timeout }) and returns true when resolved', async () => {
    const waitFor = vi.fn().mockResolvedValue(undefined);
    const locator = { waitFor } as unknown as Locator;

    const visible = await isVisibleWithin(locator, 1500);

    expect(visible).toBe(true);
    expect(waitFor).toHaveBeenCalledTimes(1);
    expect(waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 1500 });
  });

  it('AC-2: isVisibleWithin returns false when locator.waitFor rejects on timeout or detachment', async () => {
    const waitFor = vi.fn().mockRejectedValue(new Error('Timeout 1500ms exceeded'));
    const locator = { waitFor } as unknown as Locator;

    const visible = await isVisibleWithin(locator, 1500);

    expect(visible).toBe(false);
    expect(waitFor).toHaveBeenCalledTimes(1);
    expect(waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 1500 });
  });

  it('AC-2: zero deprecated locator.isVisible with timeout calls remain in tests/', () => {
    const testsRoot = path.resolve(import.meta.dirname, '..');
    const files = collectTestFiles(testsRoot);
    const offenders: string[] = [];

    for (const filePath of files) {
      if (filePath === path.join(import.meta.dirname, 'e2e-visibility-helper.test.ts')) {
        continue;
      }
      const content = fs.readFileSync(filePath, 'utf8');
      if (/\.isVisible\(\s*\{/.test(content)) {
        offenders.push(path.relative(testsRoot, filePath));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('AC-5: pnpm-workspace.yaml overrides cross-spawn to >=7.1.1 and pnpm-lock.yaml resolves >=7.1.1 without ignoring GHSA-w3gc-668g-rf8f', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const workspaceYaml = fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    const pkgJson = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
    const lockfile = fs.readFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8');

    const overrideMatch =
      /overrides:\s*\r?\n\s+['"]?cross-spawn['"]?:\s*['"]?(\d+)\.(\d+)\.(\d+)['"]?/.exec(
        workspaceYaml,
      );
    expect(overrideMatch).not.toBeNull();
    if (overrideMatch) {
      const major = Number(overrideMatch[1]);
      const minor = Number(overrideMatch[2]);
      const patch = Number(overrideMatch[3]);
      const isAtLeast711 = major > 7 || (major === 7 && (minor > 1 || (minor === 1 && patch >= 1)));
      expect(isAtLeast711).toBe(true);
    }

    expect(workspaceYaml).not.toContain('GHSA-w3gc-668g-rf8f');
    expect(pkgJson).not.toContain('GHSA-w3gc-668g-rf8f');
    expect(lockfile).not.toMatch(/cross-spawn@7\.(?:0\.\d+|1\.0):/);
    expect(lockfile).toMatch(/cross-spawn@(?:7\.(?:1\.[1-9]\d*|[2-9]\d*\.\d+)|[89]\.\d+\.\d+):/);
  });

  it('AC-6: clients.spec.ts AC-12 awaits expect(page).toHaveTitle before reading page.title()', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const clientsSpec = fs.readFileSync(path.join(repoRoot, 'tests/e2e/clients.spec.ts'), 'utf8');

    expect(clientsSpec).toContain('await expect(page).toHaveTitle(/Clients · Ownlight/)');
    expect(clientsSpec).toContain('await expect(page).toHaveTitle(/Client profile · Ownlight/)');
  });
});

interface MockAnimation {
  playState: AnimationPlayState;
}

interface MockDomElement {
  opacity?: string;
  animations?: MockAnimation[];
  hasGetAnimations?: boolean;
  dataState?: string;
  children?: MockDomElement[];
  parentElement?: MockDomElement | null;
}

function createSyntheticElement(spec: MockDomElement): Element {
  const children = (spec.children ?? []).map((childSpec) => createSyntheticElement(childSpec));
  const element = {
    getAttribute: (name: string): string | null =>
      name === 'data-state' ? (spec.dataState ?? null) : null,
    children,
    parentElement: spec.parentElement ? createSyntheticElement(spec.parentElement) : null,
    ...(spec.hasGetAnimations !== false
      ? {
          getAnimations: () => spec.animations ?? [],
        }
      : {}),
    __opacity: spec.opacity ?? '1',
  };
  return element as unknown as Element;
}

describe('waitForDialogReady helper and E2E dialog axe audit (TASK-0075)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('AC-1: resolves immediately when dialog is visible, opacity is "1", and no animations are running', async () => {
    vi.stubGlobal('window', {
      getComputedStyle: (el: Element & { __opacity?: string }) => ({
        opacity: el.__opacity ?? '1',
      }),
    });

    const syntheticDialog = createSyntheticElement({
      opacity: '1',
      animations: [{ playState: 'finished' }],
      parentElement: {
        children: [
          {
            dataState: 'open',
            animations: [{ playState: 'finished' }],
          },
          {
            dataState: 'closed',
            animations: [{ playState: 'running' }],
          },
        ],
      },
    });

    const waitFor = vi.fn().mockResolvedValue(undefined);
    const evaluate = vi.fn(
      async (callback: (el: Element) => unknown) =>
        await Promise.resolve(callback(syntheticDialog)),
    );
    const locator = { waitFor, evaluate } as unknown as Locator;

    await waitForDialogReady(locator, 2000);

    expect(waitFor).toHaveBeenCalledTimes(1);
    expect(waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 2000 });
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('AC-1: works safely when Element.prototype.getAnimations is unavailable', async () => {
    vi.stubGlobal('window', {
      getComputedStyle: (el: Element & { __opacity?: string }) => ({
        opacity: el.__opacity ?? '1',
      }),
    });

    const syntheticDialog = createSyntheticElement({
      opacity: '1',
      hasGetAnimations: false,
    });

    const waitFor = vi.fn().mockResolvedValue(undefined);
    const evaluate = vi.fn(
      async (callback: (el: Element) => unknown) =>
        await Promise.resolve(callback(syntheticDialog)),
    );
    const locator = { waitFor, evaluate } as unknown as Locator;

    await expect(waitForDialogReady(locator)).resolves.toBeUndefined();
    expect(waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 2000 });
  });

  it('AC-1: polls and resolves once opacity transitions from < 1 to "1"', async () => {
    vi.stubGlobal('window', {
      getComputedStyle: (el: Element & { __opacity?: string }) => ({
        opacity: el.__opacity ?? '1',
      }),
    });

    const opacities = ['0.25', '0.75', '1'];
    let callCount = 0;

    const waitFor = vi.fn().mockResolvedValue(undefined);
    const evaluate = vi.fn(async (callback: (el: Element) => unknown) => {
      const idx = Math.min(callCount, opacities.length - 1);
      callCount += 1;
      const el = createSyntheticElement({
        opacity: opacities.at(idx),
        animations: [],
      });
      return await Promise.resolve(callback(el));
    });
    const locator = { waitFor, evaluate } as unknown as Locator;

    await waitForDialogReady(locator, 1500);

    expect(evaluate).toHaveBeenCalledTimes(3);
  });

  it('AC-1: polls and resolves once running animations on dialog or open sibling overlay finish', async () => {
    vi.stubGlobal('window', {
      getComputedStyle: (el: Element & { __opacity?: string }) => ({
        opacity: el.__opacity ?? '1',
      }),
    });

    const states: MockDomElement[] = [
      {
        opacity: '1',
        animations: [{ playState: 'running' }],
        parentElement: {
          children: [{ dataState: 'open', animations: [{ playState: 'finished' }] }],
        },
      },
      {
        opacity: '1',
        animations: [{ playState: 'finished' }],
        parentElement: {
          children: [{ dataState: 'open', animations: [{ playState: 'running' }] }],
        },
      },
      {
        opacity: '1',
        animations: [{ playState: 'finished' }],
        parentElement: {
          children: [{ dataState: 'open', animations: [{ playState: 'finished' }] }],
        },
      },
    ];

    let callCount = 0;
    const waitFor = vi.fn().mockResolvedValue(undefined);
    const evaluate = vi.fn(async (callback: (el: Element) => unknown) => {
      const idx = Math.min(callCount, states.length - 1);
      callCount += 1;
      const el = createSyntheticElement(states.at(idx) ?? { opacity: '1' });
      return await Promise.resolve(callback(el));
    });
    const locator = { waitFor, evaluate } as unknown as Locator;

    await waitForDialogReady(locator, 1500);

    expect(evaluate).toHaveBeenCalledTimes(3);
  });

  it('AC-1: throws a descriptive Error with timeoutMs and observed state when dialog never settles', async () => {
    vi.stubGlobal('window', {
      getComputedStyle: (el: Element & { __opacity?: string }) => ({
        opacity: el.__opacity ?? '0.4',
      }),
    });

    const waitFor = vi.fn().mockResolvedValue(undefined);
    const evaluate = vi.fn(async (callback: (el: Element) => unknown) => {
      const el = createSyntheticElement({
        opacity: '0.4',
        animations: [{ playState: 'running' }],
      });
      return await Promise.resolve(callback(el));
    });
    const locator = { waitFor, evaluate } as unknown as Locator;

    await expect(waitForDialogReady(locator, 60)).rejects.toThrow(
      /60ms.*opacity=0\.4.*runningAnimations=1/,
    );
  });

  it('AC-2: zero Radix dialog AxeBuilder scans in tests/e2e/ execute after visibility check without animation-settle wait', () => {
    const e2eDir = path.resolve(import.meta.dirname, '..', 'e2e');
    const specFiles = fs
      .readdirSync(e2eDir)
      .filter((name) => name.endsWith('.spec.ts'))
      .sort();

    const offenders: string[] = [];
    const dialogVisiblePattern =
      /(?:expect\([^)]*(?:dialog|modal|Dialog|Modal)[^)]*\)\.toBeVisible\(|waitForSelector\([^)]*(?:dialog|modal|\[role="dialog"\])[^)]*visible)/;
    const settleWaitPattern = /(?:waitForDialogReady\(|waitForTimeout\()/;

    for (const fileName of specFiles) {
      const lines = fs.readFileSync(path.join(e2eDir, fileName), 'utf8').split(/\r?\n/);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines.at(i) ?? '';
        if (!line.includes('new AxeBuilder')) {
          continue;
        }

        // Look back up to 20 lines (stopping at test boundary or prior AxeBuilder)
        const windowStart = Math.max(0, i - 20);
        let dialogWaitIdx = -1;
        let settleIdx = -1;

        for (let j = i - 1; j >= windowStart; j -= 1) {
          const prev = lines.at(j) ?? '';
          if (prev.includes('new AxeBuilder') || /^\s*test\(/.test(prev)) {
            break;
          }
          if (settleIdx === -1 && settleWaitPattern.test(prev)) {
            settleIdx = j;
          }
          if (dialogWaitIdx === -1 && dialogVisiblePattern.test(prev)) {
            dialogWaitIdx = j;
          }
          if (prev.includes('waitForDialogReady(') && dialogWaitIdx === -1) {
            dialogWaitIdx = j;
          }
        }

        if (dialogWaitIdx !== -1 && (settleIdx === -1 || settleIdx < dialogWaitIdx)) {
          offenders.push(`${fileName}:${String(i + 1)}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('AC-5: pnpm-workspace.yaml overrides cross-spawn to >=7.1.1 and pnpm-lock.yaml resolves >=7.1.1 without ignoring GHSA-w3gc-668g-rf8f', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const workspaceYaml = fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    const pkgJson = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
    const lockfile = fs.readFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8');

    const overrideMatch =
      /overrides:\s*\r?\n\s+['"]?cross-spawn['"]?:\s*['"]?(\d+)\.(\d+)\.(\d+)['"]?/.exec(
        workspaceYaml,
      );
    expect(overrideMatch).not.toBeNull();
    if (overrideMatch) {
      const major = Number(overrideMatch[1]);
      const minor = Number(overrideMatch[2]);
      const patch = Number(overrideMatch[3]);
      const isAtLeast711 = major > 7 || (major === 7 && (minor > 1 || (minor === 1 && patch >= 1)));
      expect(isAtLeast711).toBe(true);
    }

    expect(workspaceYaml).not.toContain('GHSA-w3gc-668g-rf8f');
    expect(pkgJson).not.toContain('GHSA-w3gc-668g-rf8f');
    expect(lockfile).not.toMatch(/cross-spawn@7\.(?:0\.\d+|1\.0):/);
    expect(lockfile).toMatch(/cross-spawn@(?:7\.(?:1\.[1-9]\d*|[2-9]\d*\.\d+)|[89]\.\d+\.\d+):/);
  });

  it('AC-6: clients.spec.ts AC-12 awaits expect(page).toHaveTitle before reading page.title()', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const clientsSpec = fs.readFileSync(path.join(repoRoot, 'tests/e2e/clients.spec.ts'), 'utf8');

    expect(clientsSpec).toContain('await expect(page).toHaveTitle(/Clients · Ownlight/)');
    expect(clientsSpec).toContain('await expect(page).toHaveTitle(/Client profile · Ownlight/)');
  });
});

const DEFAULT_WAIT_FOR_TIMEOUT_ALLOWLIST: ReadonlySet<string> = new Set();

function findWaitForTimeoutOffenders(
  fileLabel: string,
  content: string,
  allowlist: ReadonlySet<string> = DEFAULT_WAIT_FOR_TIMEOUT_ALLOWLIST,
): string[] {
  if (allowlist.has(fileLabel)) {
    return [];
  }
  const offenders: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines.at(idx) ?? '';
    if (line.includes('waitForTimeout(')) {
      offenders.push(`${fileLabel}:${String(idx + 1)}`);
    }
  }
  return offenders;
}

function findRunArtifactOffenders(fileLabel: string, content: string): string[] {
  const offenders: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines.at(idx) ?? '';
    if (line.includes('control/ownlight/runs') || line.includes('UX_RUN_DIR')) {
      offenders.push(`${fileLabel}:${String(idx + 1)}`);
    }
  }
  return offenders;
}

function readE2eSpecEntries(
  repoRoot: string,
  relativeDirs: readonly string[],
): { label: string; content: string }[] {
  const entries: { label: string; content: string }[] = [];
  for (const relDir of relativeDirs) {
    const absDir = path.join(repoRoot, relDir);
    const dirEntries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of dirEntries) {
      const label = `${relDir}/${entry.name}`;
      const content = fs.readFileSync(path.join(absDir, entry.name), 'utf8');
      entries.push({ label, content });
    }
  }
  return entries;
}

describe('TASK-0093: Static E2E waitForTimeout and run-artifact regression guard', () => {
  it('AC-4: detects unallowlisted waitForTimeout( and run-artifact references with exact file:line offenders', () => {
    const syntheticSpec = [
      "import { test } from '@playwright/test';",
      "const UX_RUN_DIR = '../../../../control/ownlight/runs/TASK-0093/iter-01/ux';",
      "test('bad', async ({ page }) => {",
      '  await page.waitForTimeout(300);',
      '});',
    ].join('\n');

    expect(findWaitForTimeoutOffenders('tests/e2e/synthetic.spec.ts', syntheticSpec)).toEqual([
      'tests/e2e/synthetic.spec.ts:4',
    ]);
    expect(
      findWaitForTimeoutOffenders(
        'tests/e2e/synthetic.spec.ts',
        syntheticSpec,
        new Set(['tests/e2e/synthetic.spec.ts']),
      ),
    ).toEqual([]);
    expect(findRunArtifactOffenders('tests/e2e/synthetic.spec.ts', syntheticSpec)).toEqual([
      'tests/e2e/synthetic.spec.ts:2',
    ]);
  });

  it('AC-2 & AC-4: zero unallowlisted waitForTimeout( calls remain across tests/e2e/*.spec.ts and tests/e2e-mfa/*.spec.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const specs = readE2eSpecEntries(repoRoot, ['tests/e2e', 'tests/e2e-mfa']);
    expect(specs.length).toBeGreaterThanOrEqual(39);

    const offenders = specs.flatMap((spec) =>
      findWaitForTimeoutOffenders(spec.label, spec.content),
    );
    expect(offenders).toEqual([]);
  });

  it('AC-3 & AC-4: zero control/ownlight/runs or UX_RUN_DIR references remain across tests/e2e/*.spec.ts and tests/e2e-mfa/*.spec.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const specs = readE2eSpecEntries(repoRoot, ['tests/e2e', 'tests/e2e-mfa']);

    const offenders = specs.flatMap((spec) => findRunArtifactOffenders(spec.label, spec.content));
    expect(offenders).toEqual([]);
  });

  it('AC-3 (TASK-0105): epic-e8-journey.spec.ts obeys Playwright guardrails (zero waitForTimeout, zero run-artifact paths, zero setup/sign-in login helpers, waitForDialogReady before dialog Axe scans)', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const specPath = path.join(repoRoot, 'tests/e2e/epic-e8-journey.spec.ts');
    const content = fs.readFileSync(specPath, 'utf8');

    expect(findWaitForTimeoutOffenders('tests/e2e/epic-e8-journey.spec.ts', content)).toEqual([]);
    expect(findRunArtifactOffenders('tests/e2e/epic-e8-journey.spec.ts', content)).toEqual([]);
    expect(content).not.toContain('/en/setup');
    expect(content).not.toContain('signInOwner');
    expect(content).toContain('waitForDialogReady');
  });

  it('AC-2 (TASK-0115): epic-e9-journey.spec.ts obeys Playwright guardrails (zero waitForTimeout, zero run-artifact paths, zero setup/sign-in login helpers, waitForDialogReady before dialog Axe scans)', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const specPath = path.join(repoRoot, 'tests/e2e/epic-e9-journey.spec.ts');
    const content = fs.readFileSync(specPath, 'utf8');

    expect(findWaitForTimeoutOffenders('tests/e2e/epic-e9-journey.spec.ts', content)).toEqual([]);
    expect(findRunArtifactOffenders('tests/e2e/epic-e9-journey.spec.ts', content)).toEqual([]);
    expect(content).not.toContain('/en/setup');
    expect(content).not.toContain('/en/sign-in');
    expect(content).not.toContain('signInOwner');
    expect(content).toContain('waitForDialogReady');
  });
});
