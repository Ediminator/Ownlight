import type { Locator } from '@playwright/test';

/**
 * Waits up to `timeoutMs` for a Playwright locator to become visible,
 * returning `true` if visible within the timeout or `false` otherwise.
 *
 * Replaces deprecated Playwright `locator.isVisible` calls that pass a `timeout` option.
 */
export async function isVisibleWithin(locator: Locator, timeoutMs: number): Promise<boolean> {
  return locator.waitFor({ state: 'visible', timeout: timeoutMs }).then(
    () => true,
    () => false,
  );
}
