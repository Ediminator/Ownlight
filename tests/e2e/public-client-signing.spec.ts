import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import {
  E2E_PUBLIC_SIGN_PRESIGNED_TOKEN,
  E2E_PUBLIC_SIGN_DE_TOKEN,
  E2E_PUBLIC_SIGN_EXPIRED_TOKEN,
  E2E_PUBLIC_SIGN_REVOKED_TOKEN,
  E2E_PUBLIC_SIGN_EXPLICIT_TOKEN,
} from '../helpers/e2e-contracts-helper';

const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

function getLatestRunDir(): string {
  if (process.env.RUN_DIR) return process.env.RUN_DIR;
  const runsRoot = path.resolve(import.meta.dirname, '../../../../control/ownlight/runs/TASK-0070');
  if (fs.existsSync(runsRoot)) {
    const entries = fs
      .readdirSync(runsRoot)
      .filter((d) => d.startsWith('iter-'))
      .sort();
    const last = entries[entries.length - 1];
    if (last) {
      return last;
    }
  }
  return 'iter-01';
}

const UX_RUN_DIR = path.resolve(
  import.meta.dirname,
  `../../../../control/ownlight/runs/TASK-0070/${getLatestRunDir()}/ux`,
);

async function ensureOwnerSignedIn(page: Page) {
  await page.goto('/en/setup');
  const setupForm = page.locator('[data-testid="setup-form"]');
  if (await isVisibleWithin(setupForm, 1500)) {
    await page.fill('[data-testid="setup-token-input"]', VALID_SETUP_TOKEN);
    await page.fill('[data-testid="name-input"]', 'Studio Owner');
    await page.fill('[data-testid="email-input"]', E2E_OWNER_EMAIL);
    await page.fill('[data-testid="password-input"]', E2E_OWNER_PASSWORD);
    await page.click('[data-testid="setup-submit-btn"]');
    await expect(page).not.toHaveURL(/\/setup/);
    return;
  }

  await page.goto('/en/sign-in');
  const emailInput = page.locator('[data-testid="email-input"]');
  if (await isVisibleWithin(emailInput, 1500)) {
    await emailInput.fill(E2E_OWNER_EMAIL);
    await page.fill('[data-testid="password-input"]', E2E_OWNER_PASSWORD);
    await page.click('[data-testid="signin-submit-btn"]');
    await expect(page).not.toHaveURL(/\/sign-in$/);
  }
}

async function setStudioCountersignatureMode(
  browser: import('@playwright/test').Browser,
  mode: 'pre_signed' | 'explicit',
) {
  const page = await browser.newPage();
  try {
    await ensureOwnerSignedIn(page);
    await page.goto('/en/settings/contracts');
    await expect(page.locator('[data-testid="contracts-settings-view"]')).toBeVisible();
    await page.locator('[data-testid="tab-signing"]').click();
    const radioTestId =
      mode === 'pre_signed' ? 'countersignature-mode-presigned' : 'countersignature-mode-explicit';
    await page.locator(`[data-testid="${radioTestId}"]`).check();
    await page.locator('[data-testid="save-signing-settings-btn"]').click();
    await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
      timeout: 10000,
    });
  } finally {
    await page.close();
  }
}

