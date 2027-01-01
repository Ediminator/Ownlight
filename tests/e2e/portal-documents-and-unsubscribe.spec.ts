import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { E2E_CATALOGUE_ITEM_1_ID, E2E_PACKAGE_WEDDING_ID } from '../helpers/e2e-proposals-helper';
import { E2E_CONTRACT_TEMPLATE_WEDDING_ID } from '../helpers/e2e-contracts-helper';
import { E2E_QT_PORTRAIT_PREFS_ID } from '../helpers/e2e-questionnaires-helper';
import {
  E2E_DOCUMENTS_MAGIC_LINK_TOKEN,
  E2E_UNSUBSCRIBE_DE_TOKEN,
  E2E_UNSUBSCRIBE_EN_TOKEN,
} from '../helpers/e2e-portal-helper';

const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function expectZeroAxeViolations(page: Page, includeSelector?: string): Promise<void> {
  const builder = new AxeBuilder({ page }).withTags([
    'wcag2a',
    'wcag2aa',
    'wcag21a',
    'wcag21aa',
    'wcag22aa',
  ]);
  if (includeSelector) {
    builder.include(includeSelector);
  }
  const results = await builder.analyze();
  expect(results.violations).toEqual([]);
}

async function expectLightAndDarkAxeClean(page: Page, includeSelector?: string): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
  await expectZeroAxeViolations(page, includeSelector);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  await expectZeroAxeViolations(page, includeSelector);

  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

async function assertInteractiveTargetsInContainer(container: Locator): Promise<void> {
  const issues = await container.evaluate((root) => {
    const violations: string[] = [];
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, a, select, input:not([type="checkbox"]):not([type="radio"]):not([aria-hidden="true"]):not(.sr-only), textarea, [role="tab"]',
      ),
    );
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.width < 24 || rect.height < 24) {
        const id = el.getAttribute('data-testid') ?? (el.id || el.textContent.trim());
        violations.push(
          `target<24px:${id}:${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
        );
      }
    }

    const choiceLabels = Array.from(root.querySelectorAll<HTMLLabelElement>('label')).filter(
      (lbl) => lbl.querySelector('input[type="checkbox"], input[type="radio"]'),
    );
    for (const lbl of choiceLabels) {
      const rect = lbl.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.width < 44 || rect.height < 44) {
        violations.push(
          `choice-label<44px:${lbl.getAttribute('for') ?? 'unknown'}:${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
        );
      }
    }
    return violations;
  });

  expect(issues).toEqual([]);
}

async function createClientAndProjectWithPortal(
  page: Page,
  opts: {
    displayName: string;
    givenName: string;
    familyName: string;
    email: string;
    projectTitle: string;
    projectType: 'wedding' | 'portrait';
  },
): Promise<{ clientId: string; projectId: string; portalToken: string }> {
  await page.goto('/en/clients/new');
  await page.fill('[data-testid="display-name-input"]', opts.displayName);
  await page.fill('[data-testid="given-name-input"]', opts.givenName);
  await page.fill('[data-testid="family-name-input"]', opts.familyName);
  await page.fill('[data-testid="email-input"]', opts.email);
  await page.click('[data-testid="submit-client-btn"]');
  await expect(page).toHaveURL(/\/en\/clients\/[0-9a-f-]{36}/, { timeout: 10000 });
  const clientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
  expect(clientId).not.toBe('');

  await page.goto('/en/projects?view=list');
  await page.locator('[data-testid="new-project-btn"]').first().click();
  const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
  await waitForDialogReady(newProjectDialog);
  await page.locator('[data-testid="new-project-title-input"]').fill(opts.projectTitle);
  await page.locator('[data-testid="new-project-client-select"]').selectOption(clientId);
  await page.locator('[data-testid="new-project-type-select"]').selectOption(opts.projectType);
  await page.locator('[data-testid="new-project-price-input"]').fill('2800.00');
  await page.locator('[data-testid="new-project-submit-btn"]').click();
  await expect(page).toHaveURL(/\/en\/projects\/[0-9a-f-]{36}/, { timeout: 10000 });
  const projectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
  expect(projectId).not.toBe('');

  await page.locator('[data-testid="tab-portal"]').click();
  await page.locator('[data-testid="portal-create-link-btn"]').click();
  const urlInput = page.locator('[data-testid="portal-link-url-input"]');
  await expect(urlInput).toBeVisible({ timeout: 10000 });
  const portalToken = /\/portal\/([A-Za-z0-9_-]+)$/.exec(await urlInput.inputValue())?.[1] ?? '';
  expect(portalToken).not.toBe('');

  return { clientId, projectId, portalToken };
}

