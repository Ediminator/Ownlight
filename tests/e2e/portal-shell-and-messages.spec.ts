import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_PROJECT_SHOT_ID } from '../helpers/e2e-projects-helper';
import {
  E2E_EXPIRED_MAGIC_LINK_TOKEN,
  E2E_EXPIRED_PORTAL_TOKEN,
  E2E_SHOT_PORTAL_TOKEN,
  E2E_VALID_MAGIC_LINK_TOKEN,
} from '../helpers/e2e-portal-helper';

const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const WELCOME_EN = 'Welcome to Lichtwerk Studio! Review your shoot dates and message us anytime.';
const WELCOME_DE = 'Willkommen bei Lichtwerk Studio! Hier finden Sie alle Termine und Nachrichten.';

async function expectZeroAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function expectLightAndDarkAxeClean(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
  await expectZeroAxeViolations(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  await expectZeroAxeViolations(page);

  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

async function assertInteractiveTargetsInContainer(container: Locator): Promise<void> {
  const issues = await container.evaluate((root) => {
    const violations: string[] = [];
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, a, select, input:not([type="checkbox"]):not([type="radio"]):not([aria-hidden="true"]), textarea, [role="tab"]',
      ),
    );
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.width < 24 || rect.height < 24) {
        const id = el.getAttribute('data-testid') ?? (el.id || el.textContent.trim());
        violations.push(
          `target<24px:${id}:${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
        );
      }
    }

    const choiceLabels = Array.from(root.querySelectorAll<HTMLLabelElement>('label')).filter(
      (lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'),
    );
    for (const lbl of choiceLabels) {
      const rect = lbl.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.width < 44 || rect.height < 44) {
        violations.push(
          `choice-label<44px:${lbl.getAttribute('for') ?? 'unknown'}:${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
        );
      }
    }
    return violations;
  });

  expect(issues).toEqual([]);
}

