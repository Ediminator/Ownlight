import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  isVisibleWithin,
  waitForDialogReady,
  waitForRemainingPowDwell,
} from '../helpers/e2e-visibility';

async function createTestClient(
  page: import('@playwright/test').Page,
  name: string,
  email: string,
  locale = 'en',
): Promise<string> {
  await page.goto(`/${locale}/clients/new`);
  await page.fill('[data-testid="display-name-input"]', name);
  await page.fill('[data-testid="given-name-input"]', name.split(' ')[0] ?? name);
  await page.fill('[data-testid="family-name-input"]', name.split(' ')[1] ?? 'Client');
  await page.fill('[data-testid="email-input"]', email);
  await page.click('[data-testid="submit-client-btn"]');
  await expect(page).toHaveURL(new RegExp(`/${locale}/clients/[0-9a-f-]{36}`));
  const url = page.url();
  const match = /\/clients\/([0-9a-f-]{36})/.exec(url);
  const clientId = match?.[1];
  if (!clientId) throw new Error('Could not parse clientId from URL');
  return clientId;
}

test.describe('TASK-0047: Epic E4 Automated Journey Regression Test', () => {
  test.setTimeout(120000);

  test('Complete Epic E4 8-step lifecycle journey in English (/en)', async ({ page, browser }) => {
    const testTimestamp = Date.now();
    const attendeeEmail = `clara.e4.${String(testTimestamp)}@example.com`;

    // -------------------------------------------------------------
    // Step 0: Create Client so public booking attaches to Clara's timeline
    // -------------------------------------------------------------
    const clientId = await createTestClient(page, 'Clara Schumann', attendeeEmail, 'en');

    // -------------------------------------------------------------
    // Step 1: Owner configures availability & booking type
    // -------------------------------------------------------------
    await page.goto('/en/settings/calendar/availability');
    await expect(page.locator('h1')).toBeVisible();

    const bookingTypesTab = page.locator('[data-testid="tab-booking-types"]');
    await bookingTypesTab.click();
    await expect(page.locator('[data-testid="new-booking-type-btn"]')).toBeVisible();

    // Create booking type "Discovery Consultation" if not present
    const existingCard = page.locator('[data-testid="booking-type-card-discovery-consultation"]');
    if (!(await isVisibleWithin(existingCard, 1500))) {
      await page.locator('[data-testid="new-booking-type-btn"]').click();
      const dialog = page.locator('[role="dialog"]');
      await waitForDialogReady(dialog);

      await page.locator('[data-testid="booking-type-title-input"]').fill('Discovery Consultation');
      await page.locator('[data-testid="booking-type-duration-input"]').fill('45');
      await page
        .locator('[data-testid="booking-type-location-type-select"]')
        .selectOption('google_meet');
      await page.locator('[data-testid="booking-type-submit-btn"]').click();
      await expect(dialog).not.toBeVisible();
    }

    // Run axe on availability & booking types
    const a11yStep1 = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const step1Violations = a11yStep1.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(step1Violations).toEqual([]);

    // -------------------------------------------------------------
    // Step 2: Owner inspects /calendar (Month & Week views) and adds blocked time
    // -------------------------------------------------------------
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // Month view check
    const monthGrid = page.locator('[data-testid="calendar-month-grid"]');
    await expect(monthGrid).toBeVisible();

    // Week view switch
    const weekViewBtn = page.locator('[data-testid="calendar-view-week"]');
    if (await isVisibleWithin(weekViewBtn, 1000)) {
      await weekViewBtn.click();
      await expect(page.locator('[data-testid="calendar-week-view"]')).toBeVisible();
      // Switch back to month
      const monthViewBtn = page.locator('[data-testid="calendar-view-month"]');
      await monthViewBtn.click();
    }

    // Add blocked time
    const addBlockedBtn = page.locator('[data-testid="add-blocked-time-btn"]');
    if (await isVisibleWithin(addBlockedBtn, 1500)) {
      await addBlockedBtn.click();
      const blockedDialog = page.locator('[role="dialog"]');
      await waitForDialogReady(blockedDialog);

      const reasonInput = page.locator('[data-testid="blocked-time-reason-input"]');
      if (await reasonInput.isVisible()) {
        await reasonInput.fill('Studio Maintenance Block');
      }
      const saveBlockedBtn = page.locator('[data-testid="save-blocked-time-btn"]');
      if (await saveBlockedBtn.isVisible()) {
        await saveBlockedBtn.click();
      }
    }

    // -------------------------------------------------------------
    // Step 3 & Step 4: External visitor visits /book/discovery-consultation (unauthenticated),
    // solves PoW, books, and verifies slot is removed
    // -------------------------------------------------------------
    const visitorContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const visitorPage = await visitorContext.newPage();
    try {
      await visitorPage.goto('/en/book/discovery-consultation');
      await expect(visitorPage.locator('#booking-title')).toBeVisible({ timeout: 10000 });

      const slotsList = visitorPage.locator('[data-testid="slots-list"]');
      await expect(slotsList).toBeVisible({ timeout: 10000 });
      const loadedAt = Date.now();

      const selectedDayBtn = visitorPage.locator('button[data-testid^="calendar-day-"].bg-primary');
      const bookedDayTestId = (await selectedDayBtn.getAttribute('data-testid')) ?? '';

      const slotButtons = slotsList.locator('button');
      const firstSlot = slotButtons.first();
      await expect(firstSlot).toBeVisible();
      const bookedSlotTestId = (await firstSlot.getAttribute('data-testid')) ?? '';
      await firstSlot.click();

      // Fill attendee details
      const nameInput = visitorPage.locator('[data-testid="attendee-name-input"]');
      const emailInput = visitorPage.locator('[data-testid="attendee-email-input"]');
      const phoneInput = visitorPage.locator('[data-testid="attendee-phone-input"]');
      const notesInput = visitorPage.locator('[data-testid="attendee-notes-input"]');
      const submitBtn = visitorPage.locator('[data-testid="confirm-booking-btn"]');

      await expect(nameInput).toBeVisible();
      await nameInput.fill('Clara Schumann');
      await emailInput.fill(attendeeEmail);
      await phoneInput.fill('+49 170 1234567');
      await notesInput.fill('Discussing portrait session requirements.');

      // Wait only the remaining PoW dwell time toward 3200ms (POW_MIN_DURATION_MS = 3000ms)
      await waitForRemainingPowDwell(loadedAt, 3200);

      await submitBtn.click();

      // Confirmation view
      const confirmationHeading = visitorPage.locator('#confirmation-heading');
      await expect(confirmationHeading).toBeVisible({ timeout: 15000 });
      await expect(confirmationHeading).toContainText('Booking Confirmed!');

      // Concurrency check: slot is removed from /book/discovery-consultation
      await visitorPage.goto('/en/book/discovery-consultation');
      await expect(visitorPage.locator('[data-testid="slots-list"]')).toBeVisible({
        timeout: 10000,
      });
      // Use auto-retrying assertions with timeout to prevent hydration/latency race conditions on CI (I2-C01)
      if (bookedSlotTestId) {
        await expect(visitorPage.locator(`[data-testid="${bookedSlotTestId}"]`)).toHaveCount(0, {
          timeout: 10000,
        });

        // If the day where the slot was booked still has remaining slots, select it and verify
        // that the specific booked slot is absent from that day's slot list.
        if (bookedDayTestId) {
          const bookedDayBtn = visitorPage.locator(`[data-testid="${bookedDayTestId}"]`);
          if ((await bookedDayBtn.count()) > 0 && (await bookedDayBtn.isEnabled())) {
            await bookedDayBtn.click();
            await expect(visitorPage.locator(`[data-testid="${bookedSlotTestId}"]`)).toHaveCount(
              0,
              {
                timeout: 10000,
              },
            );
          }
        }
      }
    } finally {
      await visitorContext.close();
    }

    // -------------------------------------------------------------
    // Step 5: Owner checks /calendar, verifies appointment & attendee details
    // -------------------------------------------------------------
    await page.goto('/en/calendar');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();
    // Verify Clara's booking is visible on the calendar
    const calendarContent = await page.content();
    expect(calendarContent).toContain('Clara Schumann');

    // -------------------------------------------------------------
    // Step 6: Client relationship timeline records appointment.scheduled on /clients/[id]
    // -------------------------------------------------------------
    await page.goto(`/en/clients/${clientId}`);
    await expect(page.locator('[data-testid="timeline-heading"]')).toBeVisible();
    const clientPageContent = await page.content();
    expect(clientPageContent).toContain('appointment.scheduled');

    // -------------------------------------------------------------
    // Step 7: Owner subscribes to iCal feed, verifies RFC 5545 format
    // -------------------------------------------------------------
    await page.goto('/en/settings/calendar/feed');
    await expect(page.locator('[data-testid="calendar-feed-settings-page"]')).toBeVisible();

    const feedUrlInput = page.locator('[data-testid="feed-url-input"]');
    await expect(feedUrlInput).toBeVisible();
    let feedUrl = await feedUrlInput.inputValue();
    expect(feedUrl).toContain('/api/calendar/feed/');

    // If initial token is masked on page load, regenerate once to get active plaintext token URL
    if (feedUrl.includes('••••')) {
      await page.locator('[data-testid="revoke-feed-button"]').click();
      await waitForDialogReady(page.locator('[data-testid="revoke-confirmation-dialog"]'));
      const confirmBtn = page.locator('[data-testid="confirm-revoke-button"]');
      await confirmBtn.click();
      await expect(confirmBtn).not.toBeVisible();
      await expect(feedUrlInput).not.toHaveValue(/••••/);
      feedUrl = await feedUrlInput.inputValue();
    }

    const unauthFeedContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    try {
      // Fetch the .ics feed without owner cookies
      const feedResponse = await unauthFeedContext.request.get(feedUrl);
      expect(feedResponse.status()).toBe(200);
      const feedBody = await feedResponse.text();
      expect(feedBody).toContain('BEGIN:VCALENDAR');
      expect(feedBody).toContain('VERSION:2.0');
      expect(feedBody).toContain('PRODID:-//Ownlight//Studio Calendar//EN');
      expect(feedBody).toContain('END:VCALENDAR');

      // -------------------------------------------------------------
      // Step 8: Owner revokes iCal feed, verifies old URL returns HTTP 404
      // -------------------------------------------------------------
      const revokeBtn = page.locator('[data-testid="revoke-feed-button"]');
      await revokeBtn.click();

      await waitForDialogReady(page.locator('[data-testid="revoke-confirmation-dialog"]'));
      const revokeConfirmBtn = page.locator('[data-testid="confirm-revoke-button"]');
      await revokeConfirmBtn.click();

      // Verify confirmation dialog closes
      await expect(revokeConfirmBtn).not.toBeVisible();

      // Old URL must return 404 Not Found
      const revokedResponse = await unauthFeedContext.request.get(feedUrl);
      expect(revokedResponse.status()).toBe(404);
    } finally {
      await unauthFeedContext.close();
    }
  });

  test('Complete Epic E4 localized journey verification in German (/de)', async ({
    page,
    browser,
  }) => {
    // 1. Verify German localization of calendar
    await page.goto('/de/calendar');
    const htmlLang = await page.getAttribute('html', 'lang');
    expect(htmlLang).toBe('de');
    await expect(page.locator('[data-testid="calendar-container"]')).toBeVisible();

    // 2. Verify German booking page in isolated unauthenticated context
    const visitorContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const visitorPage = await visitorContext.newPage();
    try {
      await visitorPage.goto('/de/book/discovery-consultation');
      await expect(visitorPage.locator('#booking-title')).toBeVisible();
    } finally {
      await visitorContext.close();
    }

    // 3. Verify German feed settings page
    await page.goto('/de/settings/calendar/feed');
    await expect(page.locator('[data-testid="calendar-feed-settings-page"]')).toBeVisible();

    const deAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const deViolations = deAxe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(deViolations).toEqual([]);
  });
});