async function createAndSendProposal(
  page: Page,
  projectId: string,
  recipientEmail: string,
): Promise<string> {
  await page.goto(`/en/projects/${projectId}/proposals/new`);
  await expect(page.locator('[data-testid="proposal-builder-view"]')).toBeVisible();
  await page.locator('[data-testid="package-select"]').selectOption(E2E_PACKAGE_WEDDING_ID);
  await page
    .locator('[data-testid="catalogue-addon-select"]')
    .selectOption(E2E_CATALOGUE_ITEM_1_ID);
  await page.locator('[data-testid="add-catalogue-addon-btn"]').click();
  await page.locator('[data-testid="addon-optional-toggle-0"]').check();
  await page.locator('[data-testid="addon-max-quantity-0"]').fill('2');
  await page.locator('[data-testid="save-draft-btn"]').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/proposals/[0-9a-f-]{36}`), {
    timeout: 10000,
  });

  await page.locator('[data-testid="open-send-proposal-btn"]').click();
  const sendModal = page.locator('[data-testid="send-proposal-modal"]');
  await waitForDialogReady(sendModal);
  await page.locator('[data-testid="send-recipient-email-input"]').fill(recipientEmail);
  await page.locator('[data-testid="submit-send-proposal-btn"]').click();
  const tokenUrlEl = page.locator('[data-testid="proposal-token-url"]');
  await expect(tokenUrlEl).toBeVisible({ timeout: 10000 });
  const proposalToken = /\/p\/([A-Za-z0-9_-]+)/.exec(await tokenUrlEl.inputValue())?.[1] ?? '';
  expect(proposalToken).not.toBe('');
  return proposalToken;
}

async function createAndSendContract(
  page: Page,
  projectId: string,
): Promise<{ contractId: string; contractToken: string }> {
  await page.goto(`/en/projects/${projectId}/contracts/new`);
  await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();
  await page
    .locator('[data-testid="contract-template-select"]')
    .selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
  await page.locator('[data-testid="open-send-contract-btn"]').click();
  const sendContractModal = page.locator('[data-testid="send-contract-modal"]');
  await waitForDialogReady(sendContractModal);
  await page.locator('[data-testid="confirm-send-contract-btn"]').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?contractSent=1`), {
    timeout: 15000,
  });

  await page.locator('[data-testid="tab-contracts"]').click();
  const contractItem = page.locator('[data-testid^="contract-item-"]').first();
  await expect(contractItem).toBeVisible();
  const contractId =
    (await contractItem.getAttribute('data-testid'))?.replace('contract-item-', '') ?? '';
  expect(contractId).not.toBe('');

  await page.locator(`[data-testid="contract-copy-link-btn-${contractId}"]`).click();
  await expect(page.locator('[data-testid="contract-link-copied-feedback"]')).toBeVisible({
    timeout: 5000,
  });
  const copiedSigningUrl = await page.evaluate(() => navigator.clipboard.readText());
  const contractToken = /\/c\/([A-Za-z0-9_-]+)/.exec(copiedSigningUrl)?.[1] ?? '';
  expect(contractToken).not.toBe('');

  return { contractId, contractToken };
}