test.describe.serial('TASK-0070: Public Cookieless Client Signing Page E2E', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(90000);
    fs.mkdirSync(UX_RUN_DIR, { recursive: true });
    // Ensure deterministic pre_signed baseline regardless of prior spec order
    await setStudioCountersignatureMode(browser, 'pre_signed');
  });

  test.afterAll(async ({ browser }) => {
    // Restore default pre_signed studio setting for isolation
    await setStudioCountersignatureMode(browser, 'pre_signed');
  });

  test('AC-1, AC-2, AC-3, AC-7: Cookieless signing ceremony in pre_signed mode with canvas draw, PDF download, and security headers', async ({
    browser,
  }) => {
    test.setTimeout(90000);

    // Non-Europe/Berlin timezone context with zero cookies
    const context = await browser.newContext({ timezoneId: 'America/New_York' });
    const page = await context.newPage();

    const response = await page.goto(`/c/${E2E_PUBLIC_SIGN_PRESIGNED_TOKEN}`);
    expect(response).not.toBeNull();
    if (response) {
      expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow');
      expect(response.headers()['cache-control']).toBe('no-store, max-age=0');
      expect(response.headers()['set-cookie']).toBeUndefined();
    }

    // Verify strictly cookieless (zero session or locale cookies persisted)
    const cookies = await context.cookies();
    expect(cookies.some((c) => c.name.includes('session') || c.name === 'NEXT_LOCALE')).toBe(false);

    await expect(page.locator('[data-testid="public-contract-view"]')).toBeVisible();
    await expect(page.locator('[data-testid="contract-clauses-body"]')).toContainText(
      'Editorial Portrait Agreement',
    );
    await expect(
      page.locator('[data-testid="contract-clauses-body"] strong', { hasText: 'Solstice Studio' }),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="contract-clauses-body"] strong', { hasText: 'Session' }),
    ).toBeVisible();
    await expect(page.locator('[data-testid="contract-clauses-body"]')).not.toContainText(
      '**Solstice Studio**',
    );
    await expect(
      page.locator('[data-testid="contract-pricing-deliverables-section"]'),
    ).toContainText('Editorial Portrait Package');
    await expect(page.locator('[data-testid="contract-summary-total"]')).toContainText('1,500.00');

    // Open signing ceremony modal
    await page.locator('[data-testid="open-signing-modal-btn"]').click();
    const modal = page.locator('[data-testid="signing-ceremony-modal"]');
    await waitForDialogReady(modal);

    // Test validation error associations before filling required fields
    await page.locator('[data-testid="submit-signing-btn"]').click();
    await expect(page.locator('[data-testid="signing-signature-error"]')).toBeVisible();
    await expect(page.locator('[data-testid="signing-consent-error"]')).toBeVisible();
    await expect(page.locator('[data-testid="signing-consent-checkbox"]')).toHaveAttribute(
      'aria-invalid',
      'true',
    );

    // Test keyboard drawing on HTML5 canvas + Clear button
    const canvas = page.locator('[data-testid="signature-canvas"]');
    await canvas.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.locator('[data-testid="clear-signature-btn"]').click();

    // Draw real pointer stroke on canvas
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      await page.mouse.move(canvasBox.x + 24, canvasBox.y + 50);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + 120, canvasBox.y + 70);
      await page.mouse.move(canvasBox.x + 200, canvasBox.y + 45);
      await page.mouse.up();
    }

    // Confirm name/email and check eIDAS / BGB § 126b consent checkbox
    await page.locator('[data-testid="signing-legal-name-input"]').fill('Emma Watson');
    await page.locator('[data-testid="signing-email-input"]').fill('emma.e2e@example.com');
    await page.locator('[data-testid="signing-consent-checkbox"]').check();

    // Submit execution
    await page.locator('[data-testid="submit-signing-btn"]').click();

    // Pre-signed mode immediately transitions to signed with PDF download CTA
    await expect(modal).not.toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="contract-signed-banner"]')).toBeVisible();
    const downloadLink = page.locator('[data-testid="download-signed-pdf-btn"]');
    await expect(downloadLink).toBeVisible();
    await expect(downloadLink).toHaveAttribute('href', `/c/${E2E_PUBLIC_SIGN_PRESIGNED_TOKEN}/pdf`);

    // Verify /c/[token]/pdf streams real sealed PDF with security headers and zero cookies
    const pdfRes = await context.request.get(`/c/${E2E_PUBLIC_SIGN_PRESIGNED_TOKEN}/pdf`);
    expect(pdfRes.status()).toBe(200);
    expect(pdfRes.headers()['content-type']).toBe('application/pdf');
    expect(pdfRes.headers()['x-robots-tag']).toBe('noindex, nofollow');
    expect(pdfRes.headers()['set-cookie']).toBeUndefined();
    const pdfBytes = await pdfRes.body();
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    await context.close();
  });

  test('AC-4: Explicit countersignature mode records client signature and shows awaiting studio countersignature screen', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    await setStudioCountersignatureMode(browser, 'explicit');

    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`/en/c/${E2E_PUBLIC_SIGN_EXPLICIT_TOKEN}`);
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).toBeVisible();
    await page.locator('[data-testid="open-signing-modal-btn"]').click();

    const modal = page.locator('[data-testid="signing-ceremony-modal"]');
    await waitForDialogReady(modal);

    // Switch to Type Signature tab via keyboard ArrowRight
    const drawTab = page.locator('[data-testid="signature-tab-draw"]');
    await drawTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-testid="signature-tab-type"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await page.locator('[data-testid="signing-legal-name-input"]').fill('Liam Carter');
    await page.locator('[data-testid="signing-email-input"]').fill('liam.carter@example.com');
    await expect(page.locator('[data-testid="typed-signature-preview"]')).toContainText(
      'Liam Carter',
    );

    await page.locator('[data-testid="signing-consent-checkbox"]').check();
    await page.locator('[data-testid="submit-signing-btn"]').click();

    await expect(modal).not.toBeVisible({ timeout: 15000 });
    await expect(
      page.locator('[data-testid="contract-awaiting-countersign-banner"]'),
    ).toBeVisible();
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).not.toBeVisible();
    await expect(page.locator('[data-testid="download-signed-pdf-btn"]')).not.toBeVisible();

    await context.close();
  });

  test('AC-5: Expired, revoked, and non-existent tokens disable signing interface and display studio contact card', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    // Expired
    await page.goto(`/en/c/${E2E_PUBLIC_SIGN_EXPIRED_TOKEN}`);
    await expect(page.locator('[data-testid="contract-expired-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="studio-contact-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).not.toBeVisible();

    // Revoked
    await page.goto(`/en/c/${E2E_PUBLIC_SIGN_REVOKED_TOKEN}`);
    await expect(page.locator('[data-testid="contract-revoked-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="studio-contact-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).not.toBeVisible();

    // Non-existent
    await page.goto('/en/c/nonexistent-contract-token-99999');
    await expect(page.locator('[data-testid="contract-invalid-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="studio-contact-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).not.toBeVisible();

    await context.close();
  });

  test('AC-8 & AC-9: German locale (/de/c/[token]), light/dark Axe audits, 375px mobile modal non-clipping & WCAG 2.5.8 target size >= 24px', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const context = await browser.newContext();
    const page = await context.newPage();

    // 1. Desktop 1280x800 Light & Dark in German
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`/de/c/${E2E_PUBLIC_SIGN_DE_TOKEN}`);
    await expect(page.locator('[data-testid="public-contract-view"]')).toBeVisible();

    const deContent = await page.content();
    expect(deContent).not.toContain('contracts.client_signing.');
    await expect(page.locator('[data-testid="open-signing-modal-btn"]')).toContainText(
      'Vertrag unterzeichnen',
    );

    const axeDesktopLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeDesktopLight.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'public-contract-1280px-light-de.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const axeDesktopDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeDesktopDark.violations).toEqual([]);

    // 2. Mobile 375x812 & Tablet 768x1024 German Reflow + Modal open (Light & Dark Axe, non-clipping, target size >= 24px)
    await page.setViewportSize({ width: 768, height: 1024 });
    const tabletOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(tabletOverflow).toBe(false);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ colorScheme: 'light' });

    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBe(false);

    // I1-U01: verify heading enforces overflow-wrap: anywhere even on long German compound words at 375px
    const h1WrapOk = await page.evaluate(() => {
      const h1 = document.querySelector('[data-testid="public-contract-view"] h1');
      if (!h1) return false;
      const orig = h1.textContent;
      h1.textContent = 'Hochzeitsfotografie-Rahmenvereinbarung & Nutzungsrechteübertragung';
      const style = window.getComputedStyle(h1);
      const fits = document.documentElement.scrollWidth <= document.documentElement.clientWidth;
      h1.textContent = orig;
      return style.overflowWrap === 'anywhere' && fits;
    });
    expect(h1WrapOk).toBe(true);

    await page.locator('[data-testid="open-signing-modal-btn"]').click();
    const modal = page.locator('[data-testid="signing-ceremony-modal"]');
    await waitForDialogReady(modal);

    // I1-U02: canvas uses compact 112px height on mobile, and empty submit focuses & scrolls error into view
    const canvasBox = await page.locator('[data-testid="signature-canvas"]').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      expect(canvasBox.height).toBeLessThanOrEqual(116);
    }

    await page.locator('[data-testid="signing-legal-name-input"]').fill('');
    await page.locator('[data-testid="submit-signing-btn"]').click();
    await expect(page.locator('[data-testid="signing-legal-name-error"]')).toBeVisible();
    const focusedId = await page.evaluate(() => document.activeElement?.id ?? '');
    expect(focusedId).toBe('signing-legal-name');

    // Localized German closeAriaLabel on Radix close button
    await expect(
      modal.getByRole('button', { name: 'Signatur-Dialog schließen', exact: true }),
    ).toBeVisible();

    // Verify modal header & footer fit inside 375x812 viewport without clipping
    const submitBox = await page.locator('[data-testid="submit-signing-btn"]').boundingBox();
    const cancelBox = await page.locator('[data-testid="cancel-signing-btn"]').boundingBox();
    expect(submitBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    if (submitBox && cancelBox) {
      expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(812);
      expect(cancelBox.y + cancelBox.height).toBeLessThanOrEqual(812);
    }

    // Verify WCAG 2.5.8 target size >= 24x24 CSS px on interactive modal controls
    const targetsToCheck = [
      'signature-tab-draw',
      'signature-tab-type',
      'clear-signature-btn',
      'signing-consent-checkbox',
      'submit-signing-btn',
      'cancel-signing-btn',
    ];
    for (const testId of targetsToCheck) {
      const box = await page.locator(`[data-testid="${testId}"]`).boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.width).toBeGreaterThanOrEqual(24);
        expect(box.height).toBeGreaterThanOrEqual(24);
      }
    }
    const closeBox = await modal
      .getByRole('button', { name: 'Signatur-Dialog schließen', exact: true })
      .boundingBox();
    expect(closeBox).not.toBeNull();
    if (closeBox) {
      expect(closeBox.width).toBeGreaterThanOrEqual(24);
      expect(closeBox.height).toBeGreaterThanOrEqual(24);
    }

    const axeMobileModalLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeMobileModalLight.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'signing-modal-375px-light-de.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const axeMobileModalDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeMobileModalDark.violations).toEqual([]);

    await page.locator('[data-testid="cancel-signing-btn"]').click();
    await expect(modal).not.toBeVisible();

    // 3. Also run Axe on Completed (Signed) view in Dark mode & verify I1-U03 German copy
    await page.goto(`/de/c/${E2E_PUBLIC_SIGN_PRESIGNED_TOKEN}`);
    const deSignedBanner = page.locator('[data-testid="contract-signed-banner"]');
    await expect(deSignedBanner).toBeVisible();
    await expect(deSignedBanner).toContainText('Abgeschlossen am');
    await expect(deSignedBanner).toContainText('Unterschrift Kund:in:');

    await page.goto(`/en/c/${E2E_PUBLIC_SIGN_PRESIGNED_TOKEN}`);
    await expect(page.locator('[data-testid="contract-signed-banner"]')).toBeVisible();
    const axeSignedDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeSignedDark.violations).toEqual([]);

    await context.close();
  });
});
