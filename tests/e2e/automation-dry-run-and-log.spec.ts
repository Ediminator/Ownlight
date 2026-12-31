import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { STARTER_WORKFLOW_AUTOMATIONS } from '../../src/server/db/seeds/automations';
import {
  E2E_PROJECT_INQUIRY_1_ID,
  E2E_PROJECT_INQUIRY_2_ID,
  E2E_STAGE_BOOKED_ID,
} from '../helpers/e2e-projects-helper';
import {
  E2E_EMAIL_MSG_SENT_ID,
  E2E_EMAIL_MSG_SUPPRESSED_ID,
  E2E_RUN_FAILED_ID,
  E2E_RUN_SKIPPED_ID,
  E2E_RUN_SUCCEEDED_ID,
} from '../helpers/e2e-automations-helper';

const E2E_MARKETING_RULE_NAME = 'E2E Dry-Run Marketing Rule';
const E2E_LOG_SHOOT_RULE_NAME = 'E2E Run-Log Shoot Rule';
const E2E_LOG_SHOOT_TITLE = 'E2E Run Log Trigger Shoot';
const MARKETING_TEMPLATE_ID = '01920000-0000-7000-8000-000000000606';
const SHOOT_REMINDER_RULE_ID =
  STARTER_WORKFLOW_AUTOMATIONS[1]?.id ?? '01920000-0000-7000-8000-000000000702';

