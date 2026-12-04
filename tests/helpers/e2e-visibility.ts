import type { Locator } from '@playwright/test';

const DEFAULT_DIALOG_READY_TIMEOUT_MS = 2000;
const DIALOG_POLL_INTERVAL_MS = 25;

interface DialogReadyState {
  settled: boolean;
  opacity: string;
  runningAnimations: number;
}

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

/**
 * Waits for a Radix dialog (or overlay/sheet) to become visible and for its
 * enter/fade-in CSS animations to finish (`opacity === '1'` and zero `'running'`
 * Web Animations on the dialog subtree or open sibling portal overlay).
 *
 * Prevents `@axe-core/playwright` color-contrast scans from sampling mid-animation
 * semi-transparent pixels.
 */
export async function waitForDialogReady(
  locator: Locator,
  timeoutMs = DEFAULT_DIALOG_READY_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });

  let lastState: DialogReadyState = {
    settled: false,
    opacity: 'unknown',
    runningAnimations: -1,
  };

  for (;;) {
    lastState = await locator.evaluate((el): DialogReadyState => {
      const opacity = window.getComputedStyle(el).opacity;

      const countRunning = (target: Element): number => {
        const getAnimations = (
          target as { getAnimations?: (options?: { subtree?: boolean }) => Animation[] }
        ).getAnimations;
        if (typeof getAnimations !== 'function') {
          return 0;
        }
        return getAnimations
          .call(target, { subtree: true })
          .filter((anim) => anim.playState === 'running').length;
      };

      let runningAnimations = countRunning(el);
      const parent = el.parentElement;
      if (parent) {
        for (const child of Array.from(parent.children)) {
          if (child !== el && child.getAttribute('data-state') === 'open') {
            runningAnimations += countRunning(child);
          }
        }
      }

      return {
        settled: opacity === '1' && runningAnimations === 0,
        opacity,
        runningAnimations,
      };
    });

    if (lastState.settled) {
      return;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(
        `Dialog did not settle within ${String(timeoutMs)}ms (opacity=${lastState.opacity}, runningAnimations=${String(lastState.runningAnimations)})`,
      );
    }

    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(DIALOG_POLL_INTERVAL_MS, remainingMs)),
    );
  }
}