async function createAndSendQuestionnaire(
  page: Page,
  projectId: string,
  title: string,
): Promise<{ questionnaireId: string; questionnaireToken: string }> {
  await page.goto(`/en/projects/${projectId}/questionnaires/new`);
  await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
  await page
    .locator('[data-testid="questionnaire-template-select"]')
    .selectOption(E2E_QT_PORTRAIT_PREFS_ID);
  await page.locator('[data-testid="questionnaire-title-input"]').fill(title);
  await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
  await expect(page).toHaveURL(
    new RegExp(`/en/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
    { timeout: 10000 },
  );
  const questionnaireId = page.url().split('/').pop() ?? '';
  expect(questionnaireId).not.toBe('');

  await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
  const sendModal = page.locator('[data-testid="send-questionnaire-modal"]');
  await waitForDialogReady(sendModal);
  await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();
  const shareInput = page.locator('[data-testid="sent-questionnaire-share-url"]');
  await expect(shareInput).toBeVisible({ timeout: 10000 });
  const questionnaireToken = /\/q\/([A-Za-z0-9_-]+)/.exec(await shareInput.inputValue())?.[1] ?? '';
  expect(questionnaireToken).not.toBe('');
  await page.locator('[data-testid="done-send-questionnaire-btn"]').click();

  return { questionnaireId, questionnaireToken };
}

test.describe
  .serial('TASK-0114: Portal Inline E5/E6/E7 Tabs, Download Proxies & Cookieless /u/[token]', () => {
  const ts = String(Date.now());

  let clientAId = '';
  let projectAId = '';
  let portalTokenA = '';
  let contractAId = '';
  let questionnaireAId = '';

  let clientBId = '';
  let projectBId = '';
  let proposalBToken = '';
  let contractBId = '';
  let contractBToken = '';
  let questionnaireBId = '';
  let questionnaireBToken = '';
  let fileBId = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ownerContext.newPage();

    try {
      // Ensure pre_signed countersignature baseline so signing immediately seals PDF
      await page.goto('/en/settings/contracts');
      await expect(page.locator('[data-testid="contracts-settings-view"]')).toBeVisible();
      await page.locator('[data-testid="tab-signing"]').click();
      await page.locator('[data-testid="signing-signatory-name-input"]').fill('Elena Vance');
      await page.locator('[data-testid="signing-signatory-title-input"]').fill('Owner');
      await page.locator('[data-testid="countersignature-mode-presigned"]').check();
      await page.locator('[data-testid="save-signing-settings-btn"]').click();
      await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
        timeout: 10000,
      });

      // Project A (tested via /en/portal/[token])
      const emailA = `maya-${ts}@example.org`;
      const setupA = await createClientAndProjectWithPortal(page, {
        displayName: `E2E Portal Docs Client A ${ts}`,
        givenName: 'Maya',
        familyName: 'Keller',
        email: emailA,
        projectTitle: `E2E Portal Docs Wedding A ${ts}`,
        projectType: 'wedding',
      });
      clientAId = setupA.clientId;
      projectAId = setupA.projectId;
      portalTokenA = setupA.portalToken;

      await createAndSendProposal(page, projectAId, emailA);
      const ctrA = await createAndSendContract(page, projectAId);
      contractAId = ctrA.contractId;
      const qA = await createAndSendQuestionnaire(page, projectAId, `Portal Prep A ${ts}`);
      questionnaireAId = qA.questionnaireId;

      // Project B (used for AC-2 standalone /p, /c, /q verification & AC-3 cross-project IDOR target)
      const emailB = `noah-${ts}@example.org`;
      const setupB = await createClientAndProjectWithPortal(page, {
        displayName: `E2E Portal Docs Client B ${ts}`,
        givenName: 'Noah',
        familyName: 'Weber',
        email: emailB,
        projectTitle: `E2E Portal Docs Portrait B ${ts}`,
        projectType: 'portrait',
      });
      clientBId = setupB.clientId;
      projectBId = setupB.projectId;

      proposalBToken = await createAndSendProposal(page, projectBId, emailB);
      const ctrB = await createAndSendContract(page, projectBId);
      contractBId = ctrB.contractId;
      contractBToken = ctrB.contractToken;
      const qB = await createAndSendQuestionnaire(page, projectBId, `Standalone Prep B ${ts}`);
      questionnaireBId = qB.questionnaireId;
      questionnaireBToken = qB.questionnaireToken;
    } finally {
      await ownerContext.close();
    }

    // Exercise standalone /c/[token] & /q/[token] upload on Project B (AC-2) and seed sealed PDF + file for AC-3 IDOR
    const standaloneCtx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.140' },
    });
    const standalonePage = await standaloneCtx.newPage();
    try {
      await standalonePage.goto(`/en/c/${contractBToken}`);
      await expect(standalonePage.locator('[data-testid="public-contract-view"]')).toBeVisible();
      await standalonePage.locator('[data-testid="open-signing-modal-btn"]').click();
      const signModalB = standalonePage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signModalB);
      await standalonePage.locator('[data-testid="signature-tab-type"]').click();
      await standalonePage.locator('[data-testid="typed-signature-input"]').fill('Noah Weber');
      await standalonePage.locator('[data-testid="signing-consent-checkbox"]').check();
      await standalonePage.locator('[data-testid="submit-signing-btn"]').click();
      await expect(standalonePage.locator('[data-testid="contract-signed-banner"]')).toBeVisible({
        timeout: 15000,
      });
      await expect(
        standalonePage.locator('[data-testid="download-signed-pdf-btn"]'),
      ).toHaveAttribute('href', `/c/${contractBToken}/pdf`);

      await standalonePage.goto(`/en/q/${questionnaireBToken}`);
      await expect(
        standalonePage.locator('[data-testid="public-questionnaire-view"]'),
      ).toBeVisible();
      await standalonePage.locator('[data-testid="file-input-moodboard_images"]').setInputFiles({
        name: 'standalone-ref.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      const fileItem = standalonePage.locator('[data-testid^="file-item-"]').first();
      await expect(fileItem).toBeVisible({ timeout: 10000 });
      fileBId = (await fileItem.getAttribute('data-testid'))?.replace('file-item-', '') ?? '';
      expect(fileBId).not.toBe('');
    } finally {
      await standaloneCtx.close();
    }
  });

  test.afterAll(async ({ browser }) => {
    test.setTimeout(90000);
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      for (const pid of [projectAId, projectBId]) {
        if (!pid) continue;
        await page.goto('/en/projects?view=list');
        page.once('dialog', (dialog) => void dialog.accept());
        const trigger = page.locator(`[data-testid="project-actions-trigger-${pid}"]`);
        if (await isVisibleWithin(trigger, 2000)) {
          await trigger.click();
          const deleteBtn = page.locator(`[data-testid="project-action-delete-${pid}"]`);
          await expect(deleteBtn).toBeVisible();
          await deleteBtn.click();
          await expect(page.locator(`[data-testid="project-table-row-${pid}"]`)).not.toBeVisible({
            timeout: 5000,
          });
        }
      }

      for (const cid of [clientAId, clientBId]) {
        if (!cid) continue;
        await page.goto(`/en/clients/${cid}`);
        const deleteClientBtn = page.locator('[data-testid="delete-client-btn"]');
        if (await isVisibleWithin(deleteClientBtn, 2000)) {
          await deleteClientBtn.click();
          const confirmBtn = page.locator('[data-testid="confirm-dialog-confirm-btn"]');
          if (await isVisibleWithin(confirmBtn, 2000)) {
            await confirmBtn.click();
            await expect(page).toHaveURL(/\/en\/clients$/, { timeout: 5000 });
          }
        }
      }
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-1 & AC-5: /en/portal/[token] completes inline proposal acceptance, SES contract signing + proxy PDF download, questionnaire autosave/upload/submit, and passes Light/Dark Axe + 375px mobile checks', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.150' },
    });
    const page = await clientContext.newPage();

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      const res = await page.goto(`/en/portal/${portalTokenA}`);
      expect(res).not.toBeNull();
      if (res) {
        expect(res.status()).toBe(200);
        expect(res.headers()['set-cookie']).toBeUndefined();
        expect(res.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
        expect(res.headers()['cache-control']).toBe('no-store, max-age=0');
      }

      await expect(page.locator('[data-testid="portal-shell"]')).toBeVisible();

      // 1. Proposals Tab: select optional add-on, open Radix modal, Axe audit modal, accept inline
      await page.locator('[data-testid="portal-tab-proposals"]').click();
      await expect(page.locator('[data-testid="portal-documents-proposals"]')).toBeVisible();
      await expectLightAndDarkAxeClean(page);

      const addonCheckbox = page.locator('[data-testid^="addon-checkbox-"]').first();
      await addonCheckbox.check();
      await page.locator('[data-testid="accept-proposal-btn"]').click();

      const acceptDialog = page.locator('[data-testid="accept-proposal-dialog"]');
      await waitForDialogReady(acceptDialog);
      await expectLightAndDarkAxeClean(page, '[data-testid="accept-proposal-dialog"]');

      await page.locator('[data-testid="accepted-name-input"]').fill('Maya Keller');
      await page.locator('[data-testid="accepted-email-input"]').fill(`maya-${ts}@example.org`);
      await page.locator('[data-testid="agreement-checkbox"]').check();
      await page.locator('[data-testid="confirm-accept-btn"]').click();
      await expect(acceptDialog).toBeHidden({ timeout: 15000 });
      await expect(page.locator('[data-testid="proposal-accepted-banner"]')).toBeVisible({
        timeout: 15000,
      });
      await expect(page).toHaveURL(new RegExp(`/en/portal/${portalTokenA}$`));

      // 2. Contracts Tab: open signing modal, Axe audit modal, sign inline, verify proxy PDF download
      await page.locator('[data-testid="portal-tab-contracts"]').click();
      await expect(page.locator('[data-testid="portal-documents-contracts"]')).toBeVisible();
      const signingBarPosition = await page
        .locator('[data-testid="signing-action-bar"]')
        .evaluate((el) => getComputedStyle(el).position);
      expect(signingBarPosition).toBe('static');
      await expectLightAndDarkAxeClean(page);

      await page.locator('[data-testid="open-signing-modal-btn"]').click();
      const signModal = page.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signModal);
      await expectLightAndDarkAxeClean(page, '[data-testid="signing-ceremony-modal"]');

      await page.locator('[data-testid="signature-tab-type"]').click();
      await page.locator('[data-testid="typed-signature-input"]').fill('Maya Keller');
      await page.locator('[data-testid="signing-consent-checkbox"]').check();
      await page.locator('[data-testid="submit-signing-btn"]').click();
      await expect(signModal).toBeHidden({ timeout: 15000 });
      await expect(page.locator('[data-testid="contract-signed-banner"]')).toBeVisible({
        timeout: 15000,
      });

      const expectedPdfPath = `/api/public/portal/${portalTokenA}/contracts/${contractAId}/pdf`;
      await expect(page.locator('[data-testid="download-signed-pdf-btn"]')).toHaveAttribute(
        'href',
        expectedPdfPath,
      );
      const pdfRes = await clientContext.request.get(expectedPdfPath);
      expect(pdfRes.status()).toBe(200);
      expect(pdfRes.headers()['content-type']).toBe('application/pdf');
      expect(pdfRes.headers()['content-disposition']).toContain('attachment');
      expect(pdfRes.headers()['x-content-type-options']).toBe('nosniff');
      expect(pdfRes.headers()['cache-control']).toBe('no-store, max-age=0');
      expect(pdfRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(pdfRes.headers()['referrer-policy']).toBe('no-referrer');
      const pdfBytes = await pdfRes.body();
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // 3. Questionnaires Tab: autosave, upload PNG via proxy, download via proxy, submit inline
      await page.locator('[data-testid="portal-tab-questionnaires"]').click();
      await expect(page.locator('[data-testid="portal-documents-questionnaires"]')).toBeVisible();
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(
        page.locator('[data-testid="portal-documents-questionnaires"] footer'),
      ).toHaveCount(0);
      await expect(
        page.locator('[data-testid="portal-documents-questionnaires"] h2').first(),
      ).toBeVisible();
      await page.locator('[data-testid="input-preferred_date"]').fill('2027-08-20');
      await page.locator('[data-testid="save-draft-btn"]').click();
      await expect(page.locator('[data-testid="autosave-status"]')).toContainText(
        /Saved|Gespeichert/i,
        {
          timeout: 10000,
        },
      );

      await page.locator('[data-testid="file-input-moodboard_images"]').setInputFiles({
        name: 'portal-mood.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      const uploadedItem = page.locator('[data-testid^="file-item-"]').first();
      await expect(uploadedItem).toBeVisible({ timeout: 10000 });
      const uploadedFileId =
        (await uploadedItem.getAttribute('data-testid'))?.replace('file-item-', '') ?? '';
      expect(uploadedFileId).not.toBe('');

      const expectedFileHref = `/api/public/portal/${portalTokenA}/questionnaires/${questionnaireAId}/files/${uploadedFileId}`;
      await expect(page.locator(`[data-testid="file-download-${uploadedFileId}"]`)).toHaveAttribute(
        'href',
        expectedFileHref,
      );
      const fileDownloadRes = await clientContext.request.get(expectedFileHref);
      expect(fileDownloadRes.status()).toBe(200);
      expect(fileDownloadRes.headers()['content-disposition']).toContain('attachment');
      expect(fileDownloadRes.headers()['x-content-type-options']).toBe('nosniff');
      expect(fileDownloadRes.headers()['cache-control']).toBe('no-store, max-age=0');
      expect(fileDownloadRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');

      // Mobile 375px layout, reflow, target size, and Axe audit before submitting
      await page.setViewportSize({ width: 375, height: 812 });
      await expectNoHorizontalOverflow(page);
      await assertInteractiveTargetsInContainer(page.locator('[data-testid="portal-shell"]'));
      await expectLightAndDarkAxeClean(page);

      await page.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(page.locator('[data-testid="questionnaire-completed-banner"]')).toBeVisible({
        timeout: 15000,
      });
      await expect(page).toHaveURL(new RegExp(`/en/portal/${portalTokenA}$`));
      await expectNoHorizontalOverflow(page);
    } finally {
      await clientContext.close();
    }
  });

  test('AC-1, AC-3, AC-5: /de/portal/session renders localized German document tabs, rejects cross-project IDOR & cross-site CSRF, and passes mobile/desktop Axe', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const sessionContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': '198.51.100.151' },
    });
    const page = await sessionContext.newPage();

    try {
      await page.goto(`/de/portal/access/${E2E_DOCUMENTS_MAGIC_LINK_TOKEN}`);
      await expect(page.locator('[data-testid="portal-magic-link-continue-btn"]')).toBeVisible();
      await page.locator('[data-testid="portal-magic-link-continue-btn"]').click();
      await expect(page).toHaveURL(/\/de\/portal\/session$/, { timeout: 10000 });
      await expect(page.locator('[data-testid="portal-session-badge"]')).toBeVisible();

      await page.setViewportSize({ width: 375, height: 812 });
      for (const tabId of ['proposals', 'contracts', 'questionnaires'] as const) {
        await page.locator(`[data-testid="portal-tab-${tabId}"]`).click();
        await expect(page.locator(`[data-testid="portal-documents-empty-${tabId}"]`)).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await assertInteractiveTargetsInContainer(page.locator('[data-testid="portal-shell"]'));
        await expectLightAndDarkAxeClean(page);
      }

      // AC-3: Cross-project IDOR from E2E_PROJECT_SHOT_ID session against Project B's contract PDF & questionnaire file
      const idorPdfRes = await sessionContext.request.get(
        `/api/portal/session/contracts/${contractBId}/pdf`,
      );
      expect(idorPdfRes.status()).toBe(403);

      const idorFileGetRes = await sessionContext.request.get(
        `/api/portal/session/questionnaires/${questionnaireBId}/files/${fileBId}`,
      );
      expect(idorFileGetRes.status()).toBe(403);

      const idorFilePostRes = await sessionContext.request.post(
        `/api/portal/session/questionnaires/${questionnaireBId}/files`,
        {
          headers: { origin: 'http://localhost:3000' },
          multipart: {
            fieldId: 'moodboard_images',
            file: { name: 'idor.png', mimeType: 'image/png', buffer: TINY_PNG_BUFFER },
          },
        },
      );
      expect(idorFilePostRes.status()).toBe(403);

      const idorFileDeleteRes = await sessionContext.request.delete(
        `/api/portal/session/questionnaires/${questionnaireBId}/files/${fileBId}`,
        { headers: { origin: 'http://localhost:3000' } },
      );
      expect(idorFileDeleteRes.status()).toBe(403);

      // Cross-site cookie CSRF check -> 403
      const csrfPostRes = await sessionContext.request.post(
        `/api/portal/session/questionnaires/${questionnaireBId}/files`,
        {
          headers: { origin: 'https://evil.example' },
          multipart: {
            fieldId: 'moodboard_images',
            file: { name: 'csrf.png', mimeType: 'image/png', buffer: TINY_PNG_BUFFER },
          },
        },
      );
      expect(csrfPostRes.status()).toBe(403);
    } finally {
      await sessionContext.close();
    }
  });

  test('AC-2 & AC-3: standalone /p/[token] accepts independently while token proxy rejects cross-project IDOR (403)', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.152' },
    });
    const page = await ctx.newPage();

    try {
      // AC-3: Project A portal token requesting Project B sealed contract PDF & questionnaire file -> 403
      const idorTokenPdf = await ctx.request.get(
        `/api/public/portal/${portalTokenA}/contracts/${contractBId}/pdf`,
      );
      expect(idorTokenPdf.status()).toBe(403);

      const idorTokenFile = await ctx.request.get(
        `/api/public/portal/${portalTokenA}/questionnaires/${questionnaireBId}/files/${fileBId}`,
      );
      expect(idorTokenFile.status()).toBe(403);

      // AC-2: Standalone /p/[token] continues functioning identically
      await page.goto(`/en/p/${proposalBToken}`);
      await expect(page.locator('[data-testid="public-proposal-view"]')).toBeVisible();
      await page.locator('[data-testid="accept-proposal-btn"]').click();
      const modal = page.locator('[data-testid="accept-proposal-dialog"]');
      await waitForDialogReady(modal);
      await page.locator('[data-testid="accepted-name-input"]').fill('Noah Weber');
      await page.locator('[data-testid="accepted-email-input"]').fill(`noah-${ts}@example.org`);
      await page.locator('[data-testid="agreement-checkbox"]').check();
      await page.locator('[data-testid="confirm-accept-btn"]').click();
      await expect(modal).toBeHidden({ timeout: 15000 });
      await expect(page.locator('[data-testid="proposal-accepted-banner"]')).toBeVisible({
        timeout: 15000,
      });
    } finally {
      await ctx.close();
    }
  });

  test('AC-4 & AC-5: /en/u/[token] and /de/u/[token] are cookieless, do not mutate on GET, confirm idempotently on POST, and pass Light/Dark Axe + 375px checks', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.160' },
    });
    const page = await ctx.newPage();

    try {
      for (const item of [
        { locale: 'en', token: E2E_UNSUBSCRIBE_EN_TOKEN },
        { locale: 'de', token: E2E_UNSUBSCRIBE_DE_TOKEN },
      ] as const) {
        const pathUrl = `/${item.locale}/u/${item.token}`;
        const getRes = await page.goto(pathUrl);
        expect(getRes).not.toBeNull();
        if (getRes) {
          expect(getRes.status()).toBe(200);
          expect(getRes.headers()['set-cookie']).toBeUndefined();
          expect(getRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
          expect(getRes.headers()['cache-control']).toBe('no-store, max-age=0');
        }
        expect(await page.evaluate(() => document.cookie)).toBe('');
        await expect(page.locator('[data-testid="unsubscribe-confirm-btn"]')).toBeVisible();

        // Second GET confirms zero consent mutation occurred on GET prefetch
        await page.reload();
        await expect(page.locator('[data-testid="unsubscribe-confirm-btn"]')).toBeVisible();

        // Desktop & 375px Mobile Axe + reflow + target size check
        await page.setViewportSize({ width: 1280, height: 800 });
        await expectLightAndDarkAxeClean(page);
        await page.setViewportSize({ width: 375, height: 812 });
        await expectNoHorizontalOverflow(page);
        await assertInteractiveTargetsInContainer(
          page.locator('[data-testid="unsubscribe-confirm-card"]'),
        );
        await expectLightAndDarkAxeClean(page);

        // Explicit POST confirmation
        await page.locator('[data-testid="unsubscribe-confirm-btn"]').click();
        await expect(page.locator('[data-testid="unsubscribe-confirmed-banner"]')).toBeVisible({
          timeout: 10000,
        });
        expect(await page.evaluate(() => document.cookie)).toBe('');

        // Reload shows persisted already-withdrawn confirmation state idempotently
        await page.reload();
        await expect(page.locator('[data-testid="unsubscribe-confirmed-banner"]')).toBeVisible();
      }

      // Invalid token renders generic error without leaking PII
      await page.goto('/en/u/invalid-unsubscribe-token-999');
      await expect(page.locator('[data-testid="unsubscribe-invalid-banner"]')).toBeVisible();
      await expectLightAndDarkAxeClean(page);
    } finally {
      await ctx.close();
    }
  });
});
