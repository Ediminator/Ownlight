import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_PROJECT_DELIVERED_ID } from '../helpers/e2e-projects-helper';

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
        'button, a, select, input:not([type="checkbox"]):not([type="radio"]), textarea, [role="tab"]',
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

async function assertDialogBoundsAndNoOverflow(dialog: Locator): Promise<void> {
  const hasOverflow = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(hasOverflow).toBe(false);

  const [dialogBox, titleBox, closeBox] = await Promise.all([
    dialog.boundingBox(),
    dialog.locator('h2').boundingBox(),
    dialog.locator('button:has(svg.lucide-x)').boundingBox(),
  ]);
  expect(dialogBox).not.toBeNull();
  expect(titleBox).not.toBeNull();
  expect(closeBox).not.toBeNull();
  if (dialogBox && titleBox && closeBox) {
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(closeBox.x);
    const footerButtons = dialog
      .locator('button')
      .filter({ hasNot: dialog.page().locator('svg.lucide-x') });
    const count = await footerButtons.count();
    for (let i = 0; i < count; i += 1) {
      const btnBox = await footerButtons.nth(i).boundingBox();
      expect(btnBox).not.toBeNull();
      if (btnBox) {
        expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 0.5);
      }
    }
  }
}

test.describe
  .serial('TASK-0112: Project Detail Portal Tab, Messaging & ClientTimeline E9 UI', () => {
  let isolatedClientId = '';
  let isolatedProjectId = '';
  let seededClientId = '';

  const uniqueSuffix = String(Date.now());
  const clientName = `Portal Test Client ${uniqueSuffix}`;
  const projectTitle = `Portal Wedding ${uniqueSuffix}`;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(90000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      // 1. Resolve clientId for seeded E2E_PROJECT_DELIVERED_ID
      await page.goto(`/en/projects/${E2E_PROJECT_DELIVERED_ID}`);
      const clientLinkHref = await page
        .locator('[data-testid="project-client-link"]')
        .getAttribute('href');
      seededClientId = /\/clients\/([0-9a-f-]{36})/.exec(clientLinkHref ?? '')?.[1] ?? '';
      expect(seededClientId).not.toBe('');

      // 2. Create isolated client for full link lifecycle (not_created -> active -> rotated -> revoked)
      await page.goto('/en/clients/new');
      await page.fill('[data-testid="display-name-input"]', clientName);
      await page.fill('[data-testid="given-name-input"]', 'Lena');
      await page.fill('[data-testid="family-name-input"]', 'Hoffmann');
      await page.fill('[data-testid="email-input"]', `lena-${uniqueSuffix}@example.org`);
      await page.click('[data-testid="submit-client-btn"]');
      await expect(page).toHaveURL(/\/en\/clients\/[0-9a-f-]{36}/, { timeout: 10000 });
      isolatedClientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(isolatedClientId).not.toBe('');

      // 3. Create isolated project
      await page.goto('/en/projects?view=list');
      await page.locator('[data-testid="new-project-btn"]').first().click();
      const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
      await waitForDialogReady(newProjectDialog);
      await page.locator('[data-testid="new-project-title-input"]').fill(projectTitle);
      await page
        .locator('[data-testid="new-project-client-select"]')
        .selectOption(isolatedClientId);
      await page.locator('[data-testid="new-project-type-select"]').selectOption('wedding');
      await page.locator('[data-testid="new-project-submit-btn"]').click();
      await expect(page).toHaveURL(/\/en\/projects\/[0-9a-f-]{36}/, { timeout: 10000 });
      isolatedProjectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(isolatedProjectId).not.toBe('');
    } finally {
      await ownerContext.close();
    }
  });

  test.afterAll(async ({ browser }) => {
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();
    try {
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

  test('AC-5: unauthenticated requests to /en/projects/[id] and /de/clients/[clientId] redirect to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();
    try {
      await unauthPage.goto(`/en/projects/${isolatedProjectId}`);
      await expect(unauthPage).toHaveURL(
        new RegExp(`/en/sign-in\\?callbackUrl=%2Fen%2Fprojects%2F${isolatedProjectId}`),
      );

      await unauthPage.goto(`/de/clients/${seededClientId}`);
      await expect(unauthPage).toHaveURL(
        new RegExp(`/de\\/sign-in\\?callbackUrl=%2Fde%2Fclients%2F${seededClientId}`),
      );
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1, AC-2, AC-6: PortalLinkManagerCard create, copy, send invite, toggle magic link, expiry, rotate & revoke dialogs with Light/Dark Axe + 375px checks', async ({
    browser,
  }) => {
    test.setTimeout(120000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ownerContext.newPage();

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/en/projects/${isolatedProjectId}`);

      const portalTab = page.locator('[data-testid="tab-portal"]');
      await expect(portalTab).toBeVisible();
      await portalTab.click();

      const managerCard = page.locator('[data-testid="portal-link-manager-card"]');
      await expect(managerCard).toBeVisible();
      await expect(page.locator('[data-testid="portal-link-status-badge"]')).toHaveAttribute(
        'data-status',
        'not_created',
      );

      // Create Portal Link
      await page.locator('[data-testid="portal-create-link-btn"]').click();
      const urlInput = page.locator('[data-testid="portal-link-url-input"]');
      await expect(urlInput).toBeVisible({ timeout: 10000 });
      const initialUrl = await urlInput.inputValue();
      expect(initialUrl).toMatch(/\/portal\/[A-Za-z0-9_-]+$/);
      await expect(page.locator('[data-testid="portal-link-status-badge"]')).toHaveAttribute(
        'data-status',
        'active',
      );
      await expect(page.locator('[data-testid="portal-last-accessed-at"]')).toContainText('Never');
      await expect(page.locator('[data-testid="portal-last-invited-at"]')).toContainText('Never');

      // Copy Link -> clipboard & live region
      await page.locator('[data-testid="portal-copy-link-btn"]').click();
      await expect(page.locator('[data-testid="portal-link-status-message"]')).toContainText(
        'copied',
      );
      const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
      expect(clipboardText).toBe(initialUrl);

      // Send Invite Email -> updates last_invited_at
      await page.locator('[data-testid="portal-send-invite-btn"]').click();
      await expect(page.locator('[data-testid="portal-link-status-message"]')).toContainText(
        'queued',
      );
      await expect(page.locator('[data-testid="portal-last-invited-at"]')).not.toContainText(
        'Never',
      );

      // Toggle magic_link_enabled & update expiry
      const magicCheckbox = page.locator('[data-testid="portal-magic-link-checkbox"]');
      await expect(magicCheckbox).toBeChecked();
      await magicCheckbox.uncheck();
      await expect(page.locator('[data-testid="portal-link-status-message"]')).toContainText(
        'updated',
      );
      await expect(magicCheckbox).not.toBeChecked();

      await page.locator('[data-testid="portal-expiry-select"]').selectOption('30');
      await expect(page.locator('[data-testid="portal-expires-at"]')).not.toContainText(
        'No expiration',
      );

      // Open Rotate Link Radix dialog -> waitForDialogReady -> Light/Dark Axe + bounds -> Confirm
      await page.locator('[data-testid="portal-rotate-link-btn"]').click();
      const rotateDialog = page.locator('[data-testid="portal-rotate-dialog"]');
      await waitForDialogReady(rotateDialog);
      await assertDialogBoundsAndNoOverflow(rotateDialog);
      await expectLightAndDarkAxeClean(page);
      await page.locator('[data-testid="portal-rotate-confirm-btn"]').click();
      await expect(rotateDialog).not.toBeVisible({ timeout: 10000 });

      const rotatedUrl = await urlInput.inputValue();
      expect(rotatedUrl).toMatch(/\/portal\/[A-Za-z0-9_-]+$/);
      expect(rotatedUrl).not.toBe(initialUrl);

      // Check DE locale + 375px mobile reflow + open Revoke dialog bounds/Axe
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(`/de/projects/${isolatedProjectId}`);
      await page.locator('[data-testid="tab-portal"]').click();
      await expect(page.locator('[data-testid="portal-link-manager-card"]')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await assertInteractiveTargetsInContainer(
        page.locator('[data-testid="project-detail-view"]'),
      );
      await expectLightAndDarkAxeClean(page);

      // Open Revoke Link Radix dialog in DE on mobile -> waitForDialogReady -> Axe + bounds -> Confirm
      await page.locator('[data-testid="portal-revoke-link-btn"]').click();
      const revokeDialog = page.locator('[data-testid="portal-revoke-dialog"]');
      await waitForDialogReady(revokeDialog);
      await assertDialogBoundsAndNoOverflow(revokeDialog);
      await expectLightAndDarkAxeClean(page);
      await page.locator('[data-testid="portal-revoke-confirm-btn"]').click();
      await expect(revokeDialog).not.toBeVisible({ timeout: 10000 });

      // Revoked status clears copyable URL across reload
      await expect(page.locator('[data-testid="portal-link-status-badge"]')).toHaveAttribute(
        'data-status',
        'revoked',
      );
      await expect(page.locator('[data-testid="portal-link-url-input"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="portal-link-unavailable-notice"]')).toBeVisible();

      await page.reload();
      await page.locator('[data-testid="tab-portal"]').click();
      await expect(page.locator('[data-testid="portal-link-status-badge"]')).toHaveAttribute(
        'data-status',
        'revoked',
      );
      await expect(page.locator('[data-testid="portal-link-url-input"]')).toHaveCount(0);

      // Verify portal.access_sent & portal.link_revoked appear on isolated client's timeline
      await page.goto(`/en/clients/${isolatedClientId}`);
      await expect(page.locator('[data-event-type="portal.access_sent"]').first()).toBeVisible();
      await expect(page.locator('[data-event-type="portal.link_revoked"]').first()).toBeVisible();
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-3, AC-4, AC-6: PortalMessagesPanel unread badge, Mark as read, plain-text XSS safety, >4000 validation, and ClientTimeline E9 events in EN/DE with Light/Dark Axe', async ({
    page,
  }) => {
    test.setTimeout(120000);
    let jsDialogTriggered = false;
    page.on('dialog', async (dialog) => {
      jsDialogTriggered = true;
      await dialog.dismiss();
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/en/projects/${E2E_PROJECT_DELIVERED_ID}`);

    // Unread count badge on Portal tab
    const portalTab = page.locator('[data-testid="tab-portal"]');
    await expect(portalTab).toBeVisible();
    const tabBadge = page.locator('[data-testid="tab-portal-unread-badge"]');
    await expect(tabBadge).toContainText('2');

    await portalTab.click();
    const messagesPanel = page.locator('[data-testid="portal-messages-panel"]');
    await expect(messagesPanel).toBeVisible();
    await expect(page.locator('[data-testid="portal-messages-unread-badge"]')).toContainText(
      '2 unread',
    );

    // Seeded client message containing <script>alert(1)</script> renders literally as plain text
    await expect(messagesPanel).toContainText('<script>alert(1)</script>');
    expect(jsDialogTriggered).toBe(false);

    // Mark as read updates read_by_owner_at and clears unread badges across reload
    await page.locator('[data-testid="portal-mark-read-btn"]').click();
    await expect(page.locator('[data-testid="portal-messages-status"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="portal-messages-unread-badge"]')).toHaveCount(0);
    await expect(tabBadge).toHaveCount(0);

    await page.reload();
    await expect(page.locator('[data-testid="tab-portal-unread-badge"]')).toHaveCount(0);
    await page.locator('[data-testid="tab-portal"]').click();

    // >4,000 chars validation
    const textarea = page.locator('[data-testid="portal-message-textarea"]');
    await textarea.fill('a'.repeat(4001));
    await expect(page.locator('[data-testid="portal-message-error"]')).toBeVisible();
    await expect(textarea).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[data-testid="portal-message-submit-btn"]')).toBeDisabled();

    // Send plain-text owner reply containing <script>alert(1)</script>
    const safeReply = 'Reply confirmed: <script>alert(1)</script> see you at 18:00.';
    await textarea.fill(safeReply);
    await expect(page.locator('[data-testid="portal-message-counter"]')).toContainText(
      `${String(safeReply.length)} / 4,000`,
    );
    await page.locator('[data-testid="portal-message-submit-btn"]').click();
    await expect(page.locator('[data-testid="portal-messages-status"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(messagesPanel).toContainText(safeReply);
    expect(jsDialogTriggered).toBe(false);

    // Light + Dark Axe on Portal tab (EN desktop)
    await expectLightAndDarkAxeClean(page);

    // ClientTimeline E9 events in EN and DE + 375px mobile checks + Light/Dark Axe
    for (const locale of ['en', 'de'] as const) {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(`/${locale}/clients/${seededClientId}`);
      const timelineSection = page.locator('[data-testid="client-timeline-section"]');
      await expect(timelineSection).toBeVisible();

      for (const eventType of [
        'portal.access_sent',
        'portal.link_revoked',
        'portal.message_received',
        'portal.message_sent',
      ]) {
        const row = page.locator(`[data-event-type="${eventType}"]`).first();
        await expect(row).toBeVisible();
        await expect(row.locator('[aria-hidden="true"]').first()).toBeAttached();
        const text = (await row.innerText()).trim();
        expect(text.length).toBeGreaterThan(0);
      }

      await expectNoHorizontalOverflow(page);
      await assertInteractiveTargetsInContainer(timelineSection);
      await expectLightAndDarkAxeClean(page);
    }
  });
});