async function assertVisibleInteractiveTargets(
  container: import('@playwright/test').Locator,
): Promise<void> {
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

async function assertDialogBoundsAndNoOverflow(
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

test.describe('TASK-0104: Automation Dry-Run Modal, Run/Delivery Log & ClientTimeline E2E', () => {
  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await context.newPage();
    try {
      await page.goto('/en/automations');
      await expect(page.locator('[data-testid="automations-list-section"]')).toBeVisible();

      for (const name of [E2E_MARKETING_RULE_NAME, E2E_LOG_SHOOT_RULE_NAME]) {
        await deleteRuleByNameIfPresent(page, name);
      }

      await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}`);
      const shootCard = page.locator('[data-testid^="shoot-card-"]', {
        hasText: E2E_LOG_SHOOT_TITLE,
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

  test('AC-4: unauthenticated requests to /en/automations and /de/automations redirect to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();
    try {
      await unauthPage.goto('/en/automations');
      await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fautomations/);
      expect(await unauthPage.content()).not.toContain('data-testid="automation-run-log-section"');

      await unauthPage.goto('/de/automations');
      await expect(unauthPage).toHaveURL(/\/de\/sign-in\?callbackUrl=%2Fde%2Fautomations/);
      expect(await unauthPage.content()).not.toContain('data-testid="automation-run-log-section"');
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1: AutomationDryRunModal evaluates shoot timezone schedule, marketing consent suppression, and sandboxed EN/DE email previews with zero side effects', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/en/automations');
    await expect(page.locator('[data-testid="automation-run-log-section"]')).toBeVisible();

    const initialRunsTabText = await page.locator('[data-testid="run-log-tab-runs"]').innerText();

    // 1. Dry run on starter days_before_shoot rule (3 days before shoot reminder)
    await page.locator(`[data-testid="dry-run-automation-${SHOOT_REMINDER_RULE_ID}"]`).click();
    const dryRunModal = page.locator('[data-testid="automation-dry-run-modal"]');
    await waitForDialogReady(dryRunModal);

    await expect(page.locator('[data-testid="dry-run-zero-side-effect-banner"]')).toContainText(
      'Dry Run — No emails sent & no database changes',
    );
    await expect(page.locator('[data-testid="dry-run-scheduled-local"]')).toContainText(
      'Europe/Berlin',
    );
    await expect(page.locator('[data-testid="dry-run-scheduled-utc"]')).toContainText('Z');
    await expect(page.locator('[data-testid="dry-run-loop-guard-status"]')).toContainText('Clear');

    // Switch EN/DE preview tabs and verify sandboxed iframe
    const subjectEl = page.locator('[data-testid="dry-run-email-subject-0"]');
    await expect(subjectEl).toContainText('Reminder:');
    await page.locator('[data-testid="dry-run-locale-de-0"]').click();
    await expect(subjectEl).toContainText('Erinnerung:');

    const iframeEl = page.locator('[data-testid="dry-run-email-html-iframe-0"]');
    await expect(iframeEl).toBeVisible();
    await expect(iframeEl).toHaveAttribute('sandbox', '');

    // Select real project E2E_PROJECT_INQUIRY_2_ID ('Lucas Portrait Session', shoot on 2027-07-10 in Europe/Berlin)
    await page
      .locator('[data-testid="dry-run-project-select"]')
      .selectOption(E2E_PROJECT_INQUIRY_2_ID);
    await expect(page.locator('[data-testid="dry-run-scheduled-local"]')).toContainText(
      '2027-07-07 09:00 (Europe/Berlin)',
    );
    await expect(page.locator('[data-testid="dry-run-scheduled-utc"]')).toContainText(
      '2027-07-07T07:00:00.000Z',
    );
    await expect(subjectEl).toContainText('Lucas Portrait Session');

    await page.locator('[data-testid="close-dry-run-modal-btn"]').click();
    await expect(dryRunModal).not.toBeVisible();

    // 2. Create a temporary marketing automation rule and verify 'suppressed: missing_marketing_consent'
    await page.locator('[data-testid="create-automation-btn"]').click();
    const ruleModal = page.locator('[data-testid="automation-rule-modal"]');
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(E2E_MARKETING_RULE_NAME);
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page
      .locator('[data-testid="automation-action-template-0"]')
      .selectOption(MARKETING_TEMPLATE_ID);
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();

    const marketingCard = page.locator('[data-testid^="automation-card-"]', {
      hasText: E2E_MARKETING_RULE_NAME,
    });
    await expect(marketingCard).toBeVisible();
    const cardTestId = await marketingCard.getAttribute('data-testid');
    const marketingRuleId = (cardTestId ?? '').replace('automation-card-', '');

    await page.locator(`[data-testid="dry-run-automation-${marketingRuleId}"]`).click();
    await waitForDialogReady(dryRunModal);
    await page
      .locator('[data-testid="dry-run-project-select"]')
      .selectOption(E2E_PROJECT_INQUIRY_1_ID);
    await page.locator('[data-testid="dry-run-run-btn"]').click();

    await expect(page.locator('[data-testid="dry-run-consent-status-0-0"]')).toContainText(
      'suppressed: missing_marketing_consent',
    );
    await page.locator('[data-testid="close-dry-run-modal-btn"]').click();
    await expect(dryRunModal).not.toBeVisible();

    // Confirm zero DB runs were created by dry-run
    await page.reload();
    await expect(page.locator('[data-testid="run-log-tab-runs"]')).toHaveText(initialRunsTabText);
  });

  test('AC-2: AutomationRunLogSection filters in memory (zero URL params), cancels scheduled runs, retries failed runs, and renders metadata-only email_messages', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/automations');

    // 1. Verify seeded runs & metadata-only email_messages
    await expect(
      page.locator(`[data-testid="run-log-item-${E2E_RUN_SUCCEEDED_ID}"]`),
    ).toBeVisible();
    await expect(page.locator(`[data-testid="run-log-item-${E2E_RUN_SKIPPED_ID}"]`)).toBeVisible();
    await expect(
      page.locator(`[data-testid="run-log-skip-reason-${E2E_RUN_SKIPPED_ID}"]`),
    ).toContainText('Missing marketing consent');
    await expect(page.locator(`[data-testid="run-log-item-${E2E_RUN_FAILED_ID}"]`)).toBeVisible();
    await expect(
      page.locator(`[data-testid="run-log-error-class-${E2E_RUN_FAILED_ID}"]`),
    ).toContainText('SmtpConnectionError');

    // 2. Create enabled days_before_shoot rule + future shoot to materialize a real scheduled run
    await page.locator('[data-testid="create-automation-btn"]').click();
    const ruleModal = page.locator('[data-testid="automation-rule-modal"]');
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(E2E_LOG_SHOOT_RULE_NAME);
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('days_before_shoot');
    await page.locator('[data-testid="automation-offset-days-input"]').fill('4');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();

    await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}`);
    await page.locator('[data-testid="add-shoot-btn"]').click();
    const addShootDialog = page.locator('[data-testid="add-shoot-dialog"]');
    await waitForDialogReady(addShootDialog);

    const futureStart = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    futureStart.setHours(13, 0, 0, 0);
    const futureEnd = new Date(futureStart.getTime() + 2 * 60 * 60 * 1000);
    const toInputVal = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    await page.locator('[data-testid="add-shoot-title-input"]').fill(E2E_LOG_SHOOT_TITLE);
    await page.locator('[data-testid="add-shoot-starts-at-input"]').fill(toInputVal(futureStart));
    await page.locator('[data-testid="add-shoot-ends-at-input"]').fill(toInputVal(futureEnd));
    await page.locator('[data-testid="add-shoot-submit-btn"]').click();
    await expect(addShootDialog).not.toBeVisible();

    await page.goto('/en/automations');

    // 3. In-memory filtering (status, rule, search query) with ZERO URL query params
    await page.locator('[data-testid="run-log-filter-status-scheduled"]').click();
    const scheduledRow = page
      .locator('[data-testid^="run-log-item-"]', { hasText: E2E_LOG_SHOOT_RULE_NAME })
      .first();
    await expect(scheduledRow).toBeVisible();
    const scheduledRowTestId = await scheduledRow.getAttribute('data-testid');
    const scheduledRunId = (scheduledRowTestId ?? '').replace('run-log-item-', '');

    await page.locator('[data-testid="run-log-search-input"]').fill('Emma Watson');
    await expect(scheduledRow).toBeVisible();
    expect(page.url()).not.toContain('Emma');
    expect(page.url()).not.toContain('?');
    await page.locator('[data-testid="run-log-search-input"]').fill('');

    // 4. Cancel the scheduled run via confirmation dialog
    await page.locator(`[data-testid="cancel-run-btn-${scheduledRunId}"]`).click();
    const cancelRunDialog = page.locator('[data-testid="cancel-run-dialog"]');
    await waitForDialogReady(cancelRunDialog);
    await expect(cancelRunDialog).toContainText(E2E_LOG_SHOOT_RULE_NAME);
    await page.locator('[data-testid="confirm-cancel-run-btn"]').click();
    await expect(cancelRunDialog).not.toBeVisible();

    await page.locator('[data-testid="run-log-filter-status-cancelled"]').click();
    await expect(page.locator(`[data-testid="run-log-status-${scheduledRunId}"]`)).toContainText(
      'Cancelled',
    );

    // 5. Retry the seeded failed run
    await page.locator('[data-testid="run-log-filter-status-failed"]').click();
    await expect(page.locator(`[data-testid="retry-run-btn-${E2E_RUN_FAILED_ID}"]`)).toBeVisible();
    await page.locator(`[data-testid="retry-run-btn-${E2E_RUN_FAILED_ID}"]`).click();
    await expect(page.locator('[data-testid="run-log-status-banner"]')).toContainText(
      're-queued for retry',
    );
    await page.locator('[data-testid="run-log-filter-status-all"]').click();
    await expect(page.locator(`[data-testid="run-log-status-${E2E_RUN_FAILED_ID}"]`)).toContainText(
      'Pending',
    );

    // 6. Inspect metadata-only Email Delivery Log tab
    await page.locator('[data-testid="run-log-tab-deliveries"]').click();
    await expect(
      page.locator(`[data-testid="delivery-log-item-${E2E_EMAIL_MSG_SENT_ID}"]`),
    ).toBeVisible();
    await expect(
      page.locator(`[data-testid="delivery-log-version-${E2E_EMAIL_MSG_SENT_ID}"]`),
    ).toHaveText('v1');
    await expect(
      page.locator(`[data-testid="delivery-log-suppression-${E2E_EMAIL_MSG_SUPPRESSED_ID}"]`),
    ).toContainText('Missing marketing consent');
  });

  test('AC-3, AC-5: ClientTimeline renders non-blank icons and localized EN & DE labels for E3, E4, and E8 events', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_2_ID}`);
    const clientLink = page.locator('[data-testid="project-client-link"]');
    await expect(clientLink).toBeVisible();
    const href = await clientLink.getAttribute('href');
    const match = /\/clients\/([0-9a-f-]{36})/.exec(href ?? '');
    const clientId = match?.[1];
    if (!clientId) {
      throw new Error(`Could not extract clientId from project client link: ${String(href)}`);
    }

    const expectedByLocale = {
      en: [
        { type: 'shoot.scheduled', label: 'Shoot scheduled' },
        { type: 'appointment.scheduled', label: 'Appointment scheduled' },
        { type: 'appointment.cancelled', label: 'Appointment cancelled' },
        { type: 'email.sent', label: 'Automated email sent' },
        { type: 'automation.executed', label: 'Workflow automation executed' },
        { type: 'automation.failed', label: 'Workflow automation failed' },
      ],
      de: [
        { type: 'shoot.scheduled', label: 'Shooting geplant' },
        { type: 'appointment.scheduled', label: 'Termin vereinbart' },
        { type: 'appointment.cancelled', label: 'Termin abgesagt' },
        { type: 'email.sent', label: 'Automatisierte E-Mail gesendet' },
        { type: 'automation.executed', label: 'Workflow-Automatisierung ausgeführt' },
        { type: 'automation.failed', label: 'Workflow-Automatisierung fehlgeschlagen' },
      ],
    } as const;

    for (const locale of ['en', 'de'] as const) {
      await page.goto(`/${locale}/clients/${clientId}`);
      const timelineSection = page.locator('[data-testid="client-timeline-section"]');
      await expect(timelineSection).toBeVisible();

      const expectedItems = locale === 'de' ? expectedByLocale.de : expectedByLocale.en;
      for (const item of expectedItems) {
        const row = page.locator(`[data-event-type="${item.type}"]`).first();
        await expect(row).toBeVisible();
        await expect(row).toContainText(item.label);
        await expect(row.locator('span[aria-hidden="true"] svg')).toBeVisible();
      }

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 375, height: 667 },
      ]) {
        await page.emulateMedia({ colorScheme: 'light' });
        await page.setViewportSize(vp);

        if (vp.width === 375) {
          const hasOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          expect(hasOverflow).toBe(false);
        }

        await assertVisibleInteractiveTargets(timelineSection);

        const axeLight = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(axeLight.violations).toEqual([]);

        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
        const axeDark = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(axeDark.violations).toEqual([]);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
  });

  test('AC-5, AC-6: /automations RunLog & DryRunModal pass WCAG 2.2 AA Axe in Light/Dark and zero overflow across 375px–1440px in EN and DE', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const widths = [375, 640, 768, 1024, 1280, 1440] as const;

    for (const locale of ['en', 'de'] as const) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto(`/${locale}/automations`);
      await expect(page.locator('[data-testid="automation-run-log-section"]')).toBeVisible();

      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        const hasDocOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(hasDocOverflow).toBe(false);

        const hasSectionOverflow = await page
          .locator('[data-testid="automation-run-log-section"]')
          .evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(hasSectionOverflow).toBe(false);
      }

      // Check Light & Dark Axe + target sizes on Runs tab, Deliveries tab, and DryRunModal at 1280px & 375px
      const runLogSection = page.locator('[data-testid="automation-run-log-section"]');
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 375, height: 667 },
      ]) {
        await page.setViewportSize(vp);

        // I1-U02: Ensure both Run Log tabs sit evenly on a single row at 375px without uneven wrapping
        const [runsTabBox, deliveriesTabBox] = await Promise.all([
          page.locator('[data-testid="run-log-tab-runs"]').boundingBox(),
          page.locator('[data-testid="run-log-tab-deliveries"]').boundingBox(),
        ]);
        expect(runsTabBox).not.toBeNull();
        expect(deliveriesTabBox).not.toBeNull();
        if (runsTabBox && deliveriesTabBox) {
          expect(Math.abs(runsTabBox.y - deliveriesTabBox.y)).toBeLessThanOrEqual(2);
        }

        // I1-U01: Keyboard ArrowRight / ArrowLeft moves DOM focus cleanly between tabs
        await page.locator('[data-testid="run-log-tab-runs"]').focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('[data-testid="run-log-tab-deliveries"]')).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('[data-testid="run-log-tab-runs"]')).toBeFocused();

        for (const tab of ['runs', 'deliveries'] as const) {
          await page.locator(`[data-testid="run-log-tab-${tab}"]`).click();
          await page.emulateMedia({ colorScheme: 'light' });
          await assertVisibleInteractiveTargets(runLogSection);

          const axeLight = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(axeLight.violations).toEqual([]);

          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForFunction(
            () => window.matchMedia('(prefers-color-scheme: dark)').matches,
          );
          const axeDark = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(axeDark.violations).toEqual([]);
        }
        await page.locator('[data-testid="run-log-tab-runs"]').click();
        await page.emulateMedia({ colorScheme: 'light' });

        // Open DryRunModal, wait for dialog ready, check geometry + target sizes + Light & Dark Axe
        await page.locator(`[data-testid="dry-run-automation-${SHOOT_REMINDER_RULE_ID}"]`).click();
        const dryRunModal = page.locator('[data-testid="automation-dry-run-modal"]');
        await waitForDialogReady(dryRunModal);
        await expect(page.locator('[data-testid="dry-run-results"]')).toBeVisible();
        await assertDialogBoundsAndNoOverflow(dryRunModal);
        await assertVisibleInteractiveTargets(dryRunModal);

        // I1-U01: Dry-run EN/DE preview tabs also move DOM focus on ArrowRight / ArrowLeft
        await page.locator('[data-testid="dry-run-locale-en-0"]').focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('[data-testid="dry-run-locale-de-0"]')).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('[data-testid="dry-run-locale-en-0"]')).toBeFocused();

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

        await page.emulateMedia({ colorScheme: 'light' });
        await page.locator('[data-testid="close-dry-run-modal-btn"]').click();
        await expect(dryRunModal).not.toBeVisible();
      }
    }
  });
});
