import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_PROJECT_INQUIRY_1_ID } from '../helpers/e2e-projects-helper';
import {
  E2E_ARCHIVED_QUESTIONNAIRE_TOKEN,
  E2E_EXPIRED_QUESTIONNAIRE_TOKEN,
  E2E_QT_WEDDING_TIMELINE_ID,
} from '../helpers/e2e-questionnaires-helper';

// Valid minimal 1x1 PNG bytes for file upload E2E
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const SECRET_INTERNAL_NOTE = 'Studio private note E2E: keep hidden from public route.';

async function expectZeroAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

async function createAndSendQuestionnaireAsOwner(
  ownerPage: Page,
  title: string,
  locale: 'en' | 'de' = 'en',
): Promise<{ questionnaireId: string; token: string }> {
  await ownerPage.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/new`);
  await expect(ownerPage.locator('[data-testid="questionnaire-composer"]')).toBeVisible();

  await ownerPage
    .locator('[data-testid="questionnaire-template-select"]')
    .selectOption(E2E_QT_WEDDING_TIMELINE_ID);
  await ownerPage.locator('[data-testid="questionnaire-title-input"]').fill(title);
  await ownerPage.locator('[data-testid="questionnaire-locale-select"]').selectOption(locale);
  await ownerPage
    .locator('[data-testid="questionnaire-internal-notes-input"]')
    .fill(SECRET_INTERNAL_NOTE);

  // Add a second section with a long German compound title (I1-U01 regression), plus date and long_text fields
  await ownerPage.locator('[data-testid="composer-add-field-select"]').selectOption('section');
  await ownerPage.locator('[data-testid="composer-add-field-btn"]').click();
  await ownerPage
    .locator('[data-testid="composer-field-title-en-4"]')
    .fill('Schedule, Rehearsal & Special Notes');
  await ownerPage
    .locator('[data-testid="composer-field-title-de-4"]')
    .fill('Tagesablaufplanung, Gruppenfoto-Wunschliste & Raumpläne');

  await ownerPage.locator('[data-testid="composer-add-field-select"]').selectOption('date');
  await ownerPage.locator('[data-testid="composer-add-field-btn"]').click();
  await ownerPage.locator('[data-testid="composer-field-id-5"]').fill('rehearsal_date');
  await ownerPage.locator('[data-testid="composer-field-label-en-5"]').fill('Rehearsal Date');
  await ownerPage.locator('[data-testid="composer-field-label-de-5"]').fill('Probetermin');

  await ownerPage.locator('[data-testid="composer-add-field-select"]').selectOption('long_text');
  await ownerPage.locator('[data-testid="composer-add-field-btn"]').click();
  await ownerPage.locator('[data-testid="composer-field-id-6"]').fill('special_notes');
  await ownerPage.locator('[data-testid="composer-field-label-en-6"]').fill('Special Notes');
  await ownerPage.locator('[data-testid="composer-field-label-de-6"]').fill('Besondere Hinweise');

  await ownerPage.locator('[data-testid="save-questionnaire-draft-btn"]').click();
  await expect(ownerPage).toHaveURL(
    new RegExp(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/[0-9a-f-]{36}$`),
    { timeout: 10000 },
  );
  const questionnaireId = ownerPage.url().split('/').pop() ?? '';
  expect(questionnaireId).not.toBe('');

  await ownerPage.locator('[data-testid="open-send-questionnaire-btn"]').click();
  const sendModal = ownerPage.locator('[data-testid="send-questionnaire-modal"]');
  await waitForDialogReady(sendModal);
  await ownerPage.locator('[data-testid="confirm-send-questionnaire-btn"]').click();

  const shareUrlInput = ownerPage.locator('[data-testid="sent-questionnaire-share-url"]');
  await expect(shareUrlInput).toBeVisible({ timeout: 10000 });
  const shareUrlValue = await shareUrlInput.inputValue();
  const match = /\/q\/([A-Za-z0-9_-]+)/.exec(shareUrlValue);
  const token = match?.[1] ?? '';
  expect(token).not.toBe('');

  await ownerPage.locator('[data-testid="done-send-questionnaire-btn"]').click();
  await expect(ownerPage.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible({
    timeout: 10000,
  });

  return { questionnaireId, token };
}

