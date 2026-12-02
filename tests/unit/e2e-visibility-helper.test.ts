import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { isVisibleWithin } from '../helpers/e2e-visibility';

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
});
