import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import { E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { waitForDialogReady } from '../helpers/e2e-visibility';

async function triggerExportDownload(
  page: import('@playwright/test').Page,
): Promise<import('@playwright/test').Download> {
  const downloadPromise = page.waitForEvent('download');
  await page.click('[data-testid="export-submit-btn"]');
  const passwordInput = page.locator('[data-testid="export-password-input"]');
  const outcome = await Promise.race([
    downloadPromise.then((download) => ({ type: 'download' as const, download })),
    passwordInput.waitFor({ state: 'visible', timeout: 5000 }).then(
      () => ({ type: 'reauth' as const }),
      () => ({ type: 'timeout' as const }),
    ),
  ]);
  if (outcome.type === 'download') {
    return outcome.download;
  }
  if (outcome.type === 'reauth') {
    await passwordInput.fill(E2E_OWNER_PASSWORD);
    await page.click('[data-testid="export-reauth-submit-btn"]');
  }
  return await downloadPromise;
}

async function createTestClient(
  page: import('@playwright/test').Page,
  name: string,
  locale = 'en',
): Promise<string> {
  await page.goto(`/${locale}/clients/new`);
  await page.fill('[data-testid="display-name-input"]', name);
  await page.fill('[data-testid="given-name-input"]', 'Alice');
  await page.fill('[data-testid="family-name-input"]', 'DSAR');
  await page.fill('[data-testid="email-input"]', `dsar-${String(Date.now())}@example.com`);
  await page.click('[data-testid="submit-client-btn"]');
  await expect(page).toHaveURL(new RegExp(`/${locale}/clients/[0-9a-f-]{36}`));
  const url = page.url();
  const match = /\/clients\/([0-9a-f-]{36})/.exec(url);
  const clientId = match?.[1];
  if (!clientId) throw new Error('Could not parse clientId from URL');
  return clientId;
}

test.describe('TASK-0015: DSAR Data Export E2E (AC-9 to AC-12)', () => {
  test('AC-9 & AC-10: Export dialog workflow, review notice, locale translation, and file downloads in JSON & HTML', async ({
    page,
  }) => {
    // 1. Create client and navigate to profile in English
    const clientId = await createTestClient(page, 'Export Test Client EN', 'en');
    await page.goto(`/en/clients/${clientId}`);

    // Locate contact export button
    const exportBtn = page.locator('[data-testid^="export-contact-btn-"]').first();
    await expect(exportBtn).toBeVisible();
    await exportBtn.click();

    // Dialog is visible
    const dialog = page.locator('[data-testid="export-data-dialog"]');
    await expect(dialog).toBeVisible();

    // AC-9: Art. 15(4) review notice is prominently displayed
    const reviewNotice = page.locator('[data-testid="export-review-notice"]');
    await expect(reviewNotice).toBeVisible();
    await expect(reviewNotice).toContainText('Third-party data review required (Art. 15(4) GDPR)');

    // Format buttons present
    const htmlBtn = page.locator('[data-testid="export-format-html-btn"]');
    const jsonBtn = page.locator('[data-testid="export-format-json-btn"]');
    await expect(htmlBtn).toBeVisible();
    await expect(jsonBtn).toBeVisible();

    // Trigger JSON download
    await jsonBtn.click();

    const jsonDownload = await triggerExportDownload(page);

    // Verify downloaded filename structure: ownlight-data-export-<uuid>-<YYYY-MM-DD>.json
    const jsonFilename = jsonDownload.suggestedFilename();
    expect(jsonFilename).toMatch(/^ownlight-data-export-[0-9a-f-]{36}-\d{4}-\d{2}-\d{2}\.json$/);

    // Dialog auto-closes after download starts
    await expect(dialog).not.toBeVisible();

    // I3-U02: Open dialog and verify focus restoration to trigger button on Cancel
    await exportBtn.click();
    await expect(dialog).toBeVisible();
    await page.click('[data-testid="export-cancel-btn"]');
    await expect(dialog).not.toBeVisible();
    await expect(exportBtn).toBeFocused();

    // I3-U02: Open dialog and verify focus restoration to trigger button on Escape
    await exportBtn.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(exportBtn).toBeFocused();

    // 2. Open dialog again for HTML export in German
    await page.goto(`/de/clients/${clientId}`);
    const exportBtnDe = page.locator('[data-testid^="export-contact-btn-"]').first();
    await exportBtnDe.click();

    const dialogDe = page.locator('[data-testid="export-data-dialog"]');
    await expect(dialogDe).toBeVisible();

    // AC-10: All strings come from de.json
    await expect(dialogDe).toContainText('Personenbezogene Daten exportieren');
    await expect(dialogDe).toContainText(
      'Prüfung auf Drittpersonendaten erforderlich (Art. 15 Abs. 4 DSGVO)',
    );
    await expect(dialogDe).toContainText('Druckbares Dokument (HTML)');
    await expect(dialogDe).toContainText('Maschinenlesbare Daten (JSON)');

    // AC-10: Select German locale for export document
    await page.selectOption('[data-testid="export-locale-select"]', 'de');

    // Trigger HTML download in German
    const htmlDownload = await triggerExportDownload(page);

    const htmlFilename = htmlDownload.suggestedFilename();
    expect(htmlFilename).toMatch(/^ownlight-data-export-[0-9a-f-]{36}-\d{4}-\d{2}-\d{2}\.html$/);

    // Save HTML content to test axe on the rendered document (AC-11)
    const downloadPath = await htmlDownload.path();
    if (downloadPath) {
      const htmlContent = fs.readFileSync(downloadPath, 'utf8');
      expect(htmlContent).toContain('<html lang="de">');
      expect(htmlContent).toContain('Datenauskunft');
      expect(htmlContent).not.toMatch(/<script\b/i);
    }
  });

  test('AC-11: WCAG 2.2 AA Axe accessibility audit on dialog and exported HTML document', async ({
    page,
  }) => {
    const clientId = await createTestClient(page, 'A11y Audit Client', 'en');
    await page.goto(`/en/clients/${clientId}`);

    // Open export dialog
    await page.click('[data-testid^="export-contact-btn-"]');
    const dialog = page.locator('[data-testid="export-data-dialog"]');
    await expect(dialog).toBeVisible();
    await waitForDialogReady(dialog);

    // Axe audit on export dialog
    const dialogScan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();

    const criticalOrSerious = dialogScan.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(
      criticalOrSerious,
      `Axe accessibility violations in ExportDataDialog:\n${JSON.stringify(criticalOrSerious, null, 2)}`,
    ).toEqual([]);

    // Trigger HTML download
    const download = await triggerExportDownload(page);

    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    if (downloadPath) {
      const htmlContent = fs.readFileSync(downloadPath, 'utf8');

      // Load the generated HTML into a new blank page context to audit accessibility
      const newPage = await page.context().newPage();
      await newPage.setContent(htmlContent);

      const htmlScan = await new AxeBuilder({ page: newPage })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();

      const htmlViolations = htmlScan.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious',
      );
      expect(
        htmlViolations,
        `Axe accessibility violations in generated HTML export:\n${JSON.stringify(htmlViolations, null, 2)}`,
      ).toEqual([]);

      // I3-U01: Verify mobile viewport (375x812) has zero scrollable-region-focusable violations
      await newPage.setViewportSize({ width: 375, height: 812 });
      const mobileScan = await new AxeBuilder({ page: newPage })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();

      const mobileViolations = mobileScan.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious',
      );
      expect(
        mobileViolations,
        `Axe accessibility violations in mobile HTML export:\n${JSON.stringify(mobileViolations, null, 2)}`,
      ).toEqual([]);

      await newPage.close();
    }
  });

  test('AC-12: 320px responsive viewport and touch targets >= 24px', async ({ page }) => {
    const clientId = await createTestClient(page, 'Responsive DSAR Client', 'en');

    // Test at 320px mobile viewport
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/en/clients/${clientId}`);

    // Check no horizontal scrollbar on client profile at 320px
    const profileHasOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth;
    });
    expect(profileHasOverflow).toBe(false);

    // Open export dialog
    const exportBtn = page.locator('[data-testid^="export-contact-btn-"]').first();
    await exportBtn.click();

    const dialog = page.locator('[data-testid="export-data-dialog"]');
    await expect(dialog).toBeVisible();

    // Check no horizontal scroll inside dialog at 320px
    const dialogHasOverflow = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="export-data-dialog"]');
      if (!el) return false;
      return el.scrollWidth > el.clientWidth;
    });
    expect(dialogHasOverflow).toBe(false);

    // Verify touch target dimensions (>= 24px x 24px per WCAG 2.2 AA SC 2.5.8)
    const targets = [
      page.locator('[data-testid="export-format-html-btn"]'),
      page.locator('[data-testid="export-format-json-btn"]'),
      page.locator('[data-testid="export-locale-select"]'),
      page.locator('[data-testid="export-cancel-btn"]'),
      page.locator('[data-testid="export-submit-btn"]'),
    ];

    for (const target of targets) {
      const box = await target.boundingBox();
      expect(box, 'Element must have visible bounding box').toBeTruthy();
      if (box) {
        expect(box.width).toBeGreaterThanOrEqual(24);
        expect(box.height).toBeGreaterThanOrEqual(24);
      }
    }

    await page.click('[data-testid="export-cancel-btn"]');
    await expect(dialog).not.toBeVisible();
  });
});
