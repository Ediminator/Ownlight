import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_PACKAGE_WEDDING_ID, E2E_CATALOGUE_ITEM_1_ID } from '../helpers/e2e-proposals-helper';
import { E2E_CONTRACT_TEMPLATE_WEDDING_ID } from '../helpers/e2e-contracts-helper';

const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

function getLatestRunDir(): string {
  if (process.env.RUN_DIR) return process.env.RUN_DIR;
  const runsRoot = path.resolve(import.meta.dirname, '../../../../control/ownlight/runs/TASK-0071');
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
  `../../../../control/ownlight/runs/TASK-0071/${getLatestRunDir()}/ux`,
);

async function ensureOwnerBootstrappedAndSignedIn(page: Page) {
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

async function createTestClient(
  page: Page,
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
  await expect(page).toHaveURL(new RegExp(`/${locale}/clients/[0-9a-f-]{36}`), { timeout: 10000 });
  const match = /\/clients\/([0-9a-f-]{36})/.exec(page.url());
  if (!match?.[1]) throw new Error('Could not parse clientId from URL');
  return match[1];
}

async function createTestProject(
  page: Page,
  clientId: string,
  title: string,
  locale = 'en',
): Promise<string> {
  await page.goto(`/${locale}/projects?view=list`);
  const newProjectBtn = page.locator('[data-testid="new-project-btn"]').first();
  await expect(newProjectBtn).toBeVisible({ timeout: 10000 });
  await newProjectBtn.click();

  const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
  await waitForDialogReady(newProjectDialog);

  await page.locator('[data-testid="new-project-title-input"]').fill(title);
  await page.locator('[data-testid="new-project-client-select"]').selectOption(clientId);
  await page.locator('[data-testid="new-project-type-select"]').selectOption('wedding');
  await page.locator('[data-testid="new-project-price-input"]').fill('2800.00');
  await page.locator('[data-testid="new-project-submit-btn"]').click();

  await expect(page).toHaveURL(new RegExp(`/${locale}/projects/[0-9a-f-]{36}`), {
    timeout: 10000,
  });
  const match = /\/projects\/([0-9a-f-]{36})/.exec(page.url());
  if (!match?.[1]) throw new Error('Could not parse projectId from URL');
  return match[1];
}

test.describe
  .serial('TASK-0071: Epic E6 Complete E2E Journey & Project Detail Contracts Integration', () => {
  const createdProjectIds: string[] = [];
  let createdClientId = '';
  let englishProjectId = '';
  let germanProjectId = '';

  test.beforeAll(() => {
    fs.mkdirSync(UX_RUN_DIR, { recursive: true });
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await ensureOwnerBootstrappedAndSignedIn(page);

      // Restore studio countersignature mode to pre_signed baseline
      await page.goto('/en/settings/contracts');
      if (await isVisibleWithin(page.locator('[data-testid="tab-signing"]'), 3000)) {
        await page.locator('[data-testid="tab-signing"]').click();
        await page.locator('[data-testid="countersignature-mode-presigned"]').check();
        await page.locator('[data-testid="save-signing-settings-btn"]').click();
        await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
          timeout: 10000,
        });
      }

      // Clean up created projects
      for (const projectId of createdProjectIds) {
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

      // Clean up created client
      if (createdClientId) {
        await page.goto(`/en/clients/${createdClientId}`);
        const deleteBtn = page.locator('[data-testid="delete-client-btn"]');
        if (await isVisibleWithin(deleteBtn, 2000)) {
          await deleteBtn.click();
          const confirmInput = page.locator('[data-testid="erasure-confirmation-input"]');
          if (await isVisibleWithin(confirmInput, 2000)) {
            await confirmInput.fill('Clara E6 Journey');
            await page.locator('[data-testid="erasure-submit-btn"]').click();
            await expect(page).toHaveURL(/\/en\/clients/, { timeout: 5000 });
          }
        }
      }
    } finally {
      await page.close();
    }
  });

  test('AC-1, AC-2, AC-3, AC-5 (EN): Full E6 journey (Settings -> Proposal Bridge -> Dispatch -> Copy Signing Link -> Cookieless SES -> Sealed PDF -> Timeline)', async ({
    browser,
  }) => {
    test.setTimeout(180000);

    const ownerContext = await browser.newContext();
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ownerContext.newPage();

    try {
      await ensureOwnerBootstrappedAndSignedIn(page);

      // 1. Studio settings: configure signatory profile & pre_signed countersignature mode
      await page.goto('/en/settings/contracts');
      await expect(page.locator('[data-testid="contracts-settings-view"]')).toBeVisible();
      await page.locator('[data-testid="tab-signing"]').click();
      await page.locator('[data-testid="signing-signatory-name-input"]').fill('Elena Vance');
      await page
        .locator('[data-testid="signing-signatory-title-input"]')
        .fill('Founder & Lead Photographer');
      await page.locator('[data-testid="countersignature-mode-presigned"]').check();
      await page.locator('[data-testid="save-signing-settings-btn"]').click();
      await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
        timeout: 10000,
      });

      // 2. Create isolated client & project, compose & accept proposal
      const ts = Date.now();
      const clientEmail = `clara.e6.${String(ts)}@example.com`;
      createdClientId = await createTestClient(page, 'Clara E6 Journey', clientEmail, 'en');
      englishProjectId = await createTestProject(
        page,
        createdClientId,
        'Epic E6 Wedding Commission',
        'en',
      );
      createdProjectIds.push(englishProjectId);

      await page.goto(`/en/projects/${englishProjectId}/proposals/new`);
      await expect(page.locator('[data-testid="proposal-builder-view"]')).toBeVisible();
      await page.locator('[data-testid="package-select"]').selectOption(E2E_PACKAGE_WEDDING_ID);
      await page
        .locator('[data-testid="catalogue-addon-select"]')
        .selectOption(E2E_CATALOGUE_ITEM_1_ID);
      await page.locator('[data-testid="add-catalogue-addon-btn"]').click();
      await page.locator('[data-testid="save-draft-btn"]').click();
      await expect(page).toHaveURL(
        new RegExp(`.*/projects/${englishProjectId}/proposals/[0-9a-f-]{36}`),
        { timeout: 10000 },
      );

      await page.locator('[data-testid="open-send-proposal-btn"]').click();
      const sendProposalModal = page.locator('[data-testid="send-proposal-modal"]');
      await waitForDialogReady(sendProposalModal);
      await page.locator('[data-testid="send-recipient-email-input"]').fill(clientEmail);
      await page.locator('[data-testid="submit-send-proposal-btn"]').click();

      const proposalTokenUrl = await page
        .locator('[data-testid="proposal-token-url"]')
        .inputValue();
      expect(proposalTokenUrl).toContain('/p/');
      await page.locator('[data-testid="done-send-modal-btn"]').click();

      // Accept proposal in fresh cookieless context
      const proposalClientCtx = await browser.newContext();
      const proposalClientPage = await proposalClientCtx.newPage();
      await proposalClientPage.goto(proposalTokenUrl);
      await expect(proposalClientPage.locator('[data-testid="public-proposal-view"]')).toBeVisible({
        timeout: 10000,
      });
      await proposalClientPage.locator('[data-testid="accept-proposal-btn"]').click();
      const acceptModal = proposalClientPage.locator('[data-testid="accept-proposal-dialog"]');
      await waitForDialogReady(acceptModal);
      await proposalClientPage.locator('[data-testid="accepted-name-input"]').fill('Clara Journey');
      await proposalClientPage.locator('[data-testid="accepted-email-input"]').fill(clientEmail);
      await proposalClientPage.locator('[data-testid="agreement-checkbox"]').check();
      await proposalClientPage.locator('[data-testid="confirm-accept-btn"]').click();
      await expect(
        proposalClientPage.locator('[data-testid="proposal-accepted-banner"]'),
      ).toBeVisible({ timeout: 10000 });
      await proposalClientCtx.close();

      // 3. Open Project Detail Contracts tab -> verify empty state -> New Contract (1-click bridge)
      await page.goto(`/en/projects/${englishProjectId}`);
      await expect(page.locator('[data-testid="project-detail-view"]')).toBeVisible();
      await page.locator('[data-testid="tab-contracts"]').click();
      await expect(page.locator('[data-testid="contracts-empty-state"]')).toBeVisible();
      await page.locator('[data-testid="new-contract-btn"]').first().click();

      await expect(page).toHaveURL(new RegExp(`.*/projects/${englishProjectId}/contracts/new`), {
        timeout: 10000,
      });
      await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();

      // Select Wedding template and populate merge fields via 1-click Proposal Bridge
      await page
        .locator('[data-testid="contract-template-select"]')
        .selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
      await page.locator('[data-testid="generate-from-proposal-btn"]').click();
      await expect(page.locator('[data-testid="proposal-bridge-success"]')).toBeVisible();
      await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
        '8 Hours Continuous Coverage',
      );
      await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
        'Extra Photography Hour',
      );
      await expect(page.locator('[data-testid="live-agreement-preview"]')).toContainText(
        '3,050.00',
      );

      // 4. Send contract -> redirects to Project Detail with notification
      await page.locator('[data-testid="open-send-contract-btn"]').click();
      const sendContractModal = page.locator('[data-testid="send-contract-modal"]');
      await waitForDialogReady(sendContractModal);
      await page.locator('[data-testid="confirm-send-contract-btn"]').click();
      await expect(page).toHaveURL(new RegExp(`.*/projects/${englishProjectId}\\?contractSent=1`), {
        timeout: 15000,
      });
      await expect(page.locator('[data-testid="contract-sent-notification"]')).toBeVisible();

      // 5. AC-1 & AC-2: Project Detail Contracts tab -> Copy Signing Link & Send Reminder
      await page.locator('[data-testid="tab-contracts"]').click();
      const contractItem = page.locator('[data-testid^="contract-item-"]').first();
      await expect(contractItem).toBeVisible();
      const contractTestId = await contractItem.getAttribute('data-testid');
      const contractId = contractTestId?.replace('contract-item-', '') ?? '';
      expect(contractId).not.toBe('');

      await expect(page.locator(`[data-testid="contract-number-${contractId}"]`)).toContainText(
        /CTR-\d{4}-\d{4}/,
      );
      await expect(
        page.locator(`[data-testid="contract-status-badge-${contractId}"]`),
      ).toContainText('Sent');

      // AC-2: Copy Signing Link to clipboard
      await page.locator(`[data-testid="contract-copy-link-btn-${contractId}"]`).click();
      await expect(page.locator('[data-testid="contract-link-copied-feedback"]')).toBeVisible({
        timeout: 5000,
      });
      const copiedSigningUrl = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedSigningUrl).toContain('/c/');
      const tokenMatch = /\/c\/([a-zA-Z0-9_-]+)/.exec(copiedSigningUrl);
      const rawToken = tokenMatch?.[1] ?? '';
      expect(rawToken).not.toBe('');

      // Send Reminder button queues reminder and displays confirmation
      await page.locator(`[data-testid="contract-send-reminder-btn-${contractId}"]`).click();
      await expect(page.locator('[data-testid="contract-action-success"]')).toBeVisible({
        timeout: 10000,
      });

      // 6. Cookieless client SES ceremony in non-Europe/Berlin timezone
      const signingCtx = await browser.newContext({ timezoneId: 'America/New_York' });
      const signingPage = await signingCtx.newPage();
      await signingPage.goto(`/en/c/${rawToken}`);

      const signingCookies = await signingCtx.cookies();
      expect(
        signingCookies.some((c) => c.name.includes('session') || c.name === 'NEXT_LOCALE'),
      ).toBe(false);

      await expect(signingPage.locator('[data-testid="public-contract-view"]')).toBeVisible();
      await expect(signingPage.locator('[data-testid="contract-clauses-body"]')).toContainText(
        '8 Hours Continuous Coverage',
      );

      await signingPage.locator('[data-testid="open-signing-modal-btn"]').click();
      const signingModal = signingPage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signingModal);

      // Draw signature on canvas
      const canvas = signingPage.locator('[data-testid="signature-canvas"]');
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox).not.toBeNull();
      if (canvasBox) {
        await signingPage.mouse.move(canvasBox.x + 24, canvasBox.y + 40);
        await signingPage.mouse.down();
        await signingPage.mouse.move(canvasBox.x + 140, canvasBox.y + 65);
        await signingPage.mouse.up();
      }

      await signingPage
        .locator('[data-testid="signing-legal-name-input"]')
        .fill('Clara E6 Journey');
      await signingPage.locator('[data-testid="signing-email-input"]').fill(clientEmail);
      await signingPage.locator('[data-testid="signing-consent-checkbox"]').check();
      await signingPage.locator('[data-testid="submit-signing-btn"]').click();

      await expect(signingModal).not.toBeVisible({ timeout: 15000 });
      await expect(signingPage.locator('[data-testid="contract-signed-banner"]')).toBeVisible();

      // Verify client sealed PDF download (/c/[token]/pdf)
      const clientPdfRes = await signingCtx.request.get(`/c/${rawToken}/pdf`);
      expect(clientPdfRes.status()).toBe(200);
      expect(clientPdfRes.headers()['content-type']).toBe('application/pdf');
      const clientPdfBytes = await clientPdfRes.body();
      expect(clientPdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      await signingCtx.close();

      // 7. AC-3: Owner Project Detail Contracts tab updates to Signed + Download Sealed PDF (/api/contracts/[id]/pdf)
      await page.goto(`/en/projects/${englishProjectId}`);
      await page.locator('[data-testid="tab-contracts"]').click();
      await expect(
        page.locator(`[data-testid="contract-status-badge-${contractId}"]`),
      ).toContainText('Signed');

      const downloadBtn = page.locator(`[data-testid="contract-download-pdf-btn-${contractId}"]`);
      await expect(downloadBtn).toBeVisible();
      await expect(downloadBtn).toHaveAttribute('href', `/api/contracts/${contractId}/pdf`);

      const ownerPdfRes = await ownerContext.request.get(`/api/contracts/${contractId}/pdf`);
      expect(ownerPdfRes.status()).toBe(200);
      expect(ownerPdfRes.headers()['content-type']).toBe('application/pdf');
      expect(ownerPdfRes.headers()['content-disposition']).toMatch(
        /^inline; filename="CTR-\d{4}-\d{4}\.pdf"$/,
      );
      const ownerPdfBytes = await ownerPdfRes.body();
      expect(ownerPdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // 8. Verify client relationship timeline records proposal & contract events (AC-4)
      await page.goto(`/en/clients/${createdClientId}`);
      await expect(page.locator('[data-testid="client-timeline-section"]')).toBeVisible();
      await expect(page.locator('[data-event-type="proposal.sent"]').first()).toContainText(
        'Proposal sent',
      );
      await expect(page.locator('[data-event-type="proposal.accepted"]').first()).toContainText(
        'Proposal accepted',
      );
      await expect(page.locator('[data-event-type="contract.sent"]').first()).toContainText(
        'Contract sent',
      );
      await expect(
        page.locator('[data-event-type="contract.signed_by_client"]').first(),
      ).toContainText('Contract signed by client');
      await expect(
        page.locator('[data-event-type="contract.countersigned"]').first(),
      ).toContainText('Contract countersigned');
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-4, AC-5 (DE), AC-6, AC-7: Stage auto-transition inquiry->booked, German locale, dialog workflows, responsive reflow & Light/Dark Axe', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    expect(createdClientId).not.toBe('');

    const ownerContext = await browser.newContext();
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ownerContext.newPage();

    try {
      await ensureOwnerBootstrappedAndSignedIn(page);

      // 1. Create fresh Inquiry project (no accepted proposal) so stage starts at 'inquiry'
      germanProjectId = await createTestProject(
        page,
        createdClientId,
        'Epic E6 Hochzeitsvertrag Projekt',
        'de',
      );
      createdProjectIds.push(germanProjectId);

      // Verify project starts in inquiry stage
      await expect(page.locator('[data-testid="stage-step-inquiry"]')).toHaveAttribute(
        'aria-current',
        'step',
      );

      // 2. Create & send a throwaway contract to exercise Revoke Link and Void Contract dialogs in DE
      await page.goto(`/de/projects/${germanProjectId}/contracts/new`);
      await page
        .locator('[data-testid="contract-template-select"]')
        .selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
      await page.locator('[data-testid="open-send-contract-btn"]').click();
      await waitForDialogReady(page.locator('[data-testid="send-contract-modal"]'));
      await page.locator('[data-testid="confirm-send-contract-btn"]').click();
      await expect(page).toHaveURL(new RegExp(`.*/projects/${germanProjectId}\\?contractSent=1`), {
        timeout: 15000,
      });

      await page.locator('[data-testid="tab-contracts"]').click();
      const firstContractItem = page.locator('[data-testid^="contract-item-"]').first();
      const throwawayId =
        (await firstContractItem.getAttribute('data-testid'))?.replace('contract-item-', '') ?? '';
      expect(throwawayId).not.toBe('');

      // AC-6 & AC-7: Verify German copy, glossary term Kund:in, and Light/Dark Axe on Revoke Dialog
      await page.locator(`[data-testid="contract-revoke-link-btn-${throwawayId}"]`).click();
      const revokeDialog = page.locator('[data-testid="revoke-contract-dialog"]');
      await waitForDialogReady(revokeDialog);
      await expect(revokeDialog).toContainText('Signatur-Link widerrufen');
      await expect(revokeDialog).toContainText('Kund:in');

      const axeRevokeLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(axeRevokeLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(200);
      const axeRevokeDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(axeRevokeDark.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'light' });
      await page.locator('[data-testid="revoke-contract-confirm-btn"]').click();
      await expect(revokeDialog).not.toBeVisible({ timeout: 10000 });
      await expect(
        page.locator(`[data-testid="contract-link-revoked-badge-${throwawayId}"]`),
      ).toBeVisible();

      // Open Void Contract dialog -> run Light/Dark Axe -> confirm void -> status becomes Storniert
      await page.locator(`[data-testid="contract-void-btn-${throwawayId}"]`).click();
      const voidDialog = page.locator('[data-testid="void-contract-dialog"]');
      await waitForDialogReady(voidDialog);
      await expect(voidDialog).toContainText('Vertrag stornieren');

      const axeVoidLight = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(axeVoidLight.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(200);
      const axeVoidDark = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(axeVoidDark.violations).toEqual([]);

      await page.emulateMedia({ colorScheme: 'light' });
      await page
        .locator('[data-testid="void-contract-reason-input"]')
        .fill('Ersetzt durch neuen Termin');
      await page.locator('[data-testid="void-contract-confirm-btn"]').click();
      await expect(voidDialog).not.toBeVisible({ timeout: 10000 });
      await expect(
        page.locator(`[data-testid="contract-status-badge-${throwawayId}"]`),
      ).toContainText('Storniert');

      // 3. Create & send the primary German contract on the Inquiry project
      await page.goto(`/de/projects/${germanProjectId}/contracts/new`);
      await page
        .locator('[data-testid="contract-template-select"]')
        .selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
      await page.locator('[data-testid="open-send-contract-btn"]').click();
      await waitForDialogReady(page.locator('[data-testid="send-contract-modal"]'));
      await page.locator('[data-testid="confirm-send-contract-btn"]').click();
      await expect(page).toHaveURL(new RegExp(`.*/projects/${germanProjectId}\\?contractSent=1`), {
        timeout: 15000,
      });

      // AC-6: Verify German Contracts tab has zero missing translation keys
      await page.goto(`/de/projects/${germanProjectId}`);
      await page.locator('[data-testid="tab-contracts"]').click();
      const deHtml = await page.content();
      expect(deHtml).not.toContain('projects.detail.contracts.');
      await expect(page.locator('[data-testid="project-contracts-section"]')).toContainText(
        'Verträge & Vereinbarungen',
      );
      await expect(page.locator('[data-testid="new-contract-btn"]').first()).toContainText(
        'Neuer Vertrag',
      );

      // Copy signing link for the active sent contract
      const activeCopyBtn = page.locator('[data-testid^="contract-copy-link-btn-"]').first();
      await expect(activeCopyBtn).toBeVisible();
      const copyTestId = await activeCopyBtn.getAttribute('data-testid');
      const activeContractId = copyTestId?.replace('contract-copy-link-btn-', '') ?? '';
      await activeCopyBtn.click();
      await expect(page.locator('[data-testid="contract-link-copied-feedback"]')).toBeVisible();
      const deSigningUrl = await page.evaluate(() => navigator.clipboard.readText());
      const deToken = /\/c\/([a-zA-Z0-9_-]+)/.exec(deSigningUrl)?.[1] ?? '';
      expect(deToken).not.toBe('');

      // 4. AC-7: Multi-viewport (1440px, 768px, 375px) & Light/Dark Axe + WCAG 2.5.8 target size check
      for (const vp of [
        { width: 1440, height: 900, name: '1440px' },
        { width: 768, height: 1024, name: '768px' },
        { width: 375, height: 812, name: '375px' },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.emulateMedia({ colorScheme: 'light' });
        await page.waitForTimeout(100);

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(hasOverflow).toBe(false);

        const axeLight = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
          .analyze();
        expect(axeLight.violations).toEqual([]);

        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(200);
        const axeDark = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
          .analyze();
        expect(axeDark.violations).toEqual([]);

        if (vp.width === 375 || vp.width === 1440) {
          await page.screenshot({
            path: path.join(UX_RUN_DIR, `project-contracts-${vp.name}-de-dark.png`),
          });
        }
      }

      // Check WCAG 2.5.8 >= 24x24 CSS px on interactive contract controls at 375px
      await page.emulateMedia({ colorScheme: 'light' });
      for (const testId of [
        'new-contract-btn',
        `contract-copy-link-btn-${activeContractId}`,
        `contract-send-reminder-btn-${activeContractId}`,
        `contract-revoke-link-btn-${activeContractId}`,
        `contract-void-btn-${activeContractId}`,
      ]) {
        const box = await page.locator(`[data-testid="${testId}"]`).first().boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          expect(box.width).toBeGreaterThanOrEqual(24);
          expect(box.height).toBeGreaterThanOrEqual(24);
        }
      }

      // 5. Client signs German contract at /de/c/[token] in cookieless context
      const deClientCtx = await browser.newContext({ timezoneId: 'UTC' });
      const deClientPage = await deClientCtx.newPage();
      await deClientPage.goto(`/de/c/${deToken}`);
      await expect(deClientPage.locator('[data-testid="public-contract-view"]')).toBeVisible();
      await deClientPage.locator('[data-testid="open-signing-modal-btn"]').click();
      const deSignModal = deClientPage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(deSignModal);

      await deClientPage.locator('[data-testid="signature-tab-type"]').click();
      await deClientPage
        .locator('[data-testid="signing-legal-name-input"]')
        .fill('Clara E6 Journey');
      await deClientPage
        .locator('[data-testid="signing-email-input"]')
        .fill('clara.de@example.com');
      await deClientPage.locator('[data-testid="signing-consent-checkbox"]').check();
      await deClientPage.locator('[data-testid="submit-signing-btn"]').click();
      await expect(deSignModal).not.toBeVisible({ timeout: 15000 });
      await expect(deClientPage.locator('[data-testid="contract-signed-banner"]')).toBeVisible();
      await deClientCtx.close();

      // 6. AC-4: Project stage auto-transitions from 'inquiry' -> 'booked', contract badge shows 'Unterzeichnet'
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/de/projects/${germanProjectId}`);
      await expect(page.locator('[data-testid="stage-step-booked"]')).toHaveAttribute(
        'aria-current',
        'step',
      );

      await page.locator('[data-testid="tab-contracts"]').click();
      await expect(
        page.locator(`[data-testid="contract-status-badge-${activeContractId}"]`),
      ).toContainText('Unterzeichnet');
      await expect(
        page.locator(`[data-testid="contract-download-pdf-btn-${activeContractId}"]`),
      ).toBeVisible();

      // 7. Verify German timeline events on /de/clients/[id] (AC-4)
      await page.goto(`/de/clients/${createdClientId}`);
      await expect(page.locator('[data-testid="client-timeline-section"]')).toBeVisible();
      await expect(page.locator('[data-event-type="proposal.sent"]').first()).toContainText(
        'Angebot gesendet',
      );
      await expect(page.locator('[data-event-type="proposal.accepted"]').first()).toContainText(
        'Angebot angenommen',
      );
      await expect(page.locator('[data-event-type="contract.sent"]').first()).toContainText(
        'Vertrag gesendet',
      );
      await expect(
        page.locator('[data-event-type="contract.signed_by_client"]').first(),
      ).toContainText('Vertrag von Kund:in unterzeichnet');
      await expect(
        page.locator('[data-event-type="contract.countersigned"]').first(),
      ).toContainText('Vertrag gegengezeichnet');
    } finally {
      await ownerContext.close();
    }
  });
});
