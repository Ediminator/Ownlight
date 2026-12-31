import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  isVisibleWithin,
  waitForDialogReady,
  waitForRemainingPowDwell,
} from '../helpers/e2e-visibility';
import { E2E_QT_WEDDING_TIMELINE_ID } from '../helpers/e2e-questionnaires-helper';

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

test.describe
  .serial('TASK-0085: Project Detail Questionnaires Tab, Timeline Sync & Client Timeline', () => {
  let clientId = '';
  let projectId = '';
  let questionnaireId = '';
  let revocableQuestionnaireId = '';
  let activeShareToken = '';

  const uniqueSuffix = String(Date.now());
  const clientName = `Clara Richter ${uniqueSuffix}`;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      // 1. Create isolated client
      await page.goto('/en/clients/new');
      await page.fill('[data-testid="display-name-input"]', clientName);
      await page.fill('[data-testid="given-name-input"]', 'Clara');
      await page.fill('[data-testid="family-name-input"]', 'Richter');
      await page.fill('[data-testid="email-input"]', `clara-${uniqueSuffix}@example.com`);
      await page.click('[data-testid="submit-client-btn"]');
      await expect(page).toHaveURL(/\/en\/clients\/[0-9a-f-]{36}/, { timeout: 10000 });
      clientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(clientId).not.toBe('');

      // 2. Create isolated project
      await page.goto('/en/projects?view=list');
      await page.locator('[data-testid="new-project-btn"]').first().click();
      const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
      await waitForDialogReady(newProjectDialog);
      await page.locator('[data-testid="new-project-title-input"]').fill(`Wedding ${uniqueSuffix}`);
      await page.locator('[data-testid="new-project-client-select"]').selectOption(clientId);
      await page.locator('[data-testid="new-project-type-select"]').selectOption('wedding');
      await page.locator('[data-testid="new-project-price-input"]').fill('3200.00');
      await page.locator('[data-testid="new-project-submit-btn"]').click();
      await expect(page).toHaveURL(/\/en\/projects\/[0-9a-f-]{36}/, { timeout: 10000 });
      projectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
      expect(projectId).not.toBe('');

      // 3. Add shoot session & location for timeline sync matching
      await page.locator('[data-testid="tab-shoots"]').click();
      await page.locator('[data-testid="add-shoot-btn"]').click();
      const shootDialog = page.locator('[data-testid="add-shoot-dialog"]');
      await waitForDialogReady(shootDialog);
      await page.locator('[data-testid="add-shoot-title-input"]').fill('Wedding Day Shoot');
      await page.locator('[data-testid="add-shoot-starts-at-input"]').fill('2027-06-19T09:00');
      await page.locator('[data-testid="add-shoot-timezone-input"]').fill('Europe/Berlin');
      await page.locator('[data-testid="add-shoot-submit-btn"]').click();
      await expect(shootDialog).not.toBeVisible({ timeout: 10000 });

      await page.locator('[data-testid="tab-locations"]').click();
      await page.locator('[data-testid="add-location-btn"]').click();
      const locDialog = page.locator('[data-testid="add-location-dialog"]');
      await waitForDialogReady(locDialog);
      await page.locator('[data-testid="add-location-name-input"]').fill('Rose Garden');
      await page.locator('[data-testid="add-location-submit-btn"]').click();
      await expect(locDialog).not.toBeVisible({ timeout: 10000 });

      // 4. Create & send primary timeline questionnaire
      await page.goto(`/en/projects/${projectId}/questionnaires/new`);
      await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
      await page
        .locator('[data-testid="questionnaire-template-select"]')
        .selectOption(E2E_QT_WEDDING_TIMELINE_ID);
      await page
        .locator('[data-testid="questionnaire-title-input"]')
        .fill(`Timeline Questionnaire ${uniqueSuffix}`);
      await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
      await expect(page).toHaveURL(
        new RegExp(`/en/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
        { timeout: 10000 },
      );
      questionnaireId = page.url().split('/').pop() ?? '';
      expect(questionnaireId).not.toBe('');

      await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
      const sendModal1 = page.locator('[data-testid="send-questionnaire-modal"]');
      await waitForDialogReady(sendModal1);
      await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();
      const shareInput1 = page.locator('[data-testid="sent-questionnaire-share-url"]');
      await expect(shareInput1).toBeVisible({ timeout: 10000 });
      activeShareToken = /\/q\/([A-Za-z0-9_-]+)/.exec(await shareInput1.inputValue())?.[1] ?? '';
      expect(activeShareToken).not.toBe('');
      await page.locator('[data-testid="done-send-questionnaire-btn"]').click();

      // 5. Create & send second questionnaire for Revoke Link testing
      await page.goto(`/en/projects/${projectId}/questionnaires/new`);
      await page
        .locator('[data-testid="questionnaire-template-select"]')
        .selectOption(E2E_QT_WEDDING_TIMELINE_ID);
      await page
        .locator('[data-testid="questionnaire-title-input"]')
        .fill(`Revocable Questionnaire ${uniqueSuffix}`);
      await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
      await expect(page).toHaveURL(
        new RegExp(`/en/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
        { timeout: 10000 },
      );
      revocableQuestionnaireId = page.url().split('/').pop() ?? '';
      expect(revocableQuestionnaireId).not.toBe('');

      await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
      const sendModal2 = page.locator('[data-testid="send-questionnaire-modal"]');
      await waitForDialogReady(sendModal2);
      await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();
      await expect(page.locator('[data-testid="sent-questionnaire-share-url"]')).toBeVisible({
        timeout: 10000,
      });
      await page.locator('[data-testid="done-send-questionnaire-btn"]').click();
    } finally {
      await ownerContext.close();
    }
  });

  test.afterAll(async ({ browser }) => {
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();
    try {
      if (projectId) {
        await page.goto('/en/projects?view=list');
        page.once('dialog', (dialog) => void dialog.accept());
        const trigger = page.locator(`[data-testid="project-actions-trigger-${projectId}"]`);
        if (await isVisibleWithin(trigger, 2000)) {
          await trigger.click();
          const deleteBtn = page.locator(`[data-testid="project-action-delete-${projectId}"]`);
          await expect(deleteBtn).toBeVisible();
          await deleteBtn.click();
          await expect(
            page.locator(`[data-testid="project-table-row-${projectId}"]`),
          ).not.toBeVisible({ timeout: 5000 });
        }
      }

      if (clientId) {
        await page.goto(`/en/clients/${clientId}`);
        const deleteClientBtn = page.locator('[data-testid="delete-client-btn"]');
        if (await isVisibleWithin(deleteClientBtn, 2000)) {
          await deleteClientBtn.click();
          const confirmInput = page.locator('[data-testid="erasure-confirmation-input"]');
          if (await isVisibleWithin(confirmInput, 2000)) {
            await confirmInput.fill(clientName);
            await page.locator('[data-testid="erasure-submit-btn"]').click();
            await expect(page).toHaveURL(/\/en\/clients/, { timeout: 5000 });
          }
        }
      }
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-5: unauthenticated request to /projects/[id] redirects to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();
    await unauthPage.goto(`/en/projects/${projectId}`);
    await expect(unauthPage).toHaveURL(
      new RegExp(`/en/sign-in\\?callbackUrl=%2Fen%2Fprojects%2F${projectId}`),
    );
    await unauthContext.close();
  });

  test('AC-1 & AC-3: questionnaires tab lists questionnaires, copies link, sends reminder with 24h cooldown, and revokes link', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ownerContext.newPage();

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/en/projects/${projectId}`);

      await page.locator('[data-testid="tab-questionnaires"]').click();
      await expect(page.locator('[data-testid="project-questionnaires-section"]')).toBeVisible();
      await expect(page.locator('[data-testid="new-questionnaire-btn"]')).toHaveAttribute(
        'href',
        `/en/projects/${projectId}/questionnaires/new`,
      );
      await expect(
        page.locator(`[data-testid="questionnaire-view-edit-link-${questionnaireId}"]`),
      ).toHaveAttribute('href', `/en/projects/${projectId}/questionnaires/${questionnaireId}`);

      // Copy Link -> verifies clipboard gets active /q/[token]
      await page.locator(`[data-testid="questionnaire-copy-link-btn-${questionnaireId}"]`).click();
      await expect(page.locator('[data-testid="questionnaire-action-success"]')).toBeVisible({
        timeout: 10000,
      });
      const copiedText = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedText).toContain(`/q/${activeShareToken}`);

      // Send Reminder -> succeeds first time, then triggers 24h cooldown error on second click
      await page
        .locator(`[data-testid="questionnaire-send-reminder-btn-${questionnaireId}"]`)
        .click();
      await expect(page.locator('[data-testid="questionnaire-action-success"]')).toContainText(
        'Reminder email queued',
        { timeout: 10000 },
      );

      await page
        .locator(`[data-testid="questionnaire-send-reminder-btn-${questionnaireId}"]`)
        .click();
      await expect(page.locator('[data-testid="questionnaire-action-error"]')).toContainText(
        '24 hours',
        { timeout: 10000 },
      );

      // Revoke Link on second questionnaire with dialog axe check
      await page
        .locator(`[data-testid="questionnaire-revoke-link-btn-${revocableQuestionnaireId}"]`)
        .click();
      const revokeDialog = page.locator('[data-testid="revoke-questionnaire-dialog"]');
      await waitForDialogReady(revokeDialog);
      await expectZeroAxeViolations(page);
      await page.locator('[data-testid="revoke-questionnaire-confirm-btn"]').click();
      await expect(revokeDialog).not.toBeVisible({ timeout: 10000 });
      await expect(
        page.locator(
          `[data-testid="questionnaire-link-revoked-badge-${revocableQuestionnaireId}"]`,
        ),
      ).toBeVisible();
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-1, AC-2, AC-3, AC-4, AC-6, AC-7: client submits timeline, SyncTimelineModal previews & applies in append and replace_all, Reopen & ClientTimeline in EN/DE, mobile 375px & dark/light axe', async ({
    browser,
    page,
  }) => {
    test.setTimeout(120000);

    // 1. Cookieless client fills and submits the questionnaire with repeatable timeline entries
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.185' },
    });
    const clientPage = await clientContext.newPage();
    try {
      await clientPage.goto(`/en/q/${activeShareToken}`);
      await expect(clientPage.locator('[data-testid="public-questionnaire-view"]')).toBeVisible();
      const loadedAtMs = Date.now();

      await clientPage.locator('[data-testid="input-couple_names"]').fill('Clara & Jonas');
      await clientPage.locator('[data-testid="q-day_timeline-0-time"]').fill('14:30');
      await clientPage.locator('[data-testid="q-day_timeline-0-title"]').fill('Outdoor Ceremony');
      await clientPage.locator('[data-testid="q-day_timeline-0-location"]').fill('Rose Garden');

      await clientPage.locator('[data-testid="repeatable-add-day_timeline"]').click();
      await clientPage.locator('[data-testid="q-day_timeline-1-time"]').fill('16:45');
      await clientPage.locator('[data-testid="q-day_timeline-1-title"]').fill('Sunset Portraits');

      await waitForRemainingPowDwell(loadedAtMs);
      await clientPage.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(
        clientPage.locator('[data-testid="questionnaire-completed-banner"]'),
      ).toBeVisible({ timeout: 15000 });
    } finally {
      await clientContext.close();
    }

    // 2. Owner views completed questionnaire in ProjectDetailView -> SyncTimelineModal (append + replace_all)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/en/projects/${projectId}`);
    await page.locator('[data-testid="tab-questionnaires"]').click();

    await expect(
      page.locator(`[data-testid="questionnaire-status-badge-${questionnaireId}"]`),
    ).toContainText('Completed');
    await expect(
      page.locator(`[data-testid="questionnaire-export-pdf-${questionnaireId}"]`),
    ).toHaveAttribute('href', `/api/questionnaires/${questionnaireId}/export?format=pdf`);
    await expect(
      page.locator(`[data-testid="questionnaire-export-md-${questionnaireId}"]`),
    ).toHaveAttribute('href', `/api/questionnaires/${questionnaireId}/export?format=md`);
    await expect(
      page.locator(`[data-testid="questionnaire-export-json-${questionnaireId}"]`),
    ).toHaveAttribute('href', `/api/questionnaires/${questionnaireId}/export?format=json`);

    // Open SyncTimelineModal, waitForDialogReady, run light & dark Axe scans
    await page
      .locator(`[data-testid="questionnaire-sync-timeline-btn-${questionnaireId}"]`)
      .click();
    const syncModal = page.locator('[data-testid="sync-timeline-modal"]');
    await waitForDialogReady(syncModal);

    await expect(page.locator('[data-testid="sync-timeline-shoot-timezone"]')).toContainText(
      'Europe/Berlin',
    );
    await expect(page.locator('[data-testid="sync-preview-items"]')).toContainText(
      'Outdoor Ceremony',
    );
    await expect(page.locator('[data-testid="sync-preview-items"]')).toContainText('Rose Garden');
    await expect(page.locator('[data-testid="sync-preview-items"]')).toContainText(
      'Sunset Portraits',
    );

    await page.emulateMedia({ colorScheme: 'light' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectZeroAxeViolations(page);
    await page.emulateMedia({ colorScheme: 'light' });

    // I1-U01: verify sync mode label cards meet >= 44x44px touch target
    const appendLabelBox = await page.locator('label[for="sync-mode-append-radio"]').boundingBox();
    const replaceLabelBox = await page
      .locator('label[for="sync-mode-replace-radio"]')
      .boundingBox();
    expect(appendLabelBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(replaceLabelBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // I1-V02: switching to replace_all then cancelling resets mode to append on reopen
    await page.locator('[data-testid="sync-mode-replace-all"]').check();
    await page.locator('[data-testid="sync-timeline-cancel-btn"]').click();
    await expect(syncModal).not.toBeVisible({ timeout: 5000 });
    await page
      .locator(`[data-testid="questionnaire-sync-timeline-btn-${questionnaireId}"]`)
      .click();
    await waitForDialogReady(syncModal);
    await expect(page.locator('[data-testid="sync-mode-append"]')).toBeChecked();

    // Apply in 'append' mode
    await page.locator('[data-testid="sync-timeline-confirm-btn"]').click();
    await expect(syncModal).not.toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="questionnaire-action-success"]')).toContainText(
      '2 timeline items synced',
    );

    // Switch to Shoot Timeline tab -> verify items immediately rendered and reconciled to real DB UUIDs (I1-V01)
    await page.locator('[data-testid="tab-timeline"]').click();
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText('Outdoor Ceremony');
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText('Rose Garden');
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText('Sunset Portraits');

    // I1-V01 regression check: edit a newly synced item immediately without reloading the page
    const firstEditBtn = page.locator('[data-testid^="edit-timeline-item-btn-"]').first();
    await expect(firstEditBtn).toHaveAttribute(
      'data-testid',
      /^edit-timeline-item-btn-[0-9a-f-]{36}$/,
    );
    await firstEditBtn.click();
    const editTimelineDialog = page.locator('[data-testid="edit-timeline-dialog"]');
    await waitForDialogReady(editTimelineDialog);
    await page
      .locator('[data-testid="edit-timeline-title-input"]')
      .fill('Outdoor Ceremony (Edited)');
    await page.locator('[data-testid="edit-timeline-submit-btn"]').click();
    await expect(editTimelineDialog).not.toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText(
      'Outdoor Ceremony (Edited)',
    );

    // Switch back to questionnaires tab -> verify replace_all warning & apply
    await page.locator('[data-testid="tab-questionnaires"]').click();
    await page
      .locator(`[data-testid="questionnaire-sync-timeline-btn-${questionnaireId}"]`)
      .click();
    await waitForDialogReady(syncModal);
    await page.locator('[data-testid="sync-mode-replace-all"]').check();
    await expect(page.locator('[data-testid="sync-replace-warning"]')).toContainText(
      '2 existing timeline items',
    );
    await page.locator('[data-testid="sync-timeline-confirm-btn"]').click();
    await expect(syncModal).not.toBeVisible({ timeout: 10000 });

    // Reopen for Edits (AC-3) -> emits questionnaire.reopened timeline event
    await page.locator(`[data-testid="questionnaire-reopen-btn-${questionnaireId}"]`).click();
    await expect(
      page.locator(`[data-testid="questionnaire-status-badge-${questionnaireId}"]`),
    ).toContainText('In Progress', { timeout: 10000 });

    // 3. AC-4 & AC-6: ClientTimeline shows questionnaire.sent, questionnaire.submitted, questionnaire.reopened in EN and DE
    await page.goto(`/en/clients/${clientId}`);
    await expect(page.locator('[data-event-type="questionnaire.sent"]').first()).toContainText(
      'Questionnaire sent',
    );
    await expect(page.locator('[data-event-type="questionnaire.submitted"]').first()).toContainText(
      'Questionnaire submitted',
    );
    await expect(page.locator('[data-event-type="questionnaire.reopened"]').first()).toContainText(
      'Questionnaire reopened',
    );

    // 4. AC-6 & AC-7: Mobile 375px German route in America/New_York timezone + light & dark Axe scans
    const nyDeContext = await browser.newContext({
      timezoneId: 'America/New_York',
      storageState: '.auth/owner.json',
    });
    const dePage = await nyDeContext.newPage();
    try {
      await dePage.setViewportSize({ width: 375, height: 812 });

      await dePage.goto(`/de/clients/${clientId}`);
      await expect(dePage.locator('[data-event-type="questionnaire.sent"]').first()).toContainText(
        'Fragebogen gesendet',
      );
      await expect(
        dePage.locator('[data-event-type="questionnaire.submitted"]').first(),
      ).toContainText('Fragebogen eingereicht');
      await expect(
        dePage.locator('[data-event-type="questionnaire.reopened"]').first(),
      ).toContainText('Fragebogen wieder geöffnet');
      await expectNoHorizontalOverflow(dePage);

      await dePage.goto(`/de/projects/${projectId}`);
      await dePage.locator('[data-testid="tab-questionnaires"]').click();
      await expect(dePage.locator('[data-testid="project-questionnaires-section"]')).toContainText(
        'Fragebögen',
      );
      await expectNoHorizontalOverflow(dePage);

      // Verify interactive control target size >= 24x24px on 375px mobile
      const controlSizes = await dePage.evaluate(() => {
        const els = Array.from(
          document.querySelectorAll(
            '[data-testid="project-questionnaires-section"] a, [data-testid="project-questionnaires-section"] button',
          ),
        );
        return els.map((el) => {
          const rect = el.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
      });
      for (const box of controlSizes) {
        if (box.width > 0 && box.height > 0) {
          expect(box.width).toBeGreaterThanOrEqual(24);
          expect(box.height).toBeGreaterThanOrEqual(24);
        }
      }

      await dePage.emulateMedia({ colorScheme: 'light' });
      await expectZeroAxeViolations(dePage);
      await dePage.emulateMedia({ colorScheme: 'dark' });
      await expectZeroAxeViolations(dePage);
    } finally {
      await nyDeContext.close();
    }
  });
});
