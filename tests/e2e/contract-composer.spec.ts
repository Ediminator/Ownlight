import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_PROJECT_BOOKED_ID, E2E_PROJECT_INQUIRY_1_ID } from '../helpers/e2e-projects-helper';
import { E2E_PACKAGE_WEDDING_ID, E2E_CATALOGUE_ITEM_1_ID } from '../helpers/e2e-proposals-helper';
import {
  E2E_CONTRACT_TEMPLATE_PORTRAIT_ID,
  E2E_CONTRACT_TEMPLATE_WEDDING_ID,
  E2E_COUNTERSIGN_CONTRACT_ID,
} from '../helpers/e2e-contracts-helper';

const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

function getLatestRunDir(): string {
  if (process.env.RUN_DIR) return process.env.RUN_DIR;
  const runsRoot = path.resolve(import.meta.dirname, '../../../../control/ownlight/runs/TASK-0069');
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

const RUN_DIR_PARAM = getLatestRunDir();
const UX_RUN_DIR = path.resolve(
  import.meta.dirname,
  `../../../../control/ownlight/runs/TASK-0069/${RUN_DIR_PARAM}/ux`,
);

async function ensureOwnerBootstrappedAndSignedIn(page: import('@playwright/test').Page) {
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

test.describe.serial('TASK-0069: Contract Composer Project Workspace UI E2E', () => {
  let createdProjectId = '';
  let savedDraftContractId = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(90000);
    fs.mkdirSync(UX_RUN_DIR, { recursive: true });

    const page = await browser.newPage();
    await ensureOwnerBootstrappedAndSignedIn(page);

    // Create an isolated project via UI
    await page.goto('/en/projects?view=list');
    const newProjectBtn = page.locator('[data-testid="new-project-btn"]').first();
    await expect(newProjectBtn).toBeVisible({ timeout: 10000 });
    await newProjectBtn.click();

    await expect(page.locator('[data-testid="new-project-dialog"]')).toBeVisible();
    await page
      .locator('[data-testid="new-project-title-input"]')
      .fill('Contract Composer E2E Wedding');
    await page.locator('[data-testid="new-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="new-project-price-input"]').fill('2800.00');
    await page.locator('[data-testid="new-project-submit-btn"]').click();

    await expect(page).toHaveURL(/\/en\/projects\/[0-9a-f-]{36}/, { timeout: 10000 });
    createdProjectId = page.url().split('/').pop()?.split('?')[0] ?? '';
    expect(createdProjectId).not.toBe('');

    // Compose, send, and accept a proposal so Proposal-to-Contract bridge has real accepted data
    await page.goto(`/en/projects/${createdProjectId}/proposals/new`);
    await expect(page.locator('[data-testid="proposal-builder-view"]')).toBeVisible({
      timeout: 10000,
    });
    await page.locator('[data-testid="package-select"]').selectOption(E2E_PACKAGE_WEDDING_ID);
    await page
      .locator('[data-testid="catalogue-addon-select"]')
      .selectOption(E2E_CATALOGUE_ITEM_1_ID);
    await page.locator('[data-testid="add-catalogue-addon-btn"]').click();

    await page.locator('[data-testid="save-draft-btn"]').click();
    await expect(page).toHaveURL(
      new RegExp(`.*/projects/${createdProjectId}/proposals/[0-9a-f-]{36}`),
      { timeout: 10000 },
    );

    await page.locator('[data-testid="open-send-proposal-btn"]').click();
    const sendProposalModal = page.locator('[data-testid="send-proposal-modal"]');
    await waitForDialogReady(sendProposalModal);
    await page.locator('[data-testid="send-recipient-email-input"]').fill('client@example.com');
    await page.locator('[data-testid="submit-send-proposal-btn"]').click();

    const tokenUrl = await page.locator('[data-testid="proposal-token-url"]').inputValue();
    expect(tokenUrl).toContain('/p/');
    await page.locator('[data-testid="done-send-modal-btn"]').click();

    // Accept the proposal as the client in a fresh unauthenticated context
    const clientCtx = await browser.newContext();
    const clientPage = await clientCtx.newPage();
    await clientPage.goto(tokenUrl);
    await expect(clientPage.locator('[data-testid="public-proposal-view"]')).toBeVisible({
      timeout: 10000,
    });
    await clientPage.locator('[data-testid="accept-proposal-btn"]').click();
    const acceptModal = clientPage.locator('[data-testid="accept-proposal-dialog"]');
    await waitForDialogReady(acceptModal);
    await clientPage.locator('[data-testid="accepted-name-input"]').fill('Emma Watson');
    await clientPage.locator('[data-testid="accepted-email-input"]').fill('emma@example.com');
    await clientPage.locator('[data-testid="agreement-checkbox"]').check();
    await clientPage.locator('[data-testid="confirm-accept-btn"]').click();
    await expect(clientPage.locator('[data-testid="proposal-accepted-banner"]')).toBeVisible({
      timeout: 10000,
    });

    await clientCtx.close();
    await page.close();
  });

  test.afterAll(async ({ browser }) => {
    if (!createdProjectId) return;
    const page = await browser.newPage();
    try {
      await ensureOwnerBootstrappedAndSignedIn(page);
      await page.goto('/en/projects?view=list');
      page.once('dialog', (dialog) => void dialog.accept());
      const trigger = page.locator(`[data-testid="project-actions-trigger-${createdProjectId}"]`);
      if (await isVisibleWithin(trigger, 3000)) {
        await trigger.click();
        const deleteBtn = page.locator(`[data-testid="project-action-delete-${createdProjectId}"]`);
        await expect(deleteBtn).toBeVisible();
        await deleteBtn.click();
        await expect(
          page.locator(`[data-testid="project-table-row-${createdProjectId}"]`),
        ).not.toBeVisible();
      }
    } finally {
      await page.close();
    }
  });

  test.beforeEach(async ({ page }) => {
    await ensureOwnerBootstrappedAndSignedIn(page);
  });

  test('AC-7: Unauthenticated visitor to contract composer is redirected to sign-in', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext();
    const unauthPage = await unauthContext.newPage();

    await unauthPage.goto(`/en/projects/${E2E_PROJECT_INQUIRY_1_ID}/contracts/new`);
    await expect(unauthPage).toHaveURL(/\/en\/sign-in\?callbackUrl=.*contracts%2Fnew/);

    const bodyText = await unauthPage.content();
    expect(bodyText).not.toContain('data-testid="contract-composer"');

    await unauthContext.close();
  });

  test('AC-1, AC-2, AC-3, AC-4: Template selection, proposal bridge, live merge overrides, and draft save', async ({
    page,
  }) => {
    test.setTimeout(90000);

    await page.goto(`/en/projects/${createdProjectId}/contracts/new`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();
    await expect(page.locator('[data-testid="contract-status-badge"]')).toContainText('Draft');

    // AC-2: Select portrait template -> clauses & project type badge update
    const templateSelect = page.locator('[data-testid="contract-template-select"]');
    await templateSelect.selectOption(E2E_CONTRACT_TEMPLATE_PORTRAIT_ID);
    await expect(page.locator('[data-testid="contract-clauses-editor"]')).toContainText(
      'Portrait Session Agreement',
    );
    await expect(page.locator('[data-testid="selected-template-project-type"]')).toContainText(
      'Portrait',
    );

    // AC-2: Switch to wedding template -> clauses & project type badge match wedding template
    await templateSelect.selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
    await expect(page.locator('[data-testid="contract-clauses-editor"]')).toContainText(
      'Wedding Photography Agreement',
    );
    await expect(page.locator('[data-testid="selected-template-project-type"]')).toContainText(
      'Wedding',
    );

    // AC-1: Click "Generate from Accepted Proposal"
    await page.locator('[data-testid="generate-from-proposal-btn"]').click();
    await expect(page.locator('[data-testid="proposal-bridge-success"]')).toBeVisible();
    await expect(page.locator('[data-testid="merge-override-package-name"]')).toHaveValue(
      'Intimate Wedding Story',
    );
    await expect(page.locator('[data-testid="merge-override-package-deliverables"]')).toContainText(
      '8 Hours Continuous Coverage',
    );
    await expect(page.locator('[data-testid="merge-override-package-addons"]')).toContainText(
      'Extra Photography Hour',
    );
    await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
      'Intimate Wedding Story',
    );
    await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText('3,050.00');

    // AC-3: Adjust custom shoot note override -> live preview updates in real time
    const notesOverride = page.locator('[data-testid="merge-override-project-notes"]');
    await notesOverride.fill('Golden hour couple portraits at 19:15 by the lake.');
    await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
      'Golden hour couple portraits at 19:15 by the lake.',
    );

    // I1-U01 regression: Reset override button target size >= 24x24 CSS px
    const resetBtn = page.locator('[data-testid="reset-override-project-notes"]');
    await expect(resetBtn).toBeVisible();
    const resetBox = await resetBtn.boundingBox();
    expect(resetBox).not.toBeNull();
    if (resetBox) {
      expect(resetBox.height).toBeGreaterThanOrEqual(24);
      expect(resetBox.width).toBeGreaterThanOrEqual(24);
    }

    // AC-3: Safe **bold** spans render as <strong> in live preview & client preview without XSS
    let alertTriggered = false;
    page.on('dialog', (d) => {
      alertTriggered = true;
      void d.dismiss();
    });
    const clausesEditor = page.locator('[data-testid="contract-clauses-editor"]');
    const originalClauses = await clausesEditor.inputValue();
    await clausesEditor.fill(
      '# **Wedding** Agreement\n\nBetween **Lumière Photo & Film Studio** and **{{client.name}}**.\n- **Project**: {{project.title}}\n<script>alert(1)</script>',
    );
    const livePreview = page.locator('[data-testid="live-agreement-preview"]');
    await expect(
      livePreview.locator('strong', { hasText: 'Lumière Photo & Film Studio' }),
    ).toBeVisible();
    await expect(livePreview.locator('strong', { hasText: 'Project' })).toBeVisible();
    await expect(livePreview).not.toContainText('**Project**');
    await expect(livePreview).toContainText('<script>alert(1)</script>');

    await page.locator('[data-testid="preview-as-client-btn"]').click();
    const boldPreviewModal = page.locator('[data-testid="client-preview-modal"]');
    await waitForDialogReady(boldPreviewModal);
    const clientPreviewBody = page.locator('[data-testid="client-preview-body"]');
    await expect(
      clientPreviewBody.locator('strong', { hasText: 'Lumière Photo & Film Studio' }),
    ).toBeVisible();
    await expect(clientPreviewBody).not.toContainText('**Project**');
    await expect(clientPreviewBody).toContainText('<script>alert(1)</script>');
    expect(alertTriggered).toBe(false);
    await page.locator('[data-testid="close-client-preview-btn"]').click();
    await expect(boldPreviewModal).not.toBeVisible();

    await clausesEditor.fill(originalClauses);

    // AC-4: Save Draft -> redirects to /projects/[id]/contracts/[contractId] keeping Draft status
    await page.locator('[data-testid="save-draft-btn"]').click();
    await expect(page).toHaveURL(
      new RegExp(`.*/projects/${createdProjectId}/contracts/[0-9a-f-]{36}`),
      { timeout: 10000 },
    );
    savedDraftContractId = page.url().split('/').pop()?.split('?')[0] ?? '';
    expect(savedDraftContractId).not.toBe('');

    await expect(page.locator('[data-testid="contract-status-badge"]')).toContainText('Draft');
    await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
      'Golden hour couple portraits at 19:15 by the lake.',
    );
  });

  test('AC-8: German locale renders complete contract composer UI with zero missing translation keys', async ({
    page,
  }) => {
    test.setTimeout(90000);

    await page.goto(`/de/projects/${createdProjectId}/contracts/new`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

    const content = await page.content();
    expect(content).not.toContain('contracts.composer.');

    await expect(page.locator('h1')).toContainText('Vertrags-Editor');
    await expect(page.locator('[data-testid="generate-from-proposal-btn"]')).toContainText(
      'Aus angenommenem Angebot übernehmen',
    );
    await expect(page.locator('[data-testid="save-draft-btn"]')).toContainText('Entwurf speichern');
    await expect(page.locator('[data-testid="open-send-contract-btn"]')).toContainText(
      'An Kunden senden',
    );

    // I1-U02 regression: Breadcrumb nav & modal Close button accessible names are localized in German
    await expect(page.locator('nav[aria-label="Navigationspfad"]')).toBeVisible();
    await page.locator('[data-testid="preview-as-client-btn"]').click();
    const previewModal = page.locator('[data-testid="client-preview-modal"]');
    await waitForDialogReady(previewModal);
    await expect(
      previewModal.getByRole('button', { name: 'Schließen', exact: true }),
    ).toBeVisible();
    await page.locator('[data-testid="close-client-preview-btn"]').click();
    await expect(previewModal).not.toBeVisible();
  });

  test('AC-9: WCAG 2.2 AA Axe audit across light/dark, desktop/mobile viewports, and open dialogs', async ({
    page,
  }) => {
    test.setTimeout(90000);
    expect(savedDraftContractId).not.toBe('');

    // 1. Desktop Light (1280x800)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`/en/projects/${createdProjectId}/contracts/${savedDraftContractId}`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

    const axeDesktopLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeDesktopLight.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'contract-composer-1280px-light.png'),
    });

    // 2. Desktop Dark (1280x800)
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const axeDesktopDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeDesktopDark.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'contract-composer-1280px-dark.png'),
    });

    // 3. Client Preview Modal Axe Scan
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="preview-as-client-btn"]').click();
    const previewModal = page.locator('[data-testid="client-preview-modal"]');
    await waitForDialogReady(previewModal);

    const axePreviewModal = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axePreviewModal.violations).toEqual([]);
    await page.locator('[data-testid="close-client-preview-btn"]').click();
    await expect(previewModal).not.toBeVisible();

    // 4. Send Contract Modal Axe Scan (Light & Dark)
    await page.locator('[data-testid="open-send-contract-btn"]').click();
    const sendModal = page.locator('[data-testid="send-contract-modal"]');
    await waitForDialogReady(sendModal);

    const axeSendLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeSendLight.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'send-contract-modal-1280px-light.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const axeSendDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeSendDark.violations).toEqual([]);

    await page.locator('[data-testid="cancel-send-contract-btn"]').click();
    await expect(sendModal).not.toBeVisible();

    // 5. Mobile 375px Reflow & Axe Scan in EN and DE
    for (const loc of ['en', 'de']) {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.emulateMedia({ colorScheme: loc === 'de' ? 'dark' : 'light' });
      await page.goto(`/${loc}/projects/${createdProjectId}/contracts/${savedDraftContractId}`);
      await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);

      // I1-U04 regression: Proposal Bridge button fits within 375px viewport
      const proposalBridgeBtn = page.locator('[data-testid="generate-from-proposal-btn"]');
      const bridgeBox = await proposalBridgeBtn.boundingBox();
      expect(bridgeBox).not.toBeNull();
      if (bridgeBox) {
        expect(bridgeBox.x).toBeGreaterThanOrEqual(0);
        expect(bridgeBox.x + bridgeBox.width).toBeLessThanOrEqual(375);
      }

      // I1-U01 regression in DE/EN: Reset override target size >= 24x24 CSS px
      const mobileResetBox = await page
        .locator('[data-testid="reset-override-project-notes"]')
        .boundingBox();
      expect(mobileResetBox).not.toBeNull();
      if (mobileResetBox) {
        expect(mobileResetBox.height).toBeGreaterThanOrEqual(24);
        expect(mobileResetBox.width).toBeGreaterThanOrEqual(24);
      }

      // I2-U01 regression in DE/EN at 375px: no horizontal overflow in inspector scroll container and reset button / textarea fit inside container
      const scrollContainer = page.locator('[data-testid="merge-overrides-scroll-container"]');
      const scrollMetrics = await scrollContainer.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(scrollMetrics.scrollWidth).toBeLessThanOrEqual(scrollMetrics.clientWidth);

      const containerBox = await scrollContainer.boundingBox();
      const textareaBox = await page
        .locator('[data-testid="merge-override-project-notes"]')
        .boundingBox();
      expect(containerBox).not.toBeNull();
      if (containerBox && mobileResetBox && textareaBox) {
        expect(mobileResetBox.x + mobileResetBox.width).toBeLessThanOrEqual(
          containerBox.x + containerBox.width + 1,
        );
        expect(textareaBox.x + textareaBox.width).toBeLessThanOrEqual(
          containerBox.x + containerBox.width + 1,
        );
      }

      const axeMobile = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(axeMobile.violations).toEqual([]);

      await page.screenshot({
        path: path.join(UX_RUN_DIR, `contract-composer-375px-${loc}.png`),
      });
    }

    // I2-U01 regression at 1440x900 in German: overridden fields do not clip Reset button or textarea border
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`/de/projects/${createdProjectId}/contracts/${savedDraftContractId}`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

    const desktopScrollContainer = page.locator('[data-testid="merge-overrides-scroll-container"]');
    const desktopScrollMetrics = await desktopScrollContainer.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(desktopScrollMetrics.scrollWidth).toBeLessThanOrEqual(desktopScrollMetrics.clientWidth);

    const desktopContainerBox = await desktopScrollContainer.boundingBox();
    const desktopResetBox = await page
      .locator('[data-testid="reset-override-project-notes"]')
      .boundingBox();
    const desktopTextareaBox = await page
      .locator('[data-testid="merge-override-project-notes"]')
      .boundingBox();
    expect(desktopContainerBox).not.toBeNull();
    if (desktopContainerBox && desktopResetBox && desktopTextareaBox) {
      expect(desktopResetBox.x + desktopResetBox.width).toBeLessThanOrEqual(
        desktopContainerBox.x + desktopContainerBox.width + 1,
      );
      expect(desktopTextareaBox.x + desktopTextareaBox.width).toBeLessThanOrEqual(
        desktopContainerBox.x + desktopContainerBox.width + 1,
      );
    }

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'contract-composer-1440px-de.png'),
    });
  });

  test('AC-5: SendContractModal confirms expiration, dispatches contract, and redirects to project with success notification', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    expect(savedDraftContractId).not.toBe('');

    // Verify in non-Europe/Berlin timezone (America/New_York)
    const context = await browser.newContext({ timezoneId: 'America/New_York' });
    const page = await context.newPage();
    await ensureOwnerBootstrappedAndSignedIn(page);

    await page.goto(`/en/projects/${createdProjectId}/contracts/${savedDraftContractId}`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

    await page.locator('[data-testid="open-send-contract-btn"]').click();
    const sendModal = page.locator('[data-testid="send-contract-modal"]');
    await waitForDialogReady(sendModal);

    await page.locator('[data-testid="send-validity-preset"]').selectOption('30');
    await expect(page.locator('[data-testid="send-modal-terms-summary"]')).toContainText(
      '3,050.00',
    );

    await page.locator('[data-testid="confirm-send-contract-btn"]').click();
    await expect(page).toHaveURL(new RegExp(`.*/projects/${createdProjectId}\\?contractSent=1`), {
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="contract-sent-notification"]')).toBeVisible();

    await context.close();
  });

  test('AC-6 & AC-9: StudioCountersignModal displays client signature metadata, passes Axe, and seals contract to signed', async ({
    page,
  }) => {
    test.setTimeout(90000);

    // I1-U03 regression: On 375x812 German mobile, StudioCountersignModal keeps footer CTA visible within viewport
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(
      `/de/projects/${E2E_PROJECT_BOOKED_ID}/contracts/${E2E_COUNTERSIGN_CONTRACT_ID}`,
    );
    await expect(page.locator('[data-testid="countersign-banner"]')).toBeVisible();

    await page.locator('[data-testid="open-countersign-modal-btn"]').click();
    const mobileCountersignModal = page.locator('[data-testid="studio-countersign-modal"]');
    await waitForDialogReady(mobileCountersignModal);

    const mobileConfirmBox = await page
      .locator('[data-testid="confirm-countersign-btn"]')
      .boundingBox();
    expect(mobileConfirmBox).not.toBeNull();
    if (mobileConfirmBox) {
      expect(mobileConfirmBox.y + mobileConfirmBox.height).toBeLessThanOrEqual(812);
    }

    const axeMobileCs = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeMobileCs.violations).toEqual([]);

    await page.locator('[data-testid="cancel-countersign-btn"]').click();
    await expect(mobileCountersignModal).not.toBeVisible();

    // Desktop EN flow & countersign seal
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(
      `/en/projects/${E2E_PROJECT_BOOKED_ID}/contracts/${E2E_COUNTERSIGN_CONTRACT_ID}`,
    );
    await expect(page.locator('[data-testid="countersign-banner"]')).toBeVisible();

    await page.locator('[data-testid="open-countersign-modal-btn"]').click();
    const countersignModal = page.locator('[data-testid="studio-countersign-modal"]');
    await waitForDialogReady(countersignModal);

    await expect(page.locator('[data-testid="countersign-client-name"]')).toContainText(
      'Alex Morgan',
    );
    await expect(page.locator('[data-testid="countersign-client-email"]')).toContainText(
      'alex.morgan@example.com',
    );
    await expect(page.locator('[data-testid="countersign-client-signed-at"]')).toContainText(
      '2026-06-02 14:30:00 UTC',
    );

    // Run Axe on open StudioCountersignModal (Light & Dark)
    const axeLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeLight.violations).toEqual([]);

    await page.screenshot({
      path: path.join(UX_RUN_DIR, 'studio-countersign-modal-1280px-light.png'),
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(200);
    const axeDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axeDark.violations).toEqual([]);

    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="confirm-countersign-btn"]').click();

    await expect(countersignModal).not.toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="contract-signed-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="contract-status-badge"]')).toContainText(
      'Executed & Sealed',
    );
  });
});
