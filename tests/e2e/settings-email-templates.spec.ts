import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

const E2E_CUSTOM_TEMPLATE_SLUG = 'e2e-marketing-checkin';
const E2E_DUPLICATE_TEST_SLUG = 'booking-confirmation-copy';

test.describe('TASK-0102: Email Templates Manager & Preview UI E2E', () => {
  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await context.newPage();
    try {
      await page.goto('/en/settings/emails');
      for (const slug of [E2E_CUSTOM_TEMPLATE_SLUG, E2E_DUPLICATE_TEST_SLUG]) {
        const archiveBtn = page.locator(`[data-testid="archive-email-template-${slug}"]`);
        if (await isVisibleWithin(archiveBtn, 1500)) {
          await archiveBtn.click();
          const dialog = page.locator('[data-testid="email-template-archive-dialog"]');
          await waitForDialogReady(dialog);
          await page.locator('[data-testid="confirm-archive-email-template-btn"]').click();
          await expect(dialog).not.toBeVisible();
        }
      }
    } finally {
      await context.close();
    }
  });

  test('AC-1: unauthenticated visitors redirect to sign-in and authenticated owners see all 6 seeded templates with in-memory search & filter (zero URL query params)', async ({
    browser,
    page,
  }) => {
    test.setTimeout(90000);

    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();
    try {
      await unauthPage.goto('/en/settings/emails');
      await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=%2Fen%2Fsettings%2Femails/);
      expect(await unauthPage.content()).not.toContain('data-testid="email-templates-section"');
    } finally {
      await unauthContext.close();
    }

    await page.goto('/en/settings/emails');
    const section = page.locator('[data-testid="email-templates-section"]');
    await expect(section).toBeVisible();

    const expectedStarterSlugs = [
      'booking-confirmation',
      'shoot-reminder-3-days',
      'post-shoot-thank-you',
      'questionnaire-follow-up',
      'gallery-delivery-ready',
      'seasonal-mini-sessions-checkin',
    ];

    for (const slug of expectedStarterSlugs) {
      await expect(page.locator(`[data-testid="email-template-row-${slug}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="email-template-version-${slug}"]`)).toContainText(
        'v1',
      );
      await expect(page.locator(`[data-testid="email-template-status-${slug}"]`)).toContainText(
        'Active',
      );
    }

    await expect(
      page.locator('[data-testid="email-template-category-booking-confirmation"]'),
    ).toContainText('Transactional');
    await expect(
      page.locator('[data-testid="email-template-category-seasonal-mini-sessions-checkin"]'),
    ).toContainText('Marketing');

    // In-memory category chip filter
    await page.locator('[data-testid="email-template-filter-category-marketing"]').click();
    await expect(
      page.locator('[data-testid="email-template-row-seasonal-mini-sessions-checkin"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="email-template-row-booking-confirmation"]'),
    ).toHaveCount(0);

    // Reset category filter and test in-memory search without writing to URL query params
    await page.locator('[data-testid="email-template-filter-category-all"]').click();
    const searchInput = page.locator('[data-testid="email-template-search-input"]');
    await searchInput.fill('Questionnaire');
    await expect(
      page.locator('[data-testid="email-template-row-questionnaire-follow-up"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="email-template-row-booking-confirmation"]'),
    ).toHaveCount(0);
    expect(page.url()).not.toContain('?');
    expect(page.url()).not.toContain('Questionnaire');
  });

  test('AC-2, AC-3: authors bilingual marketing template with merge-token chips, GDPR consent banner, unknown-token warning, and version increment on edit', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    await page.locator('[data-testid="create-email-template-btn"]').click();
    const editorDialog = page.locator('[data-testid="email-template-editor-modal"]');
    await waitForDialogReady(editorDialog);

    await page.locator('[data-testid="email-template-name-input"]').fill('E2E Marketing Check-In');
    await page.locator('[data-testid="email-template-slug-input"]').fill(E2E_CUSTOM_TEMPLATE_SLUG);

    // Select marketing category -> GDPR/UWG § 7 consent banner appears
    await page.locator('[data-testid="email-template-category-marketing"]').check();
    await expect(
      page.locator('[data-testid="email-template-marketing-consent-banner"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="email-template-marketing-consent-banner"]'),
    ).toContainText('UWG § 7');

    // Fill English fields with merge tokens & unknown/prototype-pollution tokens (AC-3)
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Hello {{client.name}} {{foo.bar}}');
    const bodyEn = page.locator('[data-testid="email-template-body-en-textarea"]');
    await bodyEn.fill('Update for ');
    await bodyEn.focus();
    await page.locator('[data-testid="insert-token-client.name"]').click();
    await page.locator('[data-testid="insert-token-shoot.date"]').click();
    await page.locator('[data-testid="insert-token-project.stage"]').click();
    await expect(bodyEn).toHaveValue('Update for {{client.name}}{{shoot.date}}{{project.stage}}');

    // Verify unknown token warning for {{foo.bar}} and {{__proto__}}
    await bodyEn.fill(
      'Hi {{client.name}}, your **session** on {{shoot.date}} ({{project.stage}}) {{foo.bar}} {{__proto__}}',
    );
    const unknownWarning = page.locator('[data-testid="email-template-unknown-tokens-warning"]');
    await expect(unknownWarning).toBeVisible();
    await expect(unknownWarning).toContainText('{{foo.bar}}');
    await expect(unknownWarning).toContainText('{{__proto__}}');

    // Clean up unknown tokens before saving
    await bodyEn.fill(
      'Hi {{client.name}}, your **session** on {{shoot.date}} is in {{project.stage}}.',
    );
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Hello {{client.name}}');
    await expect(unknownWarning).toHaveCount(0);

    // Switch to DE tab and populate German fields
    await page.locator('[data-testid="email-editor-tab-de"]').click();
    await page
      .locator('[data-testid="email-template-subject-de-input"]')
      .fill('Hallo {{client.name}}');
    await page
      .locator('[data-testid="email-template-body-de-textarea"]')
      .fill('Hallo {{client.name}}, Ihr **Termin** am {{shoot.date}} ist in {{project.stage}}.');

    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();

    const createdRow = page.locator(
      `[data-testid="email-template-row-${E2E_CUSTOM_TEMPLATE_SLUG}"]`,
    );
    await expect(createdRow).toBeVisible();
    await expect(
      page.locator(`[data-testid="email-template-version-${E2E_CUSTOM_TEMPLATE_SLUG}"]`),
    ).toContainText('v1');

    // Edit template and confirm version increments to v2
    await page.locator(`[data-testid="edit-email-template-${E2E_CUSTOM_TEMPLATE_SLUG}"]`).click();
    await waitForDialogReady(editorDialog);
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Updated hello {{client.name}}');
    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();

    await expect(
      page.locator(`[data-testid="email-template-version-${E2E_CUSTOM_TEMPLATE_SLUG}"]`),
    ).toContainText('v2');
  });

  test('AC-4: duplicates a template and soft-archives via accessible confirmation dialog', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    await page.locator('[data-testid="duplicate-email-template-booking-confirmation"]').click();
    const duplicatedRow = page.locator(
      `[data-testid="email-template-row-${E2E_DUPLICATE_TEST_SLUG}"]`,
    );
    await expect(duplicatedRow).toBeVisible();
    await expect(
      page.locator(`[data-testid="email-template-status-${E2E_DUPLICATE_TEST_SLUG}"]`),
    ).toContainText('Active');

    // Archive the duplicated copy
    await page.locator(`[data-testid="archive-email-template-${E2E_DUPLICATE_TEST_SLUG}"]`).click();
    const archiveDialog = page.locator('[data-testid="email-template-archive-dialog"]');
    await waitForDialogReady(archiveDialog);
    await page.locator('[data-testid="confirm-archive-email-template-btn"]').click();
    await expect(archiveDialog).not.toBeVisible();

    await expect(
      page.locator(`[data-testid="email-template-status-${E2E_DUPLICATE_TEST_SLUG}"]`),
    ).toContainText('Archived');
    await page.locator('[data-testid="email-template-filter-status-archived"]').click();
    await expect(duplicatedRow).toBeVisible();

    // I1-U02: verify Archived status badge is visible at 375px mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(
      page.locator(`[data-testid="email-template-mobile-status-${E2E_DUPLICATE_TEST_SLUG}"]`),
    ).toContainText('Archived');
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.locator('[data-testid="email-template-filter-status-all"]').click();
  });

  test('AC-5: preview modal renders Emma & Liam cleanly in Subject/Plain Text and tracking-free HTML in sandbox="" iframe across EN/DE', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/emails');

    await page.locator('[data-testid="preview-email-template-booking-confirmation"]').click();
    const previewDialog = page.locator('[data-testid="email-template-preview-modal"]');
    await waitForDialogReady(previewDialog);

    const subjectEl = page.locator('[data-testid="email-preview-subject"]');
    const textEl = page.locator('[data-testid="email-preview-text"]');
    const iframeEl = page.locator('[data-testid="email-preview-html-iframe"]');

    await expect(subjectEl).toContainText('Booking confirmed: Summer Garden Wedding');
    await expect(textEl).toContainText('Hello Emma & Liam,');
    const plainTextContent = await textEl.innerText();
    expect(plainTextContent).not.toContain('&amp;');

    await expect(iframeEl).toHaveAttribute('sandbox', '');
    const srcDocEn = (await iframeEl.getAttribute('srcdoc')) ?? '';
    expect(srcDocEn).toContain('Emma &amp; Liam');
    expect(srcDocEn).toContain('<strong>Summer Garden Wedding</strong>');
    expect(srcDocEn).not.toContain('<img');
    expect(srcDocEn).not.toContain('<script');

    // Switch to DE preview
    await page.locator('[data-testid="email-preview-locale-de"]').click();
    await expect(subjectEl).toContainText('Buchung bestätigt: Summer Garden Wedding');
    await expect(textEl).toContainText('Hallo Emma & Liam,');
    expect(await textEl.innerText()).not.toContain('&amp;');

    // Toggle HTML off -> plain-only notice
    await page.locator('[data-testid="email-preview-include-html-toggle"]').uncheck();
    await expect(page.locator('[data-testid="email-preview-plain-only-notice"]')).toBeVisible();
    await expect(iframeEl).toHaveCount(0);

    await page.locator('[data-testid="close-email-preview-btn"]').click();
    await expect(previewDialog).not.toBeVisible();
  });

  test('AC-6: German locale (/de/settings/emails) renders localized template list, editor validation & GDPR notice, and preview strings', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/de/settings/emails');

    expect(await page.getAttribute('html', 'lang')).toBe('de');
    await expect(page.locator('#email-templates-heading')).toContainText('E-Mail-Vorlagen');
    await expect(page.locator('[data-testid="create-email-template-btn"]')).toContainText(
      'Neue Vorlage',
    );
    await expect(
      page.locator('[data-testid="email-template-category-booking-confirmation"]'),
    ).toContainText('Transaktional');

    const html = await page.content();
    expect(html).not.toMatch(/\[settings\.emails\.templates\.[a-zA-Z0-9_.]+\]/);

    // Open editor modal in DE and verify validation + marketing consent banner
    await page.locator('[data-testid="create-email-template-btn"]').click();
    const editorDialog = page.locator('[data-testid="email-template-editor-modal"]');
    await waitForDialogReady(editorDialog);

    await page.locator('[data-testid="email-template-category-marketing"]').check();
    await expect(
      page.locator('[data-testid="email-template-marketing-consent-banner"]'),
    ).toContainText('DSGVO Art. 6 Abs. 1 lit. a');

    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(page.locator('[data-testid="email-editor-error-summary"]')).toBeVisible();
    // I1-U03: visible error dots appear on both EN and DE language tabs
    await expect(page.locator('[data-testid="email-editor-tab-en-error-dot"]')).toBeVisible();
    await expect(page.locator('[data-testid="email-editor-tab-de-error-dot"]')).toBeVisible();
    await expect(page.locator('#email-template-name-error')).toContainText(
      'Vorlagenname ist erforderlich.',
    );

    await page.locator('[data-testid="cancel-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();
  });

  test('AC-7: WCAG 2.2 AA Axe scans in Light/Dark, Desktop 1280px & Mobile 375px, zero overflow, and compliant target sizes in EN and DE', async ({
    page,
  }) => {
    test.setTimeout(90000);

    for (const locale of ['en', 'de'] as const) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/${locale}/settings/emails`);
      await expect(page.locator('[data-testid="email-templates-section"]')).toBeVisible();

      // I1-U01: verify zero desktop table horizontal overflow & visible row action buttons across 1024px, 1280px, 1440px
      for (const desktopWidth of [1024, 1280, 1440]) {
        await page.setViewportSize({ width: desktopWidth, height: 800 });
        const tableWrapper = page.locator('[data-testid="email-templates-table-wrapper"]');
        const tableHasOverflow = await tableWrapper.evaluate(
          (el) => el.scrollWidth > el.clientWidth,
        );
        expect(tableHasOverflow).toBe(false);

        const archiveBtnBox = await page
          .locator('[data-testid="archive-email-template-booking-confirmation"]')
          .boundingBox();
        expect(archiveBtnBox).not.toBeNull();
        if (archiveBtnBox) {
          expect(archiveBtnBox.x + archiveBtnBox.width).toBeLessThanOrEqual(desktopWidth);
        }
      }
      await page.setViewportSize({ width: 1280, height: 800 });

      // Target size check on templates section controls
      const listTargetIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const controls = Array.from(
          document.querySelectorAll(
            '[data-testid="email-templates-section"] a, [data-testid="email-templates-section"] button',
          ),
        );
        for (const el of controls) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.width < 24 || rect.height < 24) {
            issues.push(
              `small-list-control:${el.getAttribute('data-testid') ?? el.textContent.trim()}`,
            );
          }
        }
        return issues;
      });
      expect(listTargetIssues).toEqual([]);

      const pageAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(pageAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const pageAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(pageAxeDark.violations).toEqual([]);

      // Scan Editor Modal in Light & Dark
      await page.emulateMedia({ colorScheme: 'light' });
      await page
        .locator('[data-testid="edit-email-template-seasonal-mini-sessions-checkin"]')
        .click();
      const editorDialog = page.locator('[data-testid="email-template-editor-modal"]');
      await waitForDialogReady(editorDialog);

      const modalTargetIssues = await page.evaluate(() => {
        const issues: string[] = [];
        const controls = Array.from(
          document.querySelectorAll('[data-testid="email-template-editor-modal"] button'),
        );
        for (const el of controls) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.width < 24 || rect.height < 24) {
            issues.push(
              `small-modal-btn:${el.getAttribute('data-testid') ?? el.textContent.trim()}`,
            );
          }
        }
        const labeledControls = Array.from(
          document.querySelectorAll('[data-testid="email-template-editor-modal"] label'),
        ).filter((lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'));
        for (const lbl of labeledControls) {
          const rect = lbl.getBoundingClientRect();
          if (rect.width < 44 || rect.height < 44) {
            issues.push(`small-labeled-control:${lbl.getAttribute('for') ?? 'unknown'}`);
          }
        }
        return issues;
      });
      expect(modalTargetIssues).toEqual([]);

      const editorAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(editorAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const editorAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(editorAxeDark.violations).toEqual([]);

      await page.locator('[data-testid="cancel-email-template-btn"]').click();
      await expect(editorDialog).not.toBeVisible();

      // Scan Preview Modal in Light & Dark
      await page.emulateMedia({ colorScheme: 'light' });
      await page
        .locator('[data-testid="preview-email-template-seasonal-mini-sessions-checkin"]')
        .click();
      const previewDialog = page.locator('[data-testid="email-template-preview-modal"]');
      await waitForDialogReady(previewDialog);
      await expect(page.locator('[data-testid="email-preview-html-iframe"]')).toBeVisible();

      const previewAxeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(previewAxeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
      const previewAxeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(previewAxeDark.violations).toEqual([]);

      await page.locator('[data-testid="close-email-preview-btn"]').click();
      await expect(previewDialog).not.toBeVisible();

      // Mobile 375px reflow + mobile status badge + Axe check
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 375, height: 667 });
      await expect(
        page.locator('[data-testid="email-template-mobile-status-booking-confirmation"]'),
      ).toBeVisible();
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
