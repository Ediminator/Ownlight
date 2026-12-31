import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { STARTER_WORKFLOW_AUTOMATIONS } from '../../src/server/db/seeds/automations';
import {
  E2E_PROJECT_INQUIRY_1_ID,
  E2E_STAGE_BOOKED_ID,
  E2E_STAGE_DELIVERED_ID,
  E2E_STAGE_INQUIRY_ID,
} from '../helpers/e2e-projects-helper';

const E2E_CREATED_RULE_NAME = 'E2E Pre-Shoot Prep Flow';
const E2E_EDITED_RULE_NAME = 'E2E Pre-Shoot Prep Flow Updated';
const E2E_CYCLE_HELPER_NAME = 'E2E Cycle Bridge A to B';
const E2E_CYCLE_REVERSE_NAME = 'E2E Cycle Bridge B to A';
const E2E_SHOOT_TITLE = 'E2E Automation Trigger Shoot';

async function assertConfirmationDialogGeometry(
  dialog: import('@playwright/test').Locator,
): Promise<void> {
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

async function deleteRuleByNameIfPresent(
  page: import('@playwright/test').Page,
  ruleName: string,
): Promise<void> {
  const cards = page.locator('[data-testid^="automation-card-"]', { hasText: ruleName });
  const count = await cards.count();
  for (let i = 0; i < count; i += 1) {
    const card = cards.first();
    const testId = await card.getAttribute('data-testid');
    if (!testId) continue;
    const ruleId = testId.replace('automation-card-', '');
    const deleteBtn = page.locator(`[data-testid="delete-automation-${ruleId}"]`);
    if (await isVisibleWithin(deleteBtn, 1500)) {
      await deleteBtn.click();
      const dialog = page.locator('[data-testid="automation-delete-dialog"]');
      await waitForDialogReady(dialog);
      await page.locator('[data-testid="confirm-delete-automation-btn"]').click();
      await expect(dialog).not.toBeVisible();
    }
  }
}

test.describe('TASK-0103: Workflow Automations Workspace & Rule Modal E2E', () => {
  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await context.newPage();
    try {
      await page.goto('/en/automations');
      await expect(page.locator('[data-testid="automations-list-section"]')).toBeVisible();

      for (const name of [
        E2E_CREATED_RULE_NAME,
        E2E_EDITED_RULE_NAME,
        E2E_CYCLE_HELPER_NAME,
        E2E_CYCLE_REVERSE_NAME,
      ]) {
        await deleteRuleByNameIfPresent(page, name);
      }

      // Clean up E2E shoot added during AC-5
      await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}`);
      const shootCard = page.locator('[data-testid^="shoot-card-"]', {
        hasText: E2E_SHOOT_TITLE,
      });
      if (await isVisibleWithin(shootCard.first(), 1500)) {
        const testId = await shootCard.first().getAttribute('data-testid');
        if (testId) {
          const shootId = testId.replace('shoot-card-', '');
          await page.locator(`[data-testid="delete-shoot-btn-${shootId}"]`).click();
          const deleteDialog = page.locator('[data-testid="delete-shoot-dialog"]');
          await waitForDialogReady(deleteDialog);
          await page.locator('[data-testid="delete-shoot-confirm-btn"]').click();
          await expect(deleteDialog).not.toBeVisible();
        }
      }
    } finally {
      await context.close();
    }
  });

  test('AC-6: unauthenticated requests to /en/automations and /de/automations redirect to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();

    try {
      await unauthPage.goto('/en/automations');
      await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fautomations/);
      expect(await unauthPage.content()).not.toContain('data-testid="automations-list-section"');

      await unauthPage.goto('/de/automations');
      await expect(unauthPage).toHaveURL(/\/de\/sign-in\?callbackUrl=%2Fde%2Fautomations/);
      expect(await unauthPage.content()).not.toContain('data-testid="automations-list-section"');
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1, AC-2: sidebar promotes Automations between Calendar and Settings, and /automations renders all 5 seeded paused rules with no-store header', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/en');

    const navLabels = await page.locator('aside nav a span').allInnerTexts();
    const calIdx = navLabels.indexOf('Calendar');
    const autoIdx = navLabels.indexOf('Automations');
    const setIdx = navLabels.indexOf('Settings');
    expect(calIdx).toBeGreaterThan(-1);
    expect(autoIdx).toBe(calIdx + 1);
    expect(setIdx).toBe(autoIdx + 1);

    const automationsNavLink = page.locator('aside nav a[href="/en/automations"]');
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/en/automations') &&
          res.request().method() === 'GET' &&
          res.status() === 200,
      ),
      automationsNavLink.click(),
    ]);

    const cacheControl = response.headers()['cache-control'] ?? '';
    expect(cacheControl).toContain('no-store');

    await expect(page).toHaveURL(/\/en\/automations/);
    await expect(page.locator('[data-testid="automations-list-section"]')).toBeVisible();

    for (const seed of STARTER_WORKFLOW_AUTOMATIONS) {
      await expect(page.locator(`[data-testid="automation-card-${seed.id}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="automation-status-${seed.id}"]`)).toContainText(
        'Paused',
      );
      await expect(
        page.locator(`[data-testid="automation-trigger-badge-${seed.id}"]`),
      ).toBeVisible();
      await expect(
        page.locator(`[data-testid="automation-actions-summary-${seed.id}"]`),
      ).toBeVisible();
      await expect(
        page.locator(`[data-testid="automation-pending-count-${seed.id}"]`),
      ).toContainText('0 pending');
      await expect(page.locator(`[data-testid="toggle-automation-${seed.id}"]`)).toContainText(
        'Enable',
      );
      await expect(
        page.locator(`[data-testid="cancel-pending-automation-${seed.id}"]`),
      ).toBeVisible();
      await expect(page.locator(`[data-testid="edit-automation-${seed.id}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="delete-automation-${seed.id}"]`)).toBeVisible();
    }
  });

  test('AC-3: creates and edits a rule across trigger types and ordered actions with persistence', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/automations');

    await page.locator('[data-testid="create-automation-btn"]').click();
    const modal = page.locator('[data-testid="automation-rule-modal"]');
    await waitForDialogReady(modal);

    await page.locator('[data-testid="automation-name-input"]').fill(E2E_CREATED_RULE_NAME);
    await page
      .locator('[data-testid="automation-description-input"]')
      .fill('Sends reminder and creates prep task.');
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();

    // Inspect document_signed A3 note and questionnaire_completed selector before choosing days_before_shoot
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('document_signed');
    await expect(page.locator('[data-testid="automation-document-signed-note"]')).toContainText(
      "status === 'signed'",
    );
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('questionnaire_completed');
    await expect(
      page.locator('[data-testid="automation-questionnaire-template-select"]'),
    ).toBeVisible();

    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('days_before_shoot');
    await page.locator('[data-testid="automation-offset-days-input"]').fill('5');
    await page.locator('[data-testid="automation-send-time-input"]').fill('08:30');
    await expect(
      page.locator('[data-testid="automation-primary-shoot-only-checkbox"]'),
    ).toBeChecked();
    await expect(modal).toContainText('shoot.timezone');

    // Add second action (create_task) and move it above the first action
    await page.locator('[data-testid="automation-add-action-btn"]').click();
    await page.locator('[data-testid="automation-action-type-1"]').selectOption('create_task');
    await page
      .locator('[data-testid="automation-action-task-title-1"]')
      .fill('Confirm lighting gear');
    await page.locator('[data-testid="automation-action-move-up-1"]').click();
    await expect(page.locator('[data-testid="automation-action-type-0"]')).toHaveValue(
      'create_task',
    );
    await expect(page.locator('[data-testid="automation-action-task-title-0"]')).toHaveValue(
      'Confirm lighting gear',
    );

    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(modal).not.toBeVisible();

    const createdCard = page.locator('[data-testid^="automation-card-"]', {
      hasText: E2E_CREATED_RULE_NAME,
    });
    await expect(createdCard).toBeVisible();
    await expect(createdCard).toContainText('Active');
    await expect(createdCard).toContainText('5 day(s) before shoot');
    await expect(createdCard).toContainText('2 actions');

    // Reload and edit the created rule
    await page.reload();
    await expect(createdCard).toBeVisible();
    const cardTestId = await createdCard.getAttribute('data-testid');
    const createdId = (cardTestId ?? '').replace('automation-card-', '');

    await page.locator(`[data-testid="edit-automation-${createdId}"]`).click();
    await waitForDialogReady(modal);
    await page.locator('[data-testid="automation-name-input"]').fill(E2E_EDITED_RULE_NAME);
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(modal).not.toBeVisible();

    await expect(page.locator(`[data-testid="automation-name-${createdId}"]`)).toContainText(
      E2E_EDITED_RULE_NAME,
    );
  });

  test('AC-4: rejects self-loop and multi-rule stage cycle with CYCLE_DETECTED role=alert banner while preserving inputs', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/automations');

    // 1. Self-loop: Booked -> Booked
    await page.locator('[data-testid="create-automation-btn"]').click();
    const modal = page.locator('[data-testid="automation-rule-modal"]');
    await waitForDialogReady(modal);

    await page.locator('[data-testid="automation-name-input"]').fill('Self Loop Rule');
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page.locator('[data-testid="automation-action-type-0"]').selectOption('move_stage');
    await page
      .locator('[data-testid="automation-action-target-stage-0"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();

    // I1-U02: Scroll down to the Save button so the top of the modal is above the fold before submitting
    const saveBtn = page.locator('[data-testid="save-automation-modal-btn"]');
    await saveBtn.scrollIntoViewIfNeeded();
    await modal.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    await saveBtn.click();
    const errorBanner = page.locator('[data-testid="automation-modal-error-banner"]');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toHaveAttribute('role', 'alert');
    await expect(errorBanner).toContainText('Cycle detected');

    // I1-U02: Verify errorBanner was scrolled into the visible modal viewport without manual scroll
    const [modalBox, bannerBox] = await Promise.all([
      modal.boundingBox(),
      errorBanner.boundingBox(),
    ]);
    expect(modalBox).not.toBeNull();
    expect(bannerBox).not.toBeNull();
    if (modalBox && bannerBox) {
      expect(bannerBox.y).toBeGreaterThanOrEqual(modalBox.y);
      expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(modalBox.y + modalBox.height);
    }

    // User inputs preserved
    await expect(page.locator('[data-testid="automation-name-input"]')).toHaveValue(
      'Self Loop Rule',
    );
    await page.locator('[data-testid="cancel-automation-modal-btn"]').click();
    await expect(modal).not.toBeVisible();

    // 2. Multi-rule cycle: Create enabled Inquiry -> Delivered, then attempt Delivered -> Inquiry
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(modal);
    await page.locator('[data-testid="automation-name-input"]').fill(E2E_CYCLE_HELPER_NAME);
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_INQUIRY_ID);
    await page.locator('[data-testid="automation-action-type-0"]').selectOption('move_stage');
    await page
      .locator('[data-testid="automation-action-target-stage-0"]')
      .selectOption(E2E_STAGE_DELIVERED_ID);
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(modal).not.toBeVisible();

    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(modal);
    await page.locator('[data-testid="automation-name-input"]').fill(E2E_CYCLE_REVERSE_NAME);
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_DELIVERED_ID);
    await page.locator('[data-testid="automation-action-type-0"]').selectOption('move_stage');
    await page
      .locator('[data-testid="automation-action-target-stage-0"]')
      .selectOption(E2E_STAGE_INQUIRY_ID);
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page.locator('[data-testid="save-automation-modal-btn"]').click();

    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText('Cycle detected');
    await expect(page.locator('[data-testid="automation-name-input"]')).toHaveValue(
      E2E_CYCLE_REVERSE_NAME,
    );
    await page.locator('[data-testid="cancel-automation-modal-btn"]').click();
    await expect(modal).not.toBeVisible();
  });

  test('AC-5: pauses, resumes, and cancels all pending runs for an enabled rule with scheduled shoot runs', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/automations');

    // Locate the rule created in AC-3 (active 5 days before shoot)
    const targetCard = page.locator('[data-testid^="automation-card-"]', {
      hasText: E2E_EDITED_RULE_NAME,
    });
    await expect(targetCard).toBeVisible();
    const cardTestId = await targetCard.getAttribute('data-testid');
    const ruleId = (cardTestId ?? '').replace('automation-card-', '');

    // Add a future shoot (+20 days) on E2E_PROJECT_INQUIRY_1_ID ('wedding') to materialize a scheduled run
    await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}`);
    await page.locator('[data-testid="add-shoot-btn"]').click();
    const addShootDialog = page.locator('[data-testid="add-shoot-dialog"]');
    await waitForDialogReady(addShootDialog);

    const futureStart = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    futureStart.setHours(14, 0, 0, 0);
    const futureEnd = new Date(futureStart.getTime() + 2 * 60 * 60 * 1000);
    const toInputVal = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    await page.locator('[data-testid="add-shoot-title-input"]').fill(E2E_SHOOT_TITLE);
    await page.locator('[data-testid="add-shoot-starts-at-input"]').fill(toInputVal(futureStart));
    await page.locator('[data-testid="add-shoot-ends-at-input"]').fill(toInputVal(futureEnd));
    await page.locator('[data-testid="add-shoot-submit-btn"]').click();
    await expect(addShootDialog).not.toBeVisible();

    // Return to /en/automations and verify 1 pending scheduled run
    await page.goto('/en/automations');
    await expect(page.locator(`[data-testid="automation-pending-count-${ruleId}"]`)).toContainText(
      '1 pending',
    );
    const cancelPendingBtn = page.locator(`[data-testid="cancel-pending-automation-${ruleId}"]`);
    await expect(cancelPendingBtn).toBeEnabled();

    // Pause rule (scheduled -> held)
    await page.locator(`[data-testid="toggle-automation-${ruleId}"]`).click();
    const toggleDialog = page.locator('[data-testid="automation-toggle-dialog"]');
    await waitForDialogReady(toggleDialog);
    await expect(toggleDialog).toContainText('held');
    await page.locator('[data-testid="confirm-toggle-automation-btn"]').click();
    await expect(toggleDialog).not.toBeVisible();

    await expect(page.locator(`[data-testid="automation-status-${ruleId}"]`)).toContainText(
      'Paused',
    );
    await expect(page.locator('[data-testid="automations-status-banner"]')).toContainText(
      '1 scheduled run(s) moved to held',
    );

    // Resume rule (held -> scheduled)
    await page.locator(`[data-testid="toggle-automation-${ruleId}"]`).click();
    await waitForDialogReady(toggleDialog);
    await expect(toggleDialog).toContainText('stale window');
    await page.locator('[data-testid="confirm-toggle-automation-btn"]').click();
    await expect(toggleDialog).not.toBeVisible();

    await expect(page.locator(`[data-testid="automation-status-${ruleId}"]`)).toContainText(
      'Active',
    );
    await expect(page.locator('[data-testid="automations-status-banner"]')).toContainText(
      '1 held run(s) restored to scheduled',
    );

    // I2-U01: Verify automation-cancel-pending-dialog geometry at 1280px & 375px in EN and DE
    for (const locale of ['en', 'de'] as const) {
      await page.goto(`/${locale}/automations`);
      const localizedCancelBtn = page.locator(
        `[data-testid="cancel-pending-automation-${ruleId}"]`,
      );
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 375, height: 667 },
      ]) {
        await page.setViewportSize(vp);
        await localizedCancelBtn.click();
        const cancelDialog = page.locator('[data-testid="automation-cancel-pending-dialog"]');
        await waitForDialogReady(cancelDialog);
        await assertConfirmationDialogGeometry(cancelDialog);
        await page.locator('[data-testid="cancel-cancel-pending-btn"]').click();
        await expect(cancelDialog).not.toBeVisible();
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/en/automations');

    // Cancel all pending runs
    await cancelPendingBtn.click();
    const cancelDialog = page.locator('[data-testid="automation-cancel-pending-dialog"]');
    await waitForDialogReady(cancelDialog);
    await page.locator('[data-testid="confirm-cancel-pending-btn"]').click();
    await expect(cancelDialog).not.toBeVisible();

    await expect(page.locator(`[data-testid="automation-pending-count-${ruleId}"]`)).toContainText(
      '0 pending',
    );
    await expect(cancelPendingBtn).toBeDisabled();
  });

  test('AC-7: WCAG 2.2 AA Axe scans in Light/Dark, Desktop 1280px & Mobile 375px, zero overflow, and compliant target sizes in EN and DE', async ({
    page,
  }) => {
    test.setTimeout(90000);

    for (const locale of ['en', 'de'] as const) {
      // 1. Desktop 1280px Light & Dark
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/${locale}/automations`);
      await expect(page.locator('[data-testid="automations-list-section"]')).toBeVisible();

      const desktopTargetIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const controls = Array.from(
          document.querySelectorAll(
            '[data-testid="automations-page"] a, [data-testid="automations-page"] button',
          ),
        );
        for (const el of controls) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.width < 24 || rect.height < 24) {
            issues.push(`small-control:${el.getAttribute('data-testid') ?? el.textContent.trim()}`);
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

      // 2. Open AutomationRuleModal Light & Dark + checkbox label >= 44px check
      await page.emulateMedia({ colorScheme: 'light' });
      await page.locator('[data-testid="create-automation-btn"]').click();
      const modal = page.locator('[data-testid="automation-rule-modal"]');
      await waitForDialogReady(modal);

      const checkboxIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const checkboxLabels = Array.from(
          document.querySelectorAll('[data-testid="automation-rule-modal"] label'),
        ).filter((lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'));
        for (const lbl of checkboxLabels) {
          const rect = lbl.getBoundingClientRect();
          if (rect.width < 44 || rect.height < 44) {
            issues.push(`small-checkbox-label:${lbl.getAttribute('for') ?? 'unknown'}`);
          }
        }
        return issues;
      });
      expect(checkboxIssues).toEqual([]);

      const modalAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(modalAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const modalAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(modalAxeDark.violations).toEqual([]);

      await page.locator('[data-testid="cancel-automation-modal-btn"]').click();
      await expect(modal).not.toBeVisible();

      // 3. Mobile 375px Reflow + Light & Dark Axe + visible status badge
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 375, height: 667 });
      const firstStarter = STARTER_WORKFLOW_AUTOMATIONS[0];
      if (!firstStarter) throw new Error('Missing starter workflow automation');
      const firstStatusBadge = page.locator(`[data-testid="automation-status-${firstStarter.id}"]`);
      await expect(firstStatusBadge).toBeVisible();

      const hasMobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(hasMobileOverflow).toBe(false);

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

      // I1-U01 / I2-U01: Verify confirmation dialogs clear close (X) button & fit inside container at 1280px & 375px in EN & DE
      await page.emulateMedia({ colorScheme: 'light' });
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 375, height: 667 },
      ]) {
        await page.setViewportSize(vp);
        await page.locator(`[data-testid="toggle-automation-${firstStarter.id}"]`).click();
        const toggleDialog = page.locator('[data-testid="automation-toggle-dialog"]');
        await waitForDialogReady(toggleDialog);
        await assertConfirmationDialogGeometry(toggleDialog);
        await page.locator('[data-testid="cancel-toggle-automation-btn"]').click();
        await expect(toggleDialog).not.toBeVisible();

        await page.locator(`[data-testid="delete-automation-${firstStarter.id}"]`).click();
        const deleteDialog = page.locator('[data-testid="automation-delete-dialog"]');
        await waitForDialogReady(deleteDialog);
        await assertConfirmationDialogGeometry(deleteDialog);
        await page.locator('[data-testid="cancel-delete-automation-btn"]').click();
        await expect(deleteDialog).not.toBeVisible();
      }
    }
  });
});
