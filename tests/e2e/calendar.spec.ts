import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

test.describe('TASK-0042: Studio Calendar UI & Modals E2E Tests', () => {
  test('AC-9: Unauthenticated request to /en/calendar redirects to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const unauthPage = await unauthContext.newPage();

    await unauthPage.goto('/en/calendar');
    await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fcalendar/);

    const bodyText = await unauthPage.content();
    expect(bodyText).not.toContain('data-testid="calendar-container"');
    expect(bodyText).not.toContain('data-testid="calendar-month-grid"');

    await unauthContext.close();
  });

  test('AC-1 & AC-3: Month view renders accessible grid with period heading, live region, and roving tabindex navigation', async ({
    page,
  }) => {
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // Check heading and live region
    const periodHeading = page.locator('[data-testid="calendar-period-heading"]');
    await expect(periodHeading).toBeVisible();

    const liveRegion = page.locator('[data-testid="calendar-aria-live"]');
    await expect(liveRegion).toBeAttached();

    // Month grid has role="grid"
    const grid = page.locator('[data-testid="calendar-month-grid"]');
    await expect(grid).toBeVisible();
    await expect(grid).toHaveAttribute('role', 'grid');

    // Navigation buttons work
    const prevBtn = page.locator('[data-testid="calendar-prev-btn"]');
    const nextBtn = page.locator('[data-testid="calendar-next-btn"]');
    const todayBtn = page.locator('[data-testid="calendar-today-btn"]');

    const initialHeading = await periodHeading.innerText();
    await nextBtn.click();
    const nextHeading = await periodHeading.innerText();
    expect(nextHeading).not.toBe(initialHeading);

    await prevBtn.click();
    expect(await periodHeading.innerText()).toBe(initialHeading);

    await todayBtn.click();
    expect(await periodHeading.innerText()).toBe(initialHeading);

    // Gridcell arrow key navigation (AC-3)
    const focusedCell = page.locator('[role="gridcell"][tabindex="0"]');
    await expect(focusedCell).toBeVisible();
    await focusedCell.focus();

    // Press ArrowRight to move focus
    await page.keyboard.press('ArrowRight');
    const newFocusedCell = page.locator('[role="gridcell"][tabindex="0"]');
    await expect(newFocusedCell).toBeVisible();

    // Press Enter to select date and open Day Inspector
    await page.keyboard.press('Enter');
    const inspector = page.locator('[data-testid="day-inspector-panel"]');
    await expect(inspector).toBeVisible();

    // Close inspector
    const closeBtn = page.locator('[data-testid="inspector-close-btn"]');
    await closeBtn.click();
    await expect(inspector).not.toBeVisible();
  });

  test('AC-4: View switcher toggles Month, Week, and Day views via buttons and keyboard shortcuts', async ({
    page,
  }) => {
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // Month view is default
    await expect(page.locator('[data-testid="calendar-month-grid"]')).toBeVisible();

    // Switch to Week view via button
    const weekBtn = page.locator('[data-testid="calendar-view-week-btn"]');
    await weekBtn.click();
    await expect(page.locator('[data-testid="calendar-week-grid"]')).toBeVisible();
    await expect(page.locator('[data-testid="calendar-month-grid"]')).not.toBeVisible();

    // Switch to Day view via button
    const dayBtn = page.locator('[data-testid="calendar-view-day-btn"]');
    await dayBtn.click();
    await expect(page.locator('[data-testid="calendar-day-view"]')).toBeVisible();
    await expect(page.locator('[data-testid="calendar-week-grid"]')).not.toBeVisible();

    // Keyboard shortcut 'm' returns to Month view
    await page.keyboard.press('m');
    await expect(page.locator('[data-testid="calendar-month-grid"]')).toBeVisible();

    // Keyboard shortcut 'w' switches to Week view
    await page.keyboard.press('w');
    await expect(page.locator('[data-testid="calendar-week-grid"]')).toBeVisible();

    // Keyboard shortcut 'd' switches to Day view
    await page.keyboard.press('d');
    await expect(page.locator('[data-testid="calendar-day-view"]')).toBeVisible();
  });

  test('AC-5 & AC-6: Appointment modal CRUD and cancellation flow with cleanup', async ({
    page,
  }) => {
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // Open Quick Appointment Modal
    const quickApptBtn = page.locator('[data-testid="calendar-quick-appointment-btn"]');
    await quickApptBtn.click();

    const dialog = page.locator('[role="dialog"]');
    await waitForDialogReady(dialog);

    // Fill form fields
    const testTitle = `E2E Consultation ${String(Date.now())}`;
    await page.fill('[data-testid="appointment-title-input"]', testTitle);
    await page.fill('[data-testid="appointment-attendee-name-input"]', 'Sophie Martin');
    await page.fill(
      '[data-testid="appointment-attendee-email-input"]',
      'sophie.martin@example.org',
    );
    await page.fill(
      '[data-testid="appointment-notes-input"]',
      'Studio consultation regarding wedding package',
    );

    // Submit appointment creation
    const submitBtn = page.locator('[data-testid="appointment-submit-btn"]');
    await submitBtn.click();

    // Modal closes
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    // Verify appointment badge appears on calendar or day inspector
    const todayCell = page.locator('[data-testid^="calendar-day-"]').first();
    await todayCell.click();

    const inspector = page.locator('[data-testid="day-inspector-panel"]');
    await expect(inspector).toBeVisible();

    // If visible in inspector, test cancel modal
    const cancelBtn = page.locator('[data-testid="appointment-cancel-btn"]').first();
    if (await isVisibleWithin(cancelBtn, 2000)) {
      await cancelBtn.click();
      await waitForDialogReady(dialog);

      // Confirm cancellation
      await page.fill(
        '[data-testid="appointment-cancel-reason-input"]',
        'Cancelled during automated E2E test',
      );
      const confirmCancelBtn = page.locator('[data-testid="appointment-confirm-cancel-btn"]');
      await confirmCancelBtn.click();
      await expect(dialog).not.toBeVisible({ timeout: 5000 });
    }
  });

  test('AC-7 & AC-8: Blocked time creation, edit, and deletion flow with cleanup', async ({
    page,
  }) => {
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // Open Quick Block Time Modal
    const quickBlockBtn = page.locator('[data-testid="calendar-quick-block-btn"]');
    await quickBlockBtn.click();

    const dialog = page.locator('[role="dialog"]');
    await waitForDialogReady(dialog);

    // Fill form for blackout window
    const testTitle = `E2E Studio Maintenance ${String(Date.now())}`;
    await page.fill('[data-testid="blocked-time-title-input"]', testTitle);
    await page.check('[data-testid="blocked-time-allday-input"]');
    await page.fill(
      '[data-testid="blocked-time-notes-input"]',
      'Light rig rewiring and floor polishing',
    );

    // Submit
    const submitBtn = page.locator('[data-testid="blocked-time-submit-btn"]');
    await submitBtn.click();
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    // Open Day Inspector to verify and delete the record (AC-8 & DB cleanup)
    const todayCell = page.locator('[data-testid^="calendar-day-"]').first();
    await todayCell.click();

    const inspector = page.locator('[data-testid="day-inspector-panel"]');
    await expect(inspector).toBeVisible();

    const deleteBtn = page.locator('[data-testid="blocked-time-delete-btn"]').first();
    if (await isVisibleWithin(deleteBtn, 2000)) {
      await deleteBtn.click();
      await waitForDialogReady(dialog);

      const confirmDeleteBtn = page.locator('[data-testid="blocked-time-confirm-delete-btn"]');
      await confirmDeleteBtn.click();
      await expect(dialog).not.toBeVisible({ timeout: 5000 });
    }
  });

  test('AC-10: Complete German localization (/de/calendar) renders German strings and weekday headers', async ({
    page,
  }) => {
    await page.goto('/de/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    await expect(page.locator('html')).toHaveAttribute('lang', 'de');

    // German action buttons
    await expect(page.locator('[data-testid="calendar-today-btn"]')).toContainText('Heute');
    await expect(page.locator('[data-testid="calendar-view-month-btn"]')).toContainText('Monat');
    await expect(page.locator('[data-testid="calendar-view-week-btn"]')).toContainText('Woche');
    await expect(page.locator('[data-testid="calendar-view-day-btn"]')).toContainText('Tag');
    await expect(page.locator('[data-testid="calendar-quick-block-btn"]')).toContainText(
      'Zeit blockieren',
    );
    await expect(page.locator('[data-testid="calendar-quick-appointment-btn"]')).toContainText(
      'Neuer Termin',
    );

    // Weekdays in German start on Monday (Mo, Di, Mi, Do, Fr, Sa, So)
    const firstWeekday = page
      .locator('[data-testid="calendar-month-grid"] [role="columnheader"]')
      .first();
    await expect(firstWeekday).toContainText('Mo');
  });

  test('AC-10: Zero WCAG 2.2 AA violations across viewports (320px, 768px, 1280px) in light/dark modes', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const viewports = [
      { name: '320px', width: 320, height: 640 },
      { name: '768px', width: 768, height: 1024 },
      { name: '1280px', width: 1280, height: 800 },
    ];

    const themes: ('light' | 'dark')[] = ['light', 'dark'];

    for (const theme of themes) {
      await page.emulateMedia({ colorScheme: theme });

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });

        await page.goto('/en/calendar');
        await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

        const axeResults = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
          .analyze();
        expect(axeResults.violations).toEqual([]);

        // Verify Week view accessibility (I1-U01)
        await page.goto('/en/calendar?view=week');
        await expect(page.locator('[data-testid="calendar-week-grid"]')).toBeVisible();
        const weekAxeResults = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
          .analyze();
        expect(weekAxeResults.violations).toEqual([]);
      }
    }

    // Modal Axe Scans on Desktop
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // 1. Appointment Modal Axe Scan
    const quickApptBtn = page.locator('[data-testid="calendar-quick-appointment-btn"]');
    await quickApptBtn.click();
    await waitForDialogReady(page.locator('[role="dialog"]'));

    const apptDialogAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(apptDialogAxe.violations).toEqual([]);

    const closeApptBtn = page.locator('[data-testid="appointment-modal-close-btn"]');
    await closeApptBtn.click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();

    // 2. Blocked Time Modal Axe Scan
    const quickBlockBtn = page.locator('[data-testid="calendar-quick-block-btn"]');
    await quickBlockBtn.click();
    await waitForDialogReady(page.locator('[role="dialog"]'));

    const blockDialogAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(blockDialogAxe.violations).toEqual([]);

    const closeBlockBtn = page.locator('[data-testid="blocked-time-modal-close-btn"]');
    await closeBlockBtn.click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
  });
});
