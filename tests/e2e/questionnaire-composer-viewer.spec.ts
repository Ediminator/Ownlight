import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { waitForDialogReady, isVisibleWithin } from '../helpers/e2e-visibility';
import { E2E_PROJECT_BOOKED_ID, E2E_PROJECT_INQUIRY_1_ID } from '../helpers/e2e-projects-helper';
import {
  E2E_COMPLETED_QUESTIONNAIRE_FILE_ID,
  E2E_COMPLETED_QUESTIONNAIRE_ID,
  E2E_QT_WEDDING_TIMELINE_ID,
} from '../helpers/e2e-questionnaires-helper';

const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

async function ensureOwnerBootstrappedAndSignedIn(page: Page): Promise<void> {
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

async function expectZeroAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe.serial('TASK-0083: Questionnaire Composer & Response Viewer UI E2E', () => {
  let draftedQuestionnaireId = '';

  test.beforeEach(async ({ page }) => {
    await ensureOwnerBootstrappedAndSignedIn(page);
  });

  test('AC-5: unauthenticated users redirect to sign-in and missing questionnaires return 404', async ({
    browser,
    page,
  }) => {
    test.setTimeout(60000);
    const unauthContext = await browser.newContext();
    const unauthPage = await unauthContext.newPage();

    await unauthPage.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/new`);
    await expect(unauthPage).toHaveURL(
      new RegExp(
        `/en/sign-in\\?callbackUrl=%2Fen%2Fprojects%2F${E2E_PROJECT_INQUIRY_1_ID}%2Fquestionnaires%2Fnew`,
      ),
    );

    await unauthPage.goto(
      `/en/projects/${E2E_PROJECT_BOOKED_ID}/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}`,
    );
    await expect(unauthPage).toHaveURL(new RegExp(`/en/sign-in\\?callbackUrl=`));
    await unauthContext.close();

    const missingRes = await page.goto(
      `/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/01920000-0000-7000-8000-000000999999`,
    );
    expect(missingRes?.status()).toBe(404);
  });

  test('AC-1, AC-2, AC-4, AC-7: compose draft from template, customize question, send modal + copyable link, reminder cooldown, revoke link, and axe light/dark', async ({
    page,
  }) => {
    test.setTimeout(90000);

    // 1. Navigate to composer
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/new`);
    await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
    await expect(page.locator('[data-testid="studio-only-notes-badge"]')).toBeVisible();

    // Verify light & dark axe compliance on Composer & breadcrumb target height >= 24px (I1-U04)
    const composerBreadcrumbHeight = await page
      .locator('[data-testid="questionnaire-composer"] nav a')
      .first()
      .boundingBox();
    expect(composerBreadcrumbHeight?.height ?? 0).toBeGreaterThanOrEqual(24);
    await page.emulateMedia({ colorScheme: 'light' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'light' });

    // Select Wedding Day Timeline template, customize metadata, verify inline sub-field error (I1-U01), and add a custom question
    await page
      .locator('[data-testid="questionnaire-template-select"]')
      .selectOption(E2E_QT_WEDDING_TIMELINE_ID);

    // Regression I1-U01: blank repeatable sub-field triggers inline aria-invalid + aria-describedby + role="alert"
    const subEnInput = page.locator('[data-testid="composer-sub-en-2-0"]');
    const origSubEn = await subEnInput.inputValue();
    await subEnInput.fill('');
    await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
    await expect(subEnInput).toHaveAttribute('aria-invalid', 'true');
    const describedById = await subEnInput.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    await expect(page.locator(`[id="${describedById ?? ''}"]`)).toHaveAttribute('role', 'alert');
    await subEnInput.fill(origSubEn);
    await page
      .locator('[data-testid="questionnaire-title-input"]')
      .fill('Emma & Liam — Custom Day-Of Timeline');
    await page.locator('[data-testid="questionnaire-due-at-input"]').fill('2027-06-10');
    await page
      .locator('[data-testid="questionnaire-internal-notes-input"]')
      .fill('Studio private note: confirm sunset angle.');

    await page.locator('[data-testid="composer-add-field-select"]').selectOption('short_text');
    await page.locator('[data-testid="composer-add-field-btn"]').click();
    const addedCard = page.locator('[data-testid="composer-field-card-4"]');
    await expect(addedCard).toBeVisible();
    await page.locator('[data-testid="composer-field-label-en-4"]').fill('First Dance Song');
    await page.locator('[data-testid="composer-field-label-de-4"]').fill('Erster Tanz Song');

    // Save Draft -> persists & redirects to /[questionnaireId]
    await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
    await expect(page).toHaveURL(
      new RegExp(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/[0-9a-f-]{36}$`),
      { timeout: 10000 },
    );
    draftedQuestionnaireId = page.url().split('/').pop() ?? '';
    expect(draftedQuestionnaireId).not.toBe('');

    // Reload to confirm persisted draft loads back in composer
    await page.reload();
    await expect(page.locator('[data-testid="questionnaire-title-input"]')).toHaveValue(
      'Emma & Liam — Custom Day-Of Timeline',
    );
    await expect(page.locator('[data-testid="composer-field-label-en-4"]')).toHaveValue(
      'First Dance Song',
    );

    // 2. Open SendQuestionnaireModal, verify mobile 375px + dark/light axe, and send
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(mobileOverflow).toBe(false);

    await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
    const sendModal = page.locator('[data-testid="send-questionnaire-modal"]');
    await waitForDialogReady(sendModal);

    // Regression I1-U03: verify Cancel button fits inside 375x812 mobile modal viewport without scrolling
    const cancelSendBox = await page
      .locator('[data-testid="cancel-send-questionnaire-btn"]')
      .boundingBox();
    expect(cancelSendBox).not.toBeNull();
    expect((cancelSendBox?.y ?? 999) + (cancelSendBox?.height ?? 0)).toBeLessThanOrEqual(812);

    await page.emulateMedia({ colorScheme: 'light' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'light' });

    await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();

    const shareUrlInput = page.locator('[data-testid="sent-questionnaire-share-url"]');
    await expect(shareUrlInput).toBeVisible({ timeout: 10000 });
    const shareUrlValue = await shareUrlInput.inputValue();
    expect(shareUrlValue).toMatch(/\/q\/[A-Za-z0-9_-]+/);

    await page.locator('[data-testid="copy-sent-link-btn"]').click();
    await page.locator('[data-testid="done-send-questionnaire-btn"]').click();

    // Transitions to QuestionnaireResponseViewer in 'sent' status
    await expect(page.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="viewer-status-badge"]')).toContainText('Sent');

    // 3. Copy Link, Send Reminder (24h cooldown), and Revoke Link (AC-4)
    await page.locator('[data-testid="copy-share-link-btn"]').click();
    await expect(page.locator('[data-testid="viewer-share-url-input"]')).toHaveValue(
      new RegExp('/q/[A-Za-z0-9_-]+'),
    );

    await page.locator('[data-testid="send-reminder-btn"]').click();
    await expect(page.locator('[data-testid="viewer-reminder-count"]')).toHaveText('1', {
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="reminder-cooldown-notice"]')).toBeVisible();
    await expect(page.locator('[data-testid="send-reminder-btn"]')).toBeDisabled();

    // Revoke Link via confirmation dialog
    await page.locator('[data-testid="revoke-link-btn"]').click();
    const revokeDialog = page.locator('[data-testid="revoke-confirm-dialog"]');
    await waitForDialogReady(revokeDialog);
    await expectZeroAxeViolations(page);
    await page.locator('[data-testid="confirm-revoke-btn"]').click();
    await expect(revokeDialog).not.toBeVisible();
    await expect(page.locator('[data-testid="copy-share-link-btn"]')).not.toBeVisible();
    await expect(page.locator('[data-testid="revoke-link-btn"]')).not.toBeVisible();
  });

  test('AC-3, AC-4, AC-6, AC-7: completed QuestionnaireResponseViewer renders answers, repeatable table, file link, Art. 15(4) notice, exports, reopen flow, DE locale, and axe in America/New_York timezone', async ({
    browser,
    page,
  }) => {
    test.setTimeout(90000);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(
      `/en/projects/${E2E_PROJECT_BOOKED_ID}/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}`,
    );

    await expect(page.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible();
    const viewerBreadcrumbBox = await page
      .locator('[data-testid="questionnaire-response-viewer"] nav a')
      .first()
      .boundingBox();
    expect(viewerBreadcrumbBox?.height ?? 0).toBeGreaterThanOrEqual(24);
    await expect(page.locator('[data-testid="questionnaire-composer"]')).not.toBeVisible();
    await expect(page.locator('[data-testid="schema-locked-badge"]')).toBeVisible();
    await expect(page.locator('[data-testid="art15-redaction-notice"]')).toContainText(
      'GDPR Art. 15(4)',
    );
    await expect(page.locator('[data-testid="repeatable-table-day_timeline"]')).toContainText(
      'Venue Setup & Lighting Check',
    );

    const fileLink = page.locator(
      `[data-testid="download-file-${E2E_COMPLETED_QUESTIONNAIRE_FILE_ID}"]`,
    );
    await expect(fileLink).toHaveAttribute(
      'href',
      `/api/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}/files/${E2E_COMPLETED_QUESTIONNAIRE_FILE_ID}`,
    );

    // Verify authenticated file download & PDF/MD/JSON export endpoints return 200 OK
    const fileRes = await page.request.get(
      `/api/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}/files/${E2E_COMPLETED_QUESTIONNAIRE_FILE_ID}`,
    );
    expect(fileRes.status()).toBe(200);

    for (const fmt of ['pdf', 'md', 'json']) {
      const exportLink = page.locator(`[data-testid="export-${fmt}-link"]`);
      await expect(exportLink).toHaveAttribute(
        'href',
        `/api/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}/export?format=${fmt}`,
      );
      const exportRes = await page.request.get(
        `/api/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}/export?format=${fmt}`,
      );
      expect(exportRes.status()).toBe(200);
    }

    // Light & dark axe on ResponseViewer
    await page.emulateMedia({ colorScheme: 'light' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'light' });

    // German (/de) route verification (AC-6) + America/New_York timezone check
    const nyContext = await browser.newContext({
      timezoneId: 'America/New_York',
      storageState: await page.context().storageState(),
    });
    const dePage = await nyContext.newPage();
    await dePage.setViewportSize({ width: 375, height: 812 });

    await dePage.goto(`/de/projects/${E2E_PROJECT_INQUIRY_1_ID}/questionnaires/new`);
    await expect(dePage.locator('[data-testid="studio-only-notes-badge"]')).toContainText(
      'Nur für Studio',
    );
    await expect(dePage.locator('[data-testid="save-questionnaire-draft-btn"]')).toContainText(
      'Als Entwurf speichern',
    );
    await expectZeroAxeViolations(dePage);

    await dePage.goto(
      `/de/projects/${E2E_PROJECT_BOOKED_ID}/questionnaires/${E2E_COMPLETED_QUESTIONNAIRE_ID}`,
    );
    await expect(dePage.locator('[data-testid="art15-redaction-notice"]')).toContainText(
      'DSGVO Art. 15',
    );
    await expect(dePage.locator('[data-testid="export-pdf-link"]')).toContainText(
      'PDF exportieren',
    );
    await expectZeroAxeViolations(dePage);
    await nyContext.close();

    // Reopen for Edits (AC-4): completed -> in_progress while preserving submitted_answers
    await page.locator('[data-testid="reopen-questionnaire-btn"]').click();
    const reopenDialog = page.locator('[data-testid="reopen-confirm-dialog"]');
    await waitForDialogReady(reopenDialog);
    await expectZeroAxeViolations(page);
    await page.locator('[data-testid="confirm-reopen-btn"]').click();
    await expect(reopenDialog).not.toBeVisible();

    await expect(page.locator('[data-testid="viewer-status-badge"]')).toContainText('In Progress');
    await expect(page.locator('[data-testid="repeatable-table-day_timeline"]')).toContainText(
      'Venue Setup & Lighting Check',
    );
  });
});
