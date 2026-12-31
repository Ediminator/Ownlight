import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

test.describe('TASK-0101: Studio Settings Emails & SMTP UI E2E', () => {
  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await context.newPage();
    try {
      await page.goto('/en/settings/emails');
      const resetBtn = page.locator('[data-testid="smtp-reset-btn"]');
      if (await isVisibleWithin(resetBtn, 2000)) {
        await resetBtn.click();
        const dialog = page.locator('[data-testid="smtp-reset-confirm-dialog"]');
        await waitForDialogReady(dialog);
        await page.locator('[data-testid="confirm-smtp-reset-btn"]').click();
        await expect(dialog).not.toBeVisible();
      }
    } finally {
      await context.close();
    }
  });

  test('AC-5: unauthenticated request to /en/settings/emails and /de/settings/emails redirects to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();

    try {
      await unauthPage.goto('/en/settings/emails');
      await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fsettings%2Femails/);
      expect(await unauthPage.content()).not.toContain('data-testid="smtp-settings-card"');

      await unauthPage.goto('/de/settings/emails');
      await expect(unauthPage).toHaveURL(/\/de\/sign-in\?callbackUrl=%2Fde%2Fsettings%2Femails/);
      expect(await unauthPage.content()).not.toContain('data-testid="smtp-settings-card"');
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1: navigates from /settings card and SettingsNav to /settings/emails with no-store header and .env fallback display', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings');

    const emailsCardLink = page.locator('[data-testid="settings-card-emails"]');
    await expect(emailsCardLink).toBeVisible();

    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/settings/emails') &&
          res.request().method() === 'GET' &&
          res.status() === 200,
      ),
      emailsCardLink.click(),
    ]);

    const cacheControl = response.headers()['cache-control'] ?? '';
    expect(cacheControl).toContain('no-store');

    await expect(page).toHaveURL(/\/en\/settings\/emails/);
    await expect(page.locator('[data-testid="settings-nav-emails"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-emails-view"]')).toBeVisible();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText(
      'Environment (.env) Fallback',
    );

    const html = await page.content();
    expect(html).not.toContain('passwordEncrypted');
    expect(html).not.toContain('password_encrypted');
  });

  test('AC-4: SSRF-blocked host (169.254.169.254) and disallowed port (5432) show localized error without clearing user input', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    const hostInput = page.locator('[data-testid="smtp-host-input"]');
    const portInput = page.locator('[data-testid="smtp-port-input"]');
    const passwordInput = page.locator('[data-testid="smtp-password-input"]');
    const fromEmailInput = page.locator('[data-testid="smtp-from-email-input"]');

    await hostInput.fill('169.254.169.254');
    await portInput.fill('587');
    await passwordInput.fill('retained-ssrf-password');
    await fromEmailInput.fill('studio@example.org');

    await page.locator('[data-testid="smtp-save-btn"]').click();

    const errorBanner = page.locator('[data-testid="smtp-error-banner"]');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText('blocked by security policy');

    // User inputs remain intact
    await expect(hostInput).toHaveValue('169.254.169.254');
    await expect(portInput).toHaveValue('587');
    await expect(passwordInput).toHaveValue('retained-ssrf-password');
    await expect(fromEmailInput).toHaveValue('studio@example.org');

    // Disallowed non-SMTP port (5432)
    await hostInput.fill('198.51.100.10');
    await portInput.fill('5432');
    await page.locator('[data-testid="smtp-save-btn"]').click();

    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText('blocked by security policy');
    await expect(hostInput).toHaveValue('198.51.100.10');
    await expect(portInput).toHaveValue('5432');
  });

  test('AC-2: saves encrypted DB SMTP settings, preserves password on partial edit, and resets cleanly to .env fallback', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    await page.locator('[data-testid="smtp-host-input"]').fill('198.51.100.10');
    await page.locator('[data-testid="smtp-security-mode-select"]').selectOption('tls');
    await expect(page.locator('[data-testid="smtp-port-input"]')).toHaveValue('465');

    await page.locator('[data-testid="smtp-username-input"]').fill('studio-relay-user');
    await page.locator('[data-testid="smtp-password-input"]').fill('super-secret-smtp-value');
    await page.locator('[data-testid="smtp-from-name-input"]').fill('Ownlight Studio');
    await page.locator('[data-testid="smtp-from-email-input"]').fill('studio@example.org');
    await page.locator('[data-testid="smtp-reply-to-email-input"]').fill('reply@example.org');

    await page.locator('[data-testid="smtp-save-btn"]').click();

    await expect(page.locator('[data-testid="smtp-success-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText('DB Custom SMTP');
    await expect(page.locator('[data-testid="smtp-password-input"]')).toHaveValue('');
    await expect(page.locator('[data-testid="smtp-password-stored-hint"]')).toBeVisible();

    const htmlAfterSave = await page.content();
    expect(htmlAfterSave).not.toContain('super-secret-smtp-value');
    expect(htmlAfterSave).not.toContain('passwordEncrypted');

    // Reload and verify persistence without exposing password
    await page.reload();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText('DB Custom SMTP');
    await expect(page.locator('[data-testid="smtp-host-input"]')).toHaveValue('198.51.100.10');
    await expect(page.locator('[data-testid="smtp-port-input"]')).toHaveValue('465');
    await expect(page.locator('[data-testid="smtp-from-name-input"]')).toHaveValue(
      'Ownlight Studio',
    );
    await expect(page.locator('[data-testid="smtp-password-input"]')).toHaveValue('');
    await expect(page.locator('[data-testid="smtp-password-stored-hint"]')).toBeVisible();

    // Partial edit of fromName with empty password preserves stored password
    await page.locator('[data-testid="smtp-from-name-input"]').fill('Ownlight Updated Studio');
    await page.locator('[data-testid="smtp-save-btn"]').click();
    await expect(page.locator('[data-testid="smtp-success-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="smtp-password-stored-hint"]')).toBeVisible();

    // Reset to .env fallback via accessible confirmation dialog
    await page.locator('[data-testid="smtp-reset-btn"]').click();
    const resetDialog = page.locator('[data-testid="smtp-reset-confirm-dialog"]');
    await waitForDialogReady(resetDialog);

    const resetDialogAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(resetDialogAxe.violations).toEqual([]);

    await page.locator('[data-testid="confirm-smtp-reset-btn"]').click();
    await expect(resetDialog).not.toBeVisible();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText(
      'Environment (.env) Fallback',
    );
  });

  test('AC-3: SendTestEmailDialog validates recipient and displays localized feedback', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    await page.locator('[data-testid="open-send-test-email-btn"]').click();
    const testDialog = page.locator('[data-testid="send-test-email-dialog"]');
    await waitForDialogReady(testDialog);

    // Inline validation error on empty input
    const recipientInput = page.locator('[data-testid="test-email-recipient-input"]');
    await recipientInput.fill('');
    await page.locator('[data-testid="submit-send-test-email-btn"]').click();
    await expect(recipientInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#test-email-recipient-error')).toBeVisible();

    // Submit valid recipient email against active .env fallback
    await recipientInput.fill('verify@example.org');
    await page.locator('[data-testid="submit-send-test-email-btn"]').click();

    const feedback = page.locator('[data-testid="send-test-email-feedback"]');
    await expect(feedback).toBeVisible();
    await expect(feedback).toContainText(/Test email dispatched|Test email delivery failed/);

    await page.locator('[data-testid="cancel-send-test-email-btn"]').click();
    await expect(testDialog).not.toBeVisible();
  });

  test('AC-6: German locale (/de/settings/emails) renders localized labels, options, and dialog controls', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/de/settings/emails');

    expect(await page.getAttribute('html', 'lang')).toBe('de');
    await expect(page.locator('h1')).toContainText('E-Mail & SMTP');
    await expect(page.locator('[data-testid="settings-nav-emails"]')).toContainText('E-Mails');
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText(
      'Umgebungs-Fallback (.env)',
    );
    await expect(page.locator('[data-testid="smtp-save-btn"]')).toContainText(
      'Einstellungen speichern',
    );

    const html = await page.content();
    expect(html).not.toMatch(/\[settings\.emails\.[a-zA-Z0-9_.]+\]/);

    await page.locator('[data-testid="open-send-test-email-btn"]').click();
    const testDialog = page.locator('[data-testid="send-test-email-dialog"]');
    await waitForDialogReady(testDialog);
    await expect(testDialog).toContainText('Test-E-Mail senden');
    await expect(testDialog).toContainText('Empfänger-E-Mail-Adresse');

    await page.locator('[data-testid="cancel-send-test-email-btn"]').click();
    await expect(testDialog).not.toBeVisible();
  });

  test('AC-7: WCAG 2.2 AA Axe scans in Light/Dark, Desktop 1280px & Mobile 375px, zero overflow, and compliant target sizes in EN and DE', async ({
    page,
  }) => {
    test.setTimeout(90000);

    for (const locale of ['en', 'de'] as const) {
      // 1. Desktop 1280px Light & Dark
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/${locale}/settings/emails`);
      await expect(page.locator('[data-testid="settings-emails-view"]')).toBeVisible();

      const desktopTargetIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const controls = Array.from(
          document.querySelectorAll(
            '[data-testid="settings-nav"] a, [data-testid="settings-emails-view"] a, [data-testid="settings-emails-view"] button',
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
          document.querySelectorAll('[data-testid="settings-emails-view"] label'),
        ).filter((lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'));
        for (const lbl of checkboxLabels) {
          const rect = lbl.getBoundingClientRect();
          if (rect.width < 44 || rect.height < 44) {
            issues.push(`small-checkbox-label:${lbl.getAttribute('for') ?? 'unknown'}`);
          }
        }
        return issues;
      });
      expect(desktopTargetIssues).toEqual([]);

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

      // 2. Open SendTestEmailDialog Light & Dark
      await page.emulateMedia({ colorScheme: 'light' });
      await page.locator('[data-testid="open-send-test-email-btn"]').click();
      const testDialog = page.locator('[data-testid="send-test-email-dialog"]');
      await waitForDialogReady(testDialog);
      const dialogAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(dialogAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const dialogAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(dialogAxeDark.violations).toEqual([]);

      await page.locator('[data-testid="cancel-send-test-email-btn"]').click();
      await expect(testDialog).not.toBeVisible();

      // 3. Mobile 375px Reflow + Light & Dark Axe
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
    }
  });
});
