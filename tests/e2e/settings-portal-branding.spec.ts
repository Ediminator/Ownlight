import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin } from '../helpers/e2e-visibility';

// Valid minimal 1x1 PNG bytes for raster logo upload E2E
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const SVG_XSS_BUFFER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  'utf8',
);

test.describe('TASK-0111: Studio Settings Portal Branding UI E2E', () => {
  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await context.newPage();
    try {
      await page.goto('/en/settings/portal');

      const removeLogoBtn = page.locator('[data-testid="portal-logo-remove-btn"]');
      if (await isVisibleWithin(removeLogoBtn, 2000)) {
        await removeLogoBtn.click();
        await expect(page.locator('[data-testid="portal-logo-placeholder"]')).toBeVisible();
      }

      const clearAccentBtn = page.locator('[data-testid="portal-accent-clear-btn"]');
      if (await isVisibleWithin(clearAccentBtn, 1000)) {
        await clearAccentBtn.click();
      } else {
        await page.locator('[data-testid="portal-accent-hex-input"]').fill('');
      }
      await page.locator('[data-testid="portal-welcome-en-input"]').fill('');
      await page.locator('[data-testid="portal-welcome-de-input"]').fill('');
      await page.locator('[data-testid="portal-branding-save-btn"]').click();
      await expect(page.locator('[data-testid="portal-branding-success-banner"]')).toBeVisible();

      const magicCheckbox = page.locator('[data-testid="portal-magic-link-checkbox"]');
      if (!(await magicCheckbox.isChecked())) {
        await magicCheckbox.check();
      }
      await page.locator('[data-testid="portal-expiry-days-input"]').fill('');
      await page.locator('[data-testid="portal-access-save-btn"]').click();
      await expect(page.locator('[data-testid="portal-access-success-banner"]')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('AC-5: unauthenticated request to /en/settings/portal and /de/settings/portal redirects to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();

    try {
      await unauthPage.goto('/en/settings/portal');
      await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fsettings%2Fportal/);
      expect(await unauthPage.content()).not.toContain('data-testid="portal-branding-card"');

      await unauthPage.goto('/de/settings/portal');
      await expect(unauthPage).toHaveURL(/\/de\/sign-in\?callbackUrl=%2Fde%2Fsettings%2Fportal/);
      expect(await unauthPage.content()).not.toContain('data-testid="portal-branding-card"');
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1: navigates from /settings card and SettingsNav to /settings/portal with no-store header', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings');

    const portalCardLink = page.locator('[data-testid="settings-card-portal"]');
    await expect(portalCardLink).toBeVisible();

    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/settings/portal') &&
          res.request().method() === 'GET' &&
          res.status() === 200,
      ),
      portalCardLink.click(),
    ]);

    const cacheControl = response.headers()['cache-control'] ?? '';
    expect(cacheControl).toContain('no-store');

    await expect(page).toHaveURL(/\/en\/settings\/portal/);
    await expect(page.locator('[data-testid="settings-nav-portal"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-portal-view"]')).toBeVisible();
    await expect(page.locator('[data-testid="portal-branding-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="portal-access-defaults-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="portal-accent-contrast-badge"]')).toContainText(
      'Studio default theme',
    );
  });

  test('AC-3: rejects SVG logo upload and low-contrast accent color without losing entered text', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/portal');

    const welcomeEnInput = page.locator('[data-testid="portal-welcome-en-input"]');
    const welcomeDeInput = page.locator('[data-testid="portal-welcome-de-input"]');
    const accentInput = page.locator('[data-testid="portal-accent-hex-input"]');

    await welcomeEnInput.fill('Retain English welcome draft');
    await welcomeDeInput.fill('Deutschen Entwurf behalten');
    await accentInput.fill('#1D4ED8');

    // Attempt SVG upload -> rejected cleanly without clearing entered text
    await page.locator('[data-testid="portal-logo-input"]').setInputFiles({
      name: 'malicious.svg',
      mimeType: 'image/svg+xml',
      buffer: SVG_XSS_BUFFER,
    });

    const logoError = page.locator('[data-testid="portal-logo-error"]');
    await expect(logoError).toBeVisible();
    await expect(logoError).toContainText('SVG');
    await expect(welcomeEnInput).toHaveValue('Retain English welcome draft');
    await expect(welcomeDeInput).toHaveValue('Deutschen Entwurf behalten');

    // Low-contrast accent (#777777 < 4.5:1) -> localized error without losing text
    await accentInput.fill('#777777');
    await expect(page.locator('[data-testid="portal-accent-contrast-badge"]')).toContainText(
      'Low contrast',
    );
    await page.locator('[data-testid="portal-branding-save-btn"]').click();

    const accentError = page.locator('[data-testid="portal-accent-hex-error"]');
    await expect(accentError).toBeVisible();
    await expect(accentError).toContainText('4.5:1');
    await expect(accentInput).toHaveAttribute('aria-invalid', 'true');
    await expect(welcomeEnInput).toHaveValue('Retain English welcome draft');
    await expect(welcomeDeInput).toHaveValue('Deutschen Entwurf behalten');
  });

  test('AC-2, AC-4: uploads raster PNG logo, saves WCAG accent + welcome copy + access defaults across reload, and removes logo', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/portal');

    // Upload valid 1x1 PNG logo
    await page.locator('[data-testid="portal-logo-input"]').setInputFiles({
      name: 'studio-logo.png',
      mimeType: 'image/png',
      buffer: TINY_PNG_BUFFER,
    });

    const logoImg = page.locator('[data-testid="portal-logo-preview-img"]');
    await expect(logoImg).toBeVisible();
    const logoSrc = await logoImg.getAttribute('src');
    expect(logoSrc).toMatch(/^\/api\/public\/branding\/logo\?v=[a-f0-9]{64}$/);

    // Verify sandboxed logo endpoint renders PNG cleanly
    const logoResponse = await page.request.get(logoSrc ?? '/api/public/branding/logo');
    expect(logoResponse.status()).toBe(200);
    expect(logoResponse.headers()['content-type']).toBe('image/png');
    expect(logoResponse.headers()['content-security-policy']).toContain('sandbox');

    // Save WCAG-compliant accent color + EN/DE welcome copy
    await page.locator('[data-testid="portal-accent-hex-input"]').fill('#1D4ED8');
    await expect(page.locator('[data-testid="portal-accent-contrast-badge"]')).toContainText(
      'WCAG AA',
    );
    await page.locator('[data-testid="portal-welcome-en-input"]').fill('Welcome to Ownlight Hub.');
    await page
      .locator('[data-testid="portal-welcome-de-input"]')
      .fill('Willkommen im Ownlight-Portal.');

    await page.locator('[data-testid="portal-branding-save-btn"]').click();
    await expect(page.locator('[data-testid="portal-branding-success-banner"]')).toBeVisible();

    // AC-4: Update access defaults (magic link disabled, expiry 90 days)
    const magicCheckbox = page.locator('[data-testid="portal-magic-link-checkbox"]');
    if (await magicCheckbox.isChecked()) {
      await magicCheckbox.uncheck();
    }
    await page.locator('[data-testid="portal-expiry-days-input"]').fill('90');
    await page.locator('[data-testid="portal-access-save-btn"]').click();
    await expect(page.locator('[data-testid="portal-access-success-banner"]')).toBeVisible();

    // Reload and verify all branding and access defaults persisted
    await page.reload();
    await expect(page.locator('[data-testid="portal-logo-preview-img"]')).toBeVisible();
    await expect(page.locator('[data-testid="portal-accent-hex-input"]')).toHaveValue('#1D4ED8');
    await expect(page.locator('[data-testid="portal-welcome-en-input"]')).toHaveValue(
      'Welcome to Ownlight Hub.',
    );
    await expect(page.locator('[data-testid="portal-welcome-de-input"]')).toHaveValue(
      'Willkommen im Ownlight-Portal.',
    );
    await expect(page.locator('[data-testid="portal-magic-link-checkbox"]')).not.toBeChecked();
    await expect(page.locator('[data-testid="portal-expiry-days-input"]')).toHaveValue('90');

    // Remove logo and verify cleared
    await page.locator('[data-testid="portal-logo-remove-btn"]').click();
    await expect(page.locator('[data-testid="portal-logo-placeholder"]')).toBeVisible();
    await expect(page.locator('[data-testid="portal-logo-preview-img"]')).not.toBeVisible();
    const afterRemoveLogoResponse = await page.request.get('/api/public/branding/logo');
    expect(afterRemoveLogoResponse.status()).toBe(404);
  });

  test('AC-6: WCAG 2.2 AA Axe scans in Light/Dark, Desktop 1280px & Mobile 375px, zero overflow, and compliant target sizes in EN and DE', async ({
    page,
  }) => {
    test.setTimeout(90000);

    for (const locale of ['en', 'de'] as const) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/${locale}/settings/portal`);
      await expect(page.locator('[data-testid="settings-portal-view"]')).toBeVisible();

      if (locale === 'de') {
        expect(await page.getAttribute('html', 'lang')).toBe('de');
        await expect(page.locator('h1')).toContainText('Kundenportal');
      }

      const targetIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const controls = Array.from(
          document.querySelectorAll(
            '[data-testid="settings-nav"] a, [data-testid="settings-portal-view"] a, [data-testid="settings-portal-view"] button, [data-testid="portal-logo-upload-label"]',
          ),
        );
        for (const el of controls) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.width < 24 || rect.height < 24) {
            issues.push(`small-control:${el.getAttribute('data-testid') ?? el.textContent.trim()}`);
          }
        }
        const checkboxLabels = Array.from(
          document.querySelectorAll('[data-testid="settings-portal-view"] label'),
        ).filter((lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'));
        for (const lbl of checkboxLabels) {
          const rect = lbl.getBoundingClientRect();
          if (rect.width < 44 || rect.height < 44) {
            issues.push(`small-checkbox-label:${lbl.getAttribute('for') ?? 'unknown'}`);
          }
        }
        return issues;
      });
      expect(targetIssues).toEqual([]);

      const desktopAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(desktopAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const desktopAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(desktopAxeDark.violations).toEqual([]);

      // Mobile 375px Reflow + Light & Dark Axe
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 375, height: 667 });
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(hasOverflow).toBe(false);

      const mobileAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(mobileAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const mobileAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(mobileAxeDark.violations).toEqual([]);
    }
  });
});