test.describe
  .serial('TASK-0113: Public Client Portal Shell, Overview, Messages & Magic-Link UI E2E', () => {
  const uniqueSuffix = String(Date.now());
  const isolatedClientName = `E2E Portal Client ${uniqueSuffix}`;
  const isolatedProjectTitle = `E2E Revocable Portal Shoot ${uniqueSuffix}`;

  let isolatedClientId = '';
  let isolatedProjectId = '';
  let isolatedPortalToken = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      // 1. Configure studio branding (logo + WCAG accent #1D4ED8 + EN/DE welcome copy)
      await page.goto('/en/settings/portal');
      await expect(page.locator('[data-testid="portal-branding-card"]')).toBeVisible();
      await page.locator('[data-testid="portal-logo-input"]').setInputFiles({
        name: 'studio-logo.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      await expect(page.locator('[data-testid="portal-logo-preview-img"]')).toBeVisible({
        timeout: 10000,
      });

      await page.locator('[data-testid="portal-accent-hex-input"]').fill('#1D4ED8');
      await page.locator('[data-testid="portal-welcome-en-input"]').fill(WELCOME_EN);
      await page.locator('[data-testid="portal-welcome-de-input"]').fill(WELCOME_DE);
      await page.locator('[data-testid="portal-branding-save-btn"]').click();
      await expect(page.locator('[data-testid="portal-branding-success-banner"]')).toBeVisible({
        timeout: 10000,
      });

      // 2. Send an owner portal message on E2E_PROJECT_SHOT_ID for unread cue & mark-read verification
      await page.goto(`/en/projects/${E2E_PROJECT_SHOT_ID}`);
      await page.locator('[data-testid="tab-portal"]').click();
      await expect(page.locator('[data-testid="portal-messages-panel"]')).toBeVisible();
      await page
        .locator('[data-testid="portal-message-textarea"]')
        .fill('Hello from studio! Please review your upcoming shoot time.');
      await page.locator('[data-testid="portal-message-submit-btn"]').click();
      await expect(page.locator('[data-testid="portal-messages-status"]')).toBeVisible({
        timeout: 10000,
      });

      // 3. Create isolated client + project + active portal link for rate-limit & revocation tests
      await page.goto('/en/clients/new');
      await page.fill('[data-testid="display-name-input"]', isolatedClientName);
      await page.fill('[data-testid="given-name-input"]', 'Mila');
      await page.fill('[data-testid="family-name-input"]', 'Krause');
      await page.fill('[data-testid="email-input"]', `mila-${uniqueSuffix}@example.org`);
      await page.click('[data-testid="submit-client-btn"]');
      await expect(page).toHaveURL(/\/en\/clients\/[0-9a-f-]{36}/, { timeout: 10000 });
      isolatedClientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(isolatedClientId).not.toBe('');

      await page.goto('/en/projects?view=list');
      await page.locator('[data-testid="new-project-btn"]').first().click();
      const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
      await waitForDialogReady(newProjectDialog);
      await page.locator('[data-testid="new-project-title-input"]').fill(isolatedProjectTitle);
      await page
        .locator('[data-testid="new-project-client-select"]')
        .selectOption(isolatedClientId);
      await page.locator('[data-testid="new-project-type-select"]').selectOption('portrait');
      await page.locator('[data-testid="new-project-submit-btn"]').click();
      await expect(page).toHaveURL(/\/en\/projects\/[0-9a-f-]{36}/, { timeout: 10000 });
      isolatedProjectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(isolatedProjectId).not.toBe('');

      await page.locator('[data-testid="tab-portal"]').click();
      await page.locator('[data-testid="portal-create-link-btn"]').click();
      const urlInput = page.locator('[data-testid="portal-link-url-input"]');
      await expect(urlInput).toBeVisible({ timeout: 10000 });
      const rawUrl = await urlInput.inputValue();
      isolatedPortalToken = /\/portal\/([A-Za-z0-9_-]+)$/.exec(rawUrl)?.[1] ?? '';
      expect(isolatedPortalToken).not.toBe('');
    } finally {
      await ownerContext.close();
    }
  });

  test.afterAll(async ({ browser }) => {
    test.setTimeout(90000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      // Restore studio portal branding defaults so other specs observe clean baseline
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

      if (isolatedProjectId) {
        await page.goto('/en/projects?view=list');
        page.once('dialog', (dialog) => void dialog.accept());
        const trigger = page.locator(
          `[data-testid="project-actions-trigger-${isolatedProjectId}"]`,
        );
        if (await isVisibleWithin(trigger, 2000)) {
          await trigger.click();
          const deleteBtn = page.locator(
            `[data-testid="project-action-delete-${isolatedProjectId}"]`,
          );
          await expect(deleteBtn).toBeVisible();
          await deleteBtn.click();
          await expect(
            page.locator(`[data-testid="project-table-row-${isolatedProjectId}"]`),
          ).not.toBeVisible({ timeout: 5000 });
        }
      }

      if (isolatedClientId) {
        await page.goto(`/en/clients/${isolatedClientId}`);
        const deleteClientBtn = page.locator('[data-testid="delete-client-btn"]');
        if (await isVisibleWithin(deleteClientBtn, 2000)) {
          await deleteClientBtn.click();
          const confirmBtn = page.locator('[data-testid="confirm-dialog-confirm-btn"]');
          if (await isVisibleWithin(confirmBtn, 2000)) {
            await confirmBtn.click();
            await expect(page).toHaveURL(/\/en\/clients$/, { timeout: 5000 });
          }
        }
      }
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-1 & AC-5: cookieless /en/portal/[token] and /de/portal/[token] emit zero Set-Cookie, noindex/no-store, branded shell, shoot.timezone dates, zero sidebar, and mobile/desktop Axe clean', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.113' },
    });

    try {
      for (const routePath of [
        `/en/portal/${E2E_SHOT_PORTAL_TOKEN}`,
        `/de/portal/${E2E_SHOT_PORTAL_TOKEN}`,
      ]) {
        const res = await clientContext.request.get(routePath);
        expect(res.status()).toBe(200);
        expect(res.headers()['set-cookie']).toBeUndefined();
        expect(res.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
        expect(res.headers()['cache-control']).toBe('no-store, max-age=0');
      }

      const clientPage = await clientContext.newPage();
      await clientPage.setViewportSize({ width: 1280, height: 800 });
      await clientPage.goto(`/en/portal/${E2E_SHOT_PORTAL_TOKEN}`);

      const shell = clientPage.locator('[data-testid="portal-shell"]');
      await expect(shell).toBeVisible();
      await expect(shell).toHaveAttribute('style', /--portal-accent:\s*#1D4ED8/i);
      await expect(clientPage.locator('[data-testid="portal-studio-logo"]')).toBeVisible();
      await expect(clientPage.locator('[data-testid="portal-overview-welcome"]')).toContainText(
        WELCOME_EN,
      );
      await expect(
        clientPage.locator('[data-testid="portal-shoot-tz-01920000-0000-7000-8000-000000000972"]'),
      ).toContainText('Europe/Berlin');
      await expect(
        clientPage.locator(
          '[data-testid="portal-shoot-time-01920000-0000-7000-8000-000000000972"]',
        ),
      ).toContainText(/16:00|4:00/);

      // Zero studio sidebar & zero empty Coming Soon E10/E12 tabs & zero Sign Out in token mode
      await expect(clientPage.locator('[data-testid="sidebar"]')).toHaveCount(0);
      await expect(clientPage.locator('[data-testid="portal-tab-gallery"]')).toHaveCount(0);
      await expect(clientPage.locator('[data-testid="portal-tab-invoices"]')).toHaveCount(0);
      await expect(clientPage.locator('[data-testid="portal-sign-out-btn"]')).toHaveCount(0);
      expect(await clientPage.evaluate(() => document.body.innerText)).not.toContain('Coming Soon');

      // Cookie-free check
      expect(await clientPage.evaluate(() => document.cookie)).toBe('');
      expect(await clientContext.cookies()).toEqual([]);

      await expectLightAndDarkAxeClean(clientPage);

      // Switch to German via header link and check 375px mobile reflow & targets
      await clientPage.setViewportSize({ width: 375, height: 812 });
      await clientPage.locator('[data-testid="portal-locale-link-de"]').click();
      await expect(clientPage).toHaveURL(new RegExp(`/de/portal/${E2E_SHOT_PORTAL_TOKEN}`));
      await expect(clientPage.locator('[data-testid="portal-overview-welcome"]')).toContainText(
        WELCOME_DE,
      );
      expect(await clientPage.evaluate(() => document.cookie)).toBe('');
      expect(await clientContext.cookies()).toEqual([]);

      await expectNoHorizontalOverflow(clientPage);
      await assertInteractiveTargetsInContainer(shell);
      await expectLightAndDarkAxeClean(clientPage);

      // I1-U01: Tabbing from active tab onto #portal-tabpanel-de preserves a visible focus indicator
      const activeTab = clientPage.locator('[data-testid="portal-tab-overview"]');
      await activeTab.focus();
      await clientPage.keyboard.press('Tab');
      const tabPanelFocusStyle = await clientPage.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const style = window.getComputedStyle(el);
        return {
          role: el.getAttribute('role'),
          boxShadow: style.boxShadow,
          outlineStyle: style.outlineStyle,
        };
      });
      expect(tabPanelFocusStyle?.role).toBe('tabpanel');
      expect(tabPanelFocusStyle?.boxShadow).not.toBe('none');
    } finally {
      await clientContext.close();
    }
  });

  test('AC-2 & AC-5: PortalMessagesView sends plain-text messages safely, marks owner messages read, rejects honeypot & >10/10m burst without persisting', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '198.51.100.113' },
    });

    try {
      const clientPage = await clientContext.newPage();
      let jsDialogTriggered = false;
      clientPage.on('dialog', async (dialog) => {
        jsDialogTriggered = true;
        await dialog.dismiss();
      });

      await clientPage.setViewportSize({ width: 375, height: 812 });
      await clientPage.goto(`/en/portal/${E2E_SHOT_PORTAL_TOKEN}`);
      await expect(clientPage.locator('[data-testid="portal-tab-badge-messages"]')).toContainText(
        '1',
      );

      await clientPage.locator('[data-testid="portal-tab-messages"]').click();
      const messagesView = clientPage.locator('[data-testid="portal-messages-view"]');
      await expect(messagesView).toBeVisible();
      await expect(messagesView).toContainText(
        'Hello from studio! Please review your upcoming shoot time.',
      );

      // Unread owner message badge clears after opening Messages tab
      await expect(clientPage.locator('[data-testid="portal-tab-badge-messages"]')).toHaveCount(0);

      // > 4,000 char validation disables submit and shows error alert directly below textarea (I1-U02)
      const textarea = clientPage.locator('[data-testid="portal-client-message-input"]');
      await textarea.fill('x'.repeat(4001));
      const msgError = clientPage.locator('[data-testid="portal-client-message-error"]');
      await expect(msgError).toBeVisible();
      await expect(msgError).toContainText('4,000');
      const [textareaBox, errorBox] = await Promise.all([
        textarea.boundingBox(),
        msgError.boundingBox(),
      ]);
      expect(textareaBox).not.toBeNull();
      expect(errorBox).not.toBeNull();
      if (textareaBox && errorBox) {
        expect(errorBox.y).toBeGreaterThanOrEqual(textareaBox.y + textareaBox.height - 1);
      }
      await expect(textarea).toHaveAttribute('aria-invalid', 'true');
      await expect(
        clientPage.locator('[data-testid="portal-client-message-submit-btn"]'),
      ).toBeDisabled();

      // Valid plain-text message containing <script> renders safely as literal text
      const xssPayload = 'Looking forward! <script>alert(1)</script> See you then.';
      await textarea.fill(xssPayload);
      await expect(
        clientPage.locator('[data-testid="portal-client-message-counter"]'),
      ).toContainText(`${String(xssPayload.length)} / 4,000`);
      await clientPage.locator('[data-testid="portal-client-message-submit-btn"]').click();
      await expect(clientPage.locator('[data-testid="portal-client-message-status"]')).toBeVisible({
        timeout: 10000,
      });
      await expect(messagesView).toContainText(xssPayload);
      expect(jsDialogTriggered).toBe(false);

      // Reload and verify persistence
      await clientPage.reload();
      await clientPage.locator('[data-testid="portal-tab-messages"]').click();
      await expect(messagesView).toContainText(xssPayload);
      expect(jsDialogTriggered).toBe(false);

      // Mobile 375px + Light/Dark Axe on Messages view
      await expectNoHorizontalOverflow(clientPage);
      await assertInteractiveTargetsInContainer(clientPage.locator('[data-testid="portal-shell"]'));
      await expectLightAndDarkAxeClean(clientPage);

      // Honeypot rejection: fill off-screen honeypot and submit
      await textarea.fill('Spam bot message should never persist');
      await clientPage
        .locator('[data-testid="portal-client-message-honeypot"]')
        .fill('http://bot.example', { force: true });
      await clientPage.locator('[data-testid="portal-client-message-submit-btn"]').click();
      await expect(clientPage.locator('[data-testid="portal-client-message-error"]')).toBeVisible({
        timeout: 10000,
      });
      await clientPage.reload();
      await clientPage.locator('[data-testid="portal-tab-messages"]').click();
      await expect(messagesView).not.toContainText('Spam bot message should never persist');
    } finally {
      await clientContext.close();
    }

    // Burst rate-limit >10/10m test using distinct RFC 5737 /24 IP header on isolated portal token
    const burstContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.114' },
    });
    try {
      const burstPage = await burstContext.newPage();
      await burstPage.goto(`/en/portal/${isolatedPortalToken}`);
      await burstPage.locator('[data-testid="portal-tab-messages"]').click();

      for (let i = 1; i <= 10; i += 1) {
        await burstPage
          .locator('[data-testid="portal-client-message-input"]')
          .fill(`Burst message ${String(i)}`);
        await burstPage.locator('[data-testid="portal-client-message-submit-btn"]').click();
        await expect(
          burstPage.locator('[data-testid="portal-client-messages-list"]'),
        ).toContainText(`Burst message ${String(i)}`, { timeout: 10000 });
      }

      // 11th message triggers 429 RATE_LIMITED error without persisting
      await burstPage
        .locator('[data-testid="portal-client-message-input"]')
        .fill('Burst message 11 rejected');
      await burstPage.locator('[data-testid="portal-client-message-submit-btn"]').click();
      await expect(burstPage.locator('[data-testid="portal-client-message-error"]')).toBeVisible({
        timeout: 10000,
      });
      await burstPage.reload();
      await burstPage.locator('[data-testid="portal-tab-messages"]').click();
      await expect(
        burstPage.locator('[data-testid="portal-client-messages-list"]'),
      ).not.toContainText('Burst message 11 rejected');
    } finally {
      await burstContext.close();
    }
  });

  test('AC-3 & AC-5: /portal/access anti-enumeration, prefetch-safe /portal/access/[token] GET vs POST, HttpOnly session cookie on /portal/session, and Sign Out revocation', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.113' },
    });

    try {
      const page = await clientContext.newPage();
      await page.setViewportSize({ width: 375, height: 812 });

      // 1. /en/portal/access anti-enumeration check (valid vs non-existent email)
      await page.goto('/en/portal/access');
      await expect(page.locator('[data-testid="portal-magic-link-form"]')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await assertInteractiveTargetsInContainer(
        page.locator('[data-testid="portal-access-container"]'),
      );
      await expectLightAndDarkAxeClean(page);

      await page
        .locator('[data-testid="portal-magic-link-email-input"]')
        .fill('nonexistent-client@example.org');
      await page.locator('[data-testid="portal-magic-link-submit-btn"]').click();
      await expect(page.locator('[data-testid="portal-magic-link-confirmation"]')).toBeVisible({
        timeout: 10000,
      });
      const confirmTextNonExistent = await page
        .locator('[data-testid="portal-magic-link-confirmation"]')
        .innerText();

      await page.locator('[data-testid="portal-magic-link-reset-btn"]').click();
      await page
        .locator('[data-testid="portal-magic-link-email-input"]')
        .fill(`mila-${uniqueSuffix}@example.org`);
      await page.locator('[data-testid="portal-magic-link-submit-btn"]').click();
      await expect(page.locator('[data-testid="portal-magic-link-confirmation"]')).toBeVisible({
        timeout: 10000,
      });
      const confirmTextValid = await page
        .locator('[data-testid="portal-magic-link-confirmation"]')
        .innerText();
      expect(confirmTextValid).toBe(confirmTextNonExistent);

      // 2. Expired magic-link token shows recovery card
      await page.goto(`/en/portal/access/${E2E_EXPIRED_MAGIC_LINK_TOKEN}`);
      await expect(page.locator('[data-testid="portal-magic-link-invalid"]')).toBeVisible();
      await expect(page.locator('[data-testid="portal-magic-link-retry-link"]')).toHaveAttribute(
        'href',
        '/en/portal/access',
      );

      // 3. Prefetch-safe GET /portal/access/[token]: visiting twice does NOT consume token
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/en/portal/access/${E2E_VALID_MAGIC_LINK_TOKEN}`);
      await expect(page.locator('[data-testid="portal-magic-link-continue-btn"]')).toBeVisible();
      await page.reload();
      await expect(page.locator('[data-testid="portal-magic-link-continue-btn"]')).toBeVisible();
      await expectLightAndDarkAxeClean(page);

      // I1-V01: Switching locale on /portal/access/[token] to DE preserves /de/portal/session after POST
      await page.locator('[data-testid="portal-access-locale-de"]').click();
      await expect(page).toHaveURL(new RegExp(`/de/portal/access/${E2E_VALID_MAGIC_LINK_TOKEN}`));

      // 4. Explicit POST ("Continue to Portal") mints HttpOnly cookie & loads /de/portal/session
      await page.locator('[data-testid="portal-magic-link-continue-btn"]').click();
      await expect(page).toHaveURL(/\/de\/portal\/session/, { timeout: 10000 });
      await expect(page.locator('[data-testid="portal-shell"]')).toHaveAttribute(
        'data-access-mode',
        'session',
      );
      await expect(page.locator('[data-testid="portal-sign-out-btn"]')).toBeVisible();

      const cookies = await clientContext.cookies();
      const portalCookie = cookies.find(
        (c) => c.name === 'ownlight_portal' || c.name === '__Host-ownlight_portal',
      );
      expect(portalCookie).toBeDefined();
      expect(portalCookie?.httpOnly).toBe(true);
      expect(portalCookie?.sameSite).toBe('Lax');

      await expectLightAndDarkAxeClean(page);
      await page.setViewportSize({ width: 375, height: 812 });
      await expectNoHorizontalOverflow(page);
      await assertInteractiveTargetsInContainer(page.locator('[data-testid="portal-shell"]'));

      // 5. Re-visiting consumed magic-link token now renders consumed/invalid card
      await page.goto(`/en/portal/access/${E2E_VALID_MAGIC_LINK_TOKEN}`);
      await expect(page.locator('[data-testid="portal-magic-link-invalid"]')).toBeVisible();

      // 6. Sign Out revokes session & redirects to /portal/access; visiting /portal/session redirects away
      await page.goto('/en/portal/session');
      await expect(page.locator('[data-testid="portal-sign-out-btn"]')).toBeVisible();
      await page.locator('[data-testid="portal-sign-out-btn"]').click();
      await expect(page).toHaveURL(/\/en\/portal\/access/, { timeout: 10000 });

      await page.goto('/en/portal/session');
      await expect(page).toHaveURL(/\/en\/portal\/access/, { timeout: 10000 });
    } finally {
      await clientContext.close();
    }
  });

  test('AC-4: revoked and expired /portal/[token] render localized unavailable screens without leaking PII and link to /portal/access', async ({
    browser,
    page,
  }) => {
    test.setTimeout(90000);

    // Owner revokes isolated project's portal link
    await page.goto(`/en/projects/${isolatedProjectId}`);
    await page.locator('[data-testid="tab-portal"]').click();
    await page.locator('[data-testid="portal-revoke-link-btn"]').click();
    const revokeDialog = page.locator('[data-testid="portal-revoke-dialog"]');
    await waitForDialogReady(revokeDialog);
    await page.locator('[data-testid="portal-revoke-confirm-btn"]').click();
    await expect(revokeDialog).not.toBeVisible({ timeout: 10000 });

    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.214' },
    });

    try {
      const clientPage = await clientContext.newPage();

      // Revoked token in DE
      await clientPage.goto(`/de/portal/${isolatedPortalToken}`);
      const revokedCard = clientPage.locator('[data-testid="portal-unavailable"]');
      await expect(revokedCard).toBeVisible();
      await expect(revokedCard).toHaveAttribute('data-reason', 'revoked');
      await expect(
        clientPage.locator('[data-testid="portal-unavailable-access-link"]'),
      ).toHaveAttribute('href', '/de/portal/access');
      const revokedText = await clientPage.evaluate(() => document.body.innerText);
      expect(revokedText).not.toContain(isolatedProjectTitle);
      expect(revokedText).not.toContain(isolatedClientName);
      await expectLightAndDarkAxeClean(clientPage);

      // Expired token in EN
      await clientPage.goto(`/en/portal/${E2E_EXPIRED_PORTAL_TOKEN}`);
      const expiredCard = clientPage.locator('[data-testid="portal-unavailable"]');
      await expect(expiredCard).toBeVisible();
      await expect(expiredCard).toHaveAttribute('data-reason', 'expired');
      await expect(
        clientPage.locator('[data-testid="portal-unavailable-access-link"]'),
      ).toHaveAttribute('href', '/en/portal/access');
      const expiredText = await clientPage.evaluate(() => document.body.innerText);
      expect(expiredText).not.toContain('Sophie & Noah Wedding');
    } finally {
      await clientContext.close();
    }
  });
});