test.describe.serial('TASK-0084: Cookieless Public Questionnaire Completion Page E2E', () => {
  let activeToken = '';
  let activeQuestionnaireId = '';
  let revocableToken = '';
  let revocableQuestionnaireId = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(90000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const ownerPage = await ownerContext.newPage();
    try {
      const created = await createAndSendQuestionnaireAsOwner(
        ownerPage,
        'E2E Public Completion Questionnaire',
        'en',
      );
      activeToken = created.token;
      activeQuestionnaireId = created.questionnaireId;

      const revocable = await createAndSendQuestionnaireAsOwner(
        ownerPage,
        'E2E Revocable Public Questionnaire',
        'en',
      );
      revocableToken = revocable.token;
      revocableQuestionnaireId = revocable.questionnaireId;
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-1 & AC-2: cookieless headers on /q/[token] and /{locale}/q/[token], zero PII/internal_notes leak, and unavailable states for invalid/expired/archived/revoked tokens', async ({
    browser,
    page,
  }) => {
    test.setTimeout(90000);

    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '198.51.100.184' },
    });

    try {
      // 1. Verify /q/[token] redirect and /en/q/[token] + /de/q/[token] responses strip Set-Cookie and enforce security headers
      const redirectRes = await clientContext.request.get(`/q/${activeToken}`, {
        maxRedirects: 0,
      });
      expect([307, 308]).toContain(redirectRes.status());
      expect(redirectRes.headers()['set-cookie']).toBeUndefined();
      expect(redirectRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(redirectRes.headers()['cache-control']).toBe('no-store, max-age=0');
      expect(redirectRes.headers()['x-frame-options']).toBe('DENY');
      expect(redirectRes.headers()['content-security-policy']).toContain("frame-ancestors 'none'");

      for (const routePath of [`/en/q/${activeToken}`, `/de/q/${activeToken}`]) {
        const res = await clientContext.request.get(routePath);
        expect(res.status()).toBe(200);
        expect(res.headers()['set-cookie']).toBeUndefined();
        expect(res.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
        expect(res.headers()['cache-control']).toBe('no-store, max-age=0');
        expect(res.headers()['x-frame-options']).toBe('DENY');
        expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'");

        const html = await res.text();
        expect(html).not.toContain(SECRET_INTERNAL_NOTE);
        expect(html).not.toContain('tokenEncrypted');
        expect(html).not.toContain('token_encrypted');
      }

      // 2. Verify browser navigation remains 100% cookieless (zero session or NEXT_LOCALE cookies)
      const clientPage = await clientContext.newPage();
      await clientPage.goto(`/q/${activeToken}`);
      await expect(clientPage.locator('[data-testid="public-questionnaire-view"]')).toBeVisible();
      await expect(clientPage.locator('[data-testid="art9-discretion-banner"]')).toBeVisible();
      const cookies = await clientContext.cookies();
      expect(cookies).toEqual([]);

      // 3. AC-2: Invalid, expired, archived tokens render generic unavailable state without PII
      for (const badToken of [
        'completely-nonexistent-token-xyz',
        E2E_EXPIRED_QUESTIONNAIRE_TOKEN,
        E2E_ARCHIVED_QUESTIONNAIRE_TOKEN,
      ]) {
        await clientPage.goto(`/en/q/${badToken}`);
        await expect(clientPage.locator('[data-testid="questionnaire-unavailable"]')).toBeVisible();
        await expect(
          clientPage.locator('[data-testid="public-questionnaire-form"]'),
        ).not.toBeVisible();
      }

      // 4. AC-2: Owner revokes revocable token -> cookieless client sees generic unavailable state
      await page.goto(
        `/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/${revocableQuestionnaireId}`,
      );
      await expect(page.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible();
      await page.locator('[data-testid="revoke-link-btn"]').click();
      const revokeDialog = page.locator('[data-testid="revoke-confirm-dialog"]');
      await waitForDialogReady(revokeDialog);
      await page.locator('[data-testid="confirm-revoke-btn"]').click();
      await expect(revokeDialog).not.toBeVisible();

      await clientPage.goto(`/de/q/${revocableToken}`);
      await expect(clientPage.locator('[data-testid="questionnaire-unavailable"]')).toBeVisible();
      await expect(clientPage.locator('[data-testid="questionnaire-unavailable"]')).toContainText(
        'nicht verfügbar',
      );
    } finally {
      await clientContext.close();
    }
  });

  test('AC-3, AC-4, AC-5, AC-6, AC-7: 1,500ms debounced autosave, repeatable rows, file upload/delete, conflict alert, submit lock, DE locale, and mobile/desktop Axe light & dark', async ({
    browser,
  }) => {
    test.setTimeout(90000);

    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.186' },
    });

    try {
      const pageA = await clientContext.newPage();
      await pageA.setViewportSize({ width: 375, height: 812 });

      // 1. Open in German (/de/q/[token]) first to verify German localization & inline validation (AC-6)
      await pageA.goto(`/de/q/${activeToken}`);
      await expect(pageA.locator('[data-testid="public-questionnaire-view"]')).toBeVisible();
      await expect(pageA.locator('[data-testid="art9-discretion-banner"]')).toContainText(
        'Datenschutz',
      );
      await expect(pageA.locator('[data-testid="save-draft-btn"]')).toContainText(
        'Entwurf speichern',
      );
      // I1-U02: localized German file selection button (no browser-English 'Choose File')
      await expect(pageA.locator('[data-testid="file-trigger-venue_floorplan"]')).toContainText(
        'Datei zum Hochladen auswählen',
      );
      // I1-U03: submit lock helper note visible in German
      await expect(pageA.locator('[data-testid="submit-lock-hint"]')).toContainText('gesperrt');

      // I1-U01: verify long German compound section tab wraps cleanly within 375px mobile viewport
      await expectNoHorizontalOverflow(pageA);
      await pageA.locator('[data-testid="section-tab-1"]').click();
      await expectNoHorizontalOverflow(pageA);
      await pageA.locator('[data-testid="section-tab-0"]').click();

      // Submit empty form to trigger German inline validation errors (AC-6)
      await pageA.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(pageA.locator('[data-testid="submit-error-banner"]')).toBeVisible();
      const coupleInputDe = pageA.locator('[data-testid="input-couple_names"]');
      await expect(coupleInputDe).toHaveAttribute('aria-invalid', 'true');

      // Mobile 375px overflow + light & dark Axe scan on active form (AC-7)
      await expectNoHorizontalOverflow(pageA);
      await pageA.emulateMedia({ colorScheme: 'light' });
      await expectZeroAxeViolations(pageA);
      await pageA.emulateMedia({ colorScheme: 'dark' });
      await expectZeroAxeViolations(pageA);
      await pageA.emulateMedia({ colorScheme: 'light' });

      // Verify interactive control minimum target size >= 24x24 px on mobile
      const targetCheck = await pageA.evaluate(() => {
        const controls = Array.from(
          document.querySelectorAll(
            '[data-testid="public-questionnaire-view"] button, [data-testid="public-questionnaire-view"] input[type="radio"]',
          ),
        );
        return controls.map((el) => {
          const rect = el.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
      });
      for (const box of targetCheck) {
        if (box.width > 0 && box.height > 0) {
          expect(box.width).toBeGreaterThanOrEqual(24);
          expect(box.height).toBeGreaterThanOrEqual(24);
        }
      }

      // 2. Switch to English desktop (/en/q/[token]) to fill answers & test 1,500ms debounced autosave (AC-3)
      await pageA.setViewportSize({ width: 1280, height: 800 });
      await pageA.goto(`/en/q/${activeToken}`);
      await expect(pageA.locator('[data-testid="public-questionnaire-view"]')).toBeVisible();

      await pageA.locator('[data-testid="input-couple_names"]').fill('Emma & Liam');

      // Wait deterministically on aria-live="polite" status after 1,500ms debounce (no waitForTimeout!)
      await expect(pageA.locator('[data-testid="autosave-status"]')).toContainText('Saved at', {
        timeout: 10000,
      });

      // Fill remaining required fields & repeatable timeline rows in section 1
      await pageA.locator('[data-testid="q-day_timeline-0-time"]').fill('14:00');
      await pageA.locator('[data-testid="q-day_timeline-0-title"]').fill('Garden Ceremony');

      // Add a second timeline row and reorder it up then down
      await pageA.locator('[data-testid="repeatable-add-day_timeline"]').click();
      await pageA.locator('[data-testid="q-day_timeline-1-time"]').fill('11:00');
      await pageA.locator('[data-testid="q-day_timeline-1-title"]').fill('Getting Ready');
      await pageA.locator('[data-testid="repeatable-up-day_timeline-1"]').click();
      await expect(pageA.locator('[data-testid="q-day_timeline-0-title"]')).toHaveValue(
        'Getting Ready',
      );
      await expect(pageA.locator('[data-testid="q-day_timeline-1-title"]')).toHaveValue(
        'Garden Ceremony',
      );

      // Upload a PNG file, then verify download link and delete/re-upload flow
      await pageA.locator('[data-testid="file-input-venue_floorplan"]').setInputFiles({
        name: 'venue-sketch.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      const uploadedList = pageA.locator('[data-testid="file-list-venue_floorplan"]');
      await expect(uploadedList).toContainText('venue-sketch.png', { timeout: 10000 });

      const firstFileId = (
        await uploadedList.locator('li').first().getAttribute('data-testid')
      )?.replace('file-item-', '');
      expect(firstFileId).toBeTruthy();

      // Verify download endpoint serves image cleanly
      const dlRes = await clientContext.request.get(
        `/api/public/q/${activeToken}/files/${firstFileId ?? ''}`,
      );
      expect(dlRes.status()).toBe(200);
      expect(dlRes.headers()['set-cookie']).toBeUndefined();

      // Delete first file and upload final file
      await pageA.locator(`[data-testid="file-delete-${firstFileId ?? ''}"]`).click();
      await expect(uploadedList).not.toBeVisible({ timeout: 10000 });

      await pageA.locator('[data-testid="file-input-venue_floorplan"]').setInputFiles({
        name: 'final-floorplan.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      await expect(uploadedList).toContainText('final-floorplan.png', { timeout: 10000 });

      // Switch to section 2, fill date & notes fields, and manually click Save Draft
      await pageA.locator('[data-testid="section-tab-1"]').click();
      await pageA.locator('[data-testid="input-rehearsal_date"]').fill('2027-06-14');
      await pageA
        .locator('[data-testid="input-special_notes"]')
        .fill('Acoustic duo during cocktail hour');
      await pageA.locator('[data-testid="save-draft-btn"]').click();
      await expect(pageA.locator('[data-testid="autosave-status"]')).toContainText('Saved at', {
        timeout: 10000,
      });

      // Reload and verify all saved answers and uploaded file restore cleanly (AC-3)
      await pageA.reload();
      await expect(pageA.locator('[data-testid="input-couple_names"]')).toHaveValue('Emma & Liam');
      await expect(pageA.locator('[data-testid="q-day_timeline-0-title"]')).toHaveValue(
        'Getting Ready',
      );
      await expect(pageA.locator('[data-testid="file-list-venue_floorplan"]')).toContainText(
        'final-floorplan.png',
      );
      await pageA.locator('[data-testid="section-tab-1"]').click();
      await expect(pageA.locator('[data-testid="input-rehearsal_date"]')).toHaveValue('2027-06-14');
      await pageA.locator('[data-testid="section-tab-0"]').click();

      // 3. AC-4: Optimistic revision conflict handling across two tabs
      const pageB = await clientContext.newPage();
      await pageB.goto(`/en/q/${activeToken}`);
      await expect(pageB.locator('[data-testid="input-couple_names"]')).toHaveValue('Emma & Liam');

      // Tab A saves a newer revision
      await pageA.locator('[data-testid="input-couple_names"]').fill('Emma & Liam — Updated');
      await pageA.locator('[data-testid="save-draft-btn"]').click();
      await expect(pageA.locator('[data-testid="autosave-status"]')).toContainText('Saved at', {
        timeout: 10000,
      });

      // Tab B (stale revision) attempts to save -> receives CONFLICT banner without clobbering Tab A
      await pageB.locator('[data-testid="input-couple_names"]').fill('Stale Tab Overwrite');
      await pageB.locator('[data-testid="save-draft-btn"]').click();
      await expect(pageB.locator('[data-testid="draft-conflict-banner"]')).toBeVisible({
        timeout: 10000,
      });
      await pageB.close();

      // Verify Tab A's value remained intact
      await pageA.reload();
      await expect(pageA.locator('[data-testid="input-couple_names"]')).toHaveValue(
        'Emma & Liam — Updated',
      );

      // 4. AC-5: Submit questionnaire -> immediate switch to read-only completed confirmation summary
      await pageA.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(pageA.locator('[data-testid="questionnaire-completed-banner"]')).toBeVisible({
        timeout: 10000,
      });
      await expect(pageA.locator('[data-testid="questionnaire-completed-summary"]')).toContainText(
        'Emma & Liam — Updated',
      );
      await expect(pageA.locator('[data-testid="submit-questionnaire-btn"]')).not.toBeVisible();
      await expect(pageA.locator('[data-testid="file-input-venue_floorplan"]')).not.toBeVisible();

      // Desktop Axe scan in light & dark on completed state (AC-7)
      await pageA.emulateMedia({ colorScheme: 'light' });
      await expectZeroAxeViolations(pageA);
      await pageA.emulateMedia({ colorScheme: 'dark' });
      await expectZeroAxeViolations(pageA);

      // Mobile completed state check in German (/de/q/[token]) (AC-6, AC-7)
      await pageA.setViewportSize({ width: 375, height: 812 });
      await pageA.goto(`/de/q/${activeToken}`);
      await expect(pageA.locator('[data-testid="questionnaire-completed-banner"]')).toBeVisible();
      await expectNoHorizontalOverflow(pageA);
      await pageA.emulateMedia({ colorScheme: 'light' });
      await expectZeroAxeViolations(pageA);
      await pageA.emulateMedia({ colorScheme: 'dark' });
      await expectZeroAxeViolations(pageA);

      expect(activeQuestionnaireId).not.toBe('');
      const finalCookies = await clientContext.cookies();
      expect(finalCookies).toEqual([]);
    } finally {
      await clientContext.close();
    }
  });
});
