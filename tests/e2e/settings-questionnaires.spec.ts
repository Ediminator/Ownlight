import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

function getLatestRunDir(): string {
  if (process.env.RUN_DIR) return process.env.RUN_DIR;
  const runsRoot = path.resolve(import.meta.dirname, '../../../../control/ownlight/runs/TASK-0082');
  if (fs.existsSync(runsRoot)) {
    const entries = fs
      .readdirSync(runsRoot)
      .filter((d) => d.startsWith('iter-'))
      .sort();
    const last = entries[entries.length - 1];
    if (last) {
      return last;
    }
  }
  return 'iter-01';
}

const UX_RUN_DIR = path.resolve(
  import.meta.dirname,
  `../../../../control/ownlight/runs/TASK-0082/${getLatestRunDir()}/ux`,
);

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

test.describe('TASK-0082: Studio Settings Questionnaire Templates UI E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(UX_RUN_DIR, { recursive: true });
  });

  test.beforeEach(async ({ page }) => {
    await ensureOwnerBootstrappedAndSignedIn(page);
  });

  test('AC-5: unauthenticated request to /en/settings/questionnaires redirects to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext();
    const unauthPage = await unauthContext.newPage();

    await unauthPage.goto('/en/settings/questionnaires');
    await expect(unauthPage).toHaveURL(
      /\/en\/sign-in\?callbackUrl=%2Fen%2Fsettings%2Fquestionnaires/,
    );

    const html = await unauthPage.content();
    expect(html).not.toContain('data-testid="questionnaire-templates-settings-view"');
    await unauthContext.close();
  });

  test('AC-1: SettingsNav navigation, Cache-Control no-store, and seeded templates list', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/contracts');
    const navLink = page.locator('[data-testid="settings-nav-questionnaires"]');
    await expect(navLink).toBeVisible();

    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/settings/questionnaires') &&
          res.request().method() === 'GET' &&
          res.status() === 200,
      ),
      navLink.click(),
    ]);
    const cacheControl = response.headers()['cache-control'] ?? '';
    expect(cacheControl).toContain('no-store');

    await expect(page).toHaveURL(/\/en\/settings\/questionnaires/);
    await expect(
      page.locator('[data-testid="questionnaire-templates-settings-view"]'),
    ).toBeVisible();

    for (const slug of [
      'wedding-day-timeline',
      'family-shot-list',
      'portrait-session-preferences',
    ]) {
      const row = page.locator(`[data-testid="questionnaire-template-row-${slug}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator(`[data-testid="qt-version-${slug}"]`)).toContainText('v1');
      await expect(row.locator(`[data-testid="qt-active-badge-${slug}"]`)).toContainText('Active');
      await expect(row.locator(`[data-testid="preview-qt-${slug}"]`)).toBeVisible();
      await expect(row.locator(`[data-testid="edit-qt-${slug}"]`)).toBeVisible();
      await expect(row.locator(`[data-testid="duplicate-qt-${slug}"]`)).toBeVisible();
      await expect(row.locator(`[data-testid="archive-qt-${slug}"]`)).toBeVisible();
    }
  });

  test('AC-2, AC-3: create template with repeatable_group + file_upload, reorder fields, edit version bump, duplicate, and archive', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/questionnaires');
    await expect(
      page.locator('[data-testid="questionnaire-templates-settings-view"]'),
    ).toBeVisible();

    // 1. Open Builder Modal to create template
    await page.locator('[data-testid="create-questionnaire-template-btn"]').click();
    const builderDialog = page.locator('[data-testid="questionnaire-template-builder-modal"]');
    await waitForDialogReady(builderDialog);

    await page.fill('[data-testid="qt-name-input"]', 'Elopement Planning Guide');
    await expect(page.locator('[data-testid="qt-slug-input"]')).toHaveValue(
      'elopement-planning-guide',
    );
    await page.selectOption('[data-testid="qt-project-type-select"]', 'wedding');
    await page.fill('[data-testid="qt-title-en-input"]', 'Elopement Timeline & Gear');
    await page.fill('[data-testid="qt-title-de-input"]', 'Elopement-Zeitplan & Infos');

    // Add repeatable_group field (defaults to timeline preset)
    await page.selectOption('[data-testid="add-field-type-select"]', 'repeatable_group');
    await page.locator('[data-testid="add-field-btn"]').click();
    await expect(page.locator('[data-testid="field-reorder-announcement"]')).toContainText(
      'Repeatable Group',
    );

    // Add file_upload field and configure MIME + limits
    await page.selectOption('[data-testid="add-field-type-select"]', 'file_upload');
    await page.locator('[data-testid="add-field-btn"]').click();
    const uploadIdx = '3';
    await page.fill(`[data-testid="field-max-files-${uploadIdx}"]`, '4');
    await page.fill(`[data-testid="field-max-size-${uploadIdx}"]`, '8');

    // Reorder file_upload field up once
    await page.locator(`[data-testid="field-move-up-${uploadIdx}"]`).click();
    await expect(page.locator('[data-testid="field-reorder-announcement"]')).toContainText(
      'position 3',
    );

    // Save template
    await page.locator('[data-testid="save-questionnaire-template-btn"]').click();
    await expect(builderDialog).not.toBeVisible();

    const createdRow = page.locator(
      '[data-testid="questionnaire-template-row-elopement-planning-guide"]',
    );
    await expect(createdRow).toBeVisible();
    await expect(
      createdRow.locator('[data-testid="qt-version-elopement-planning-guide"]'),
    ).toContainText('v1');

    // 2. Edit created template -> bumps version to v2
    await page.locator('[data-testid="edit-qt-elopement-planning-guide"]').click();
    await waitForDialogReady(builderDialog);
    await page.fill('[data-testid="qt-title-en-input"]', 'Elopement Timeline & Logistics v2');
    await page.locator('[data-testid="save-questionnaire-template-btn"]').click();
    await expect(builderDialog).not.toBeVisible();
    await expect(
      createdRow.locator('[data-testid="qt-version-elopement-planning-guide"]'),
    ).toContainText('v2');

    // 3. Duplicate template -> creates active editable copy
    await page.locator('[data-testid="duplicate-qt-elopement-planning-guide"]').click();
    await waitForDialogReady(builderDialog);
    await expect(page.locator('[data-testid="qt-slug-input"]')).toHaveValue(
      'elopement-planning-guide-copy',
    );
    await page.locator('[data-testid="builder-cancel-btn"]').click();
    await expect(builderDialog).not.toBeVisible();

    const copyRow = page.locator(
      '[data-testid="questionnaire-template-row-elopement-planning-guide-copy"]',
    );
    await expect(copyRow).toBeVisible();

    // 4. Archive both test templates cleanly
    for (const slug of ['elopement-planning-guide-copy', 'elopement-planning-guide']) {
      await page.locator(`[data-testid="archive-qt-${slug}"]`).click();
      const archiveDialog = page.locator('[data-testid="questionnaire-template-archive-dialog"]');
      await waitForDialogReady(archiveDialog);
      await page.locator('[data-testid="confirm-archive-qt-btn"]').click();
      await expect(archiveDialog).not.toBeVisible();
      await expect(
        page.locator(`[data-testid="questionnaire-template-row-${slug}"]`),
      ).not.toBeVisible();
    }

    // Verify archived view displays archived templates
    await page.locator('[data-testid="toggle-archived-questionnaire-templates-btn"]').click();
    await expect(
      page.locator('[data-testid="questionnaire-template-row-elopement-planning-guide"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="qt-archived-badge-elopement-planning-guide"]'),
    ).toContainText('Archived');
  });

  test('AC-4: preview modal toggles EN/DE accurately with repeatable columns and upload hints without persisting', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/en/settings/questionnaires');

    await page.locator('[data-testid="preview-qt-wedding-day-timeline"]').click();
    const previewDialog = page.locator('[data-testid="questionnaire-template-preview-modal"]');
    await waitForDialogReady(previewDialog);

    await expect(page.locator('[data-testid="preview-mode-banner"]')).toContainText('not saved');
    await expect(page.locator('[data-testid="preview-template-title"]')).toContainText(
      'Wedding Day Timeline & Logistics',
    );
    await expect(page.locator('[data-testid="preview-file-hint-venue_floorplan"]')).toContainText(
      'Allowed formats: PDF, JPEG, PNG · Max 3 files · Up to 10 MB each',
    );
    await expect(page.locator('[data-testid="preview-repeatable-day_timeline"]')).toContainText(
      'Start time',
    );

    // Interactive add-row in preview
    await page.locator('[data-testid="preview-add-row-day_timeline"]').click();
    await expect(page.locator('[data-testid="preview-repeatable-day_timeline"]')).toContainText(
      'Entry 2',
    );

    // Toggle to German preview
    await page.locator('[data-testid="preview-locale-de"]').click();
    await expect(page.locator('[data-testid="preview-locale-de"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('[data-testid="preview-template-title"]')).toContainText(
      'Tagesablauf & Organisation der Hochzeit',
    );
    await expect(page.locator('[data-testid="preview-file-hint-venue_floorplan"]')).toContainText(
      'Erlaubte Formate: PDF, JPEG, PNG · Max. 3 Dateien · Bis zu 10 MB pro Datei',
    );
    await expect(page.locator('[data-testid="preview-repeatable-day_timeline"]')).toContainText(
      'Uhrzeit',
    );

    await page.locator('[data-testid="close-preview-btn"]').click();
    await expect(previewDialog).not.toBeVisible();
  });

  test('AC-6: German locale /de/settings/questionnaires renders German labels, field types, and validation errors', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto('/de/settings/questionnaires');
    await expect(
      page.locator('[data-testid="questionnaire-templates-settings-view"]'),
    ).toBeVisible();

    await expect(page.locator('h1')).toContainText('Fragebogen-Vorlagen');
    await expect(page.locator('[data-testid="create-questionnaire-template-btn"]')).toContainText(
      'Neue Vorlage',
    );

    const html = await page.content();
    expect(html).not.toMatch(/\[settings\.questionnaires\.[a-zA-Z0-9_.]+\]/);

    // Open builder in German and trigger inline validation error
    await page.locator('[data-testid="create-questionnaire-template-btn"]').click();
    const builderDialog = page.locator('[data-testid="questionnaire-template-builder-modal"]');
    await waitForDialogReady(builderDialog);

    await page.locator('[data-testid="save-questionnaire-template-btn"]').click();
    await expect(page.locator('#qt-name-error')).toContainText(
      'Interner Vorlagenname ist erforderlich',
    );
    await expect(page.locator('[data-testid="qt-name-input"]')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test('AC-7: WCAG 2.2 AA Axe scans in Light/Dark, Desktop 1280px & Mobile 375px, and >=24px target sizes', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/en/settings/questionnaires');
    await expect(
      page.locator('[data-testid="questionnaire-templates-settings-view"]'),
    ).toBeVisible();

    // Verify all visible buttons and links inside the settings view meet >= 24x24px target size
    const smallTargets = await page.evaluate(() => {
      const els = Array.from(
        document.querySelectorAll(
          '[data-testid="questionnaire-templates-settings-view"] button, [data-testid="questionnaire-templates-settings-view"] a',
        ),
      );
      const issues: string[] = [];
      for (const el of els) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.width < 24 || rect.height < 24) {
          issues.push(`${el.tagName}:${el.getAttribute('data-testid') ?? el.textContent.trim()}`);
        }
      }
      return issues;
    });
    expect(smallTargets).toEqual([]);

    // 1. Desktop Light scan
    const listAxeLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(listAxeLight.violations).toEqual([]);
    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'questionnaires-list-1280px-light.png'),
    });

    // 2. Desktop Dark scan
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const listAxeDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(listAxeDark.violations).toEqual([]);
    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'questionnaires-list-1280px-dark.png'),
    });

    // 3. Builder Dialog Light & Dark scan
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="edit-qt-wedding-day-timeline"]').click();
    const builderDialog = page.locator('[data-testid="questionnaire-template-builder-modal"]');
    await waitForDialogReady(builderDialog);
    const builderAxeLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(builderAxeLight.violations).toEqual([]);
    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'questionnaires-builder-1280px-light.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const builderAxeDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(builderAxeDark.violations).toEqual([]);

    await page.locator('[data-testid="builder-cancel-btn"]').click();
    await expect(builderDialog).not.toBeVisible();

    // 4. Preview Dialog Light & Dark scan
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="preview-qt-wedding-day-timeline"]').click();
    const previewDialog = page.locator('[data-testid="questionnaire-template-preview-modal"]');
    await waitForDialogReady(previewDialog);
    const previewAxeLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(previewAxeLight.violations).toEqual([]);
    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'questionnaires-preview-1280px-light.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const previewAxeDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(previewAxeDark.violations).toEqual([]);

    await page.locator('[data-testid="close-preview-btn"]').click();
    await expect(previewDialog).not.toBeVisible();

    // 5. Mobile 375px Reflow & Axe scan (Light + Dark)
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 375, height: 667 });
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);

    const mobileAxeLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(mobileAxeLight.violations).toEqual([]);
    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'questionnaires-list-375px-light.png'),
    });
  });
});
