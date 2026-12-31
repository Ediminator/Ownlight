import {
  test,
  expect,
  type Browser,
  type Download,
  type Locator,
  type Page,
} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import esbuild from 'esbuild';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';
import { createFakeSmtpServer, type FakeSmtpServerInstance } from '../helpers/fake-smtp-server';
import { STARTER_WORKFLOW_AUTOMATIONS } from '../../src/server/db/seeds/automations';
import {
  E2E_PROJECT_INQUIRY_2_ID,
  E2E_STAGE_BOOKED_ID,
  E2E_STAGE_DELIVERED_ID,
} from '../helpers/e2e-projects-helper';
import { E2E_CONTRACT_TEMPLATE_WEDDING_ID } from '../helpers/e2e-contracts-helper';
import { E2E_QT_WEDDING_TIMELINE_ID } from '../helpers/e2e-questionnaires-helper';
import type { E8WorkerDriverResult } from '../helpers/e8-worker-driver';

const execFileAsync = promisify(execFile);

interface CreatedE8Resources {
  templateSlugs: string[];
  ruleNames: string[];
  projectIds: string[];
  clients: { id: string; displayName: string }[];
}

async function executeWorkerDriver(
  driverPath: string,
  smtpPort: number,
  drizzleDir: string,
): Promise<E8WorkerDriverResult> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [driverPath, String(smtpPort), drizzleDir],
    { cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024 },
  );
  const resultLine = stdout.split(/\r?\n/).find((line) => line.startsWith('E8_DRIVER_RESULT:'));
  if (!resultLine) {
    throw new Error(`Worker driver did not emit E8_DRIVER_RESULT. Output: ${stdout}`);
  }
  return JSON.parse(resultLine.slice('E8_DRIVER_RESULT:'.length)) as E8WorkerDriverResult;
}

async function bundleWorkerDriver(repoRoot: string): Promise<string> {
  const outDir = path.resolve(repoRoot, '.tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.resolve(outDir, `e8-worker-driver-${String(process.pid)}.mjs`);
  const srcDir = path.resolve(repoRoot, 'src');

  const stubPlugin: esbuild.Plugin = {
    name: 'e8-test-stubs',
    setup(build) {
      build.onResolve({ filter: /^server-only$/ }, () => ({
        path: 'server-only',
        namespace: 'server-only-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'server-only-stub' }, () => ({
        contents: 'export default {};',
        loader: 'js',
      }));

      build.onResolve({ filter: /^next\/headers$/ }, () => ({
        path: 'next/headers',
        namespace: 'next-headers-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'next-headers-stub' }, () => ({
        contents: `
          export async function cookies() {
            const store = globalThis.__e8MockCookies ?? new Map();
            return {
              get: (name) => {
                const v = store.get(name);
                return v ? { name, value: v } : undefined;
              },
              set: (name, value) => store.set(name, value),
              delete: (name) => store.delete(name),
            };
          }
          export async function headers() {
            const store = globalThis.__e8MockHeaders ?? new Map();
            return {
              get: (name) => store.get(String(name).toLowerCase()) ?? null,
            };
          }
        `,
        loader: 'js',
      }));

      build.onResolve({ filter: /^next\/cache$/ }, () => ({
        path: 'next/cache',
        namespace: 'next-cache-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'next-cache-stub' }, () => ({
        contents: 'export function revalidatePath() {} export function revalidateTag() {}',
        loader: 'js',
      }));

      build.onResolve({ filter: /^@\// }, async (args) => {
        const relPath = args.path.slice(2);
        return build.resolve(path.resolve(srcDir, relPath), {
          resolveDir: srcDir,
          kind: args.kind,
        });
      });
    },
  };

  await esbuild.build({
    entryPoints: [path.resolve(repoRoot, 'tests/helpers/e8-worker-driver.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    packages: 'external',
    plugins: [stubPlugin],
  });

  return outFile;
}

async function expectZeroAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function expectLightAndDarkAxeClean(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
  await expectZeroAxeViolations(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  await expectZeroAxeViolations(page);

  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => window.matchMedia('(prefers-color-scheme: light)').matches);
}

async function assertInteractiveTargetsInContainer(container: Locator): Promise<void> {
  const issues = await container.evaluate((root) => {
    const violations: string[] = [];
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, a, select, input:not([type="checkbox"]):not([type="radio"]), textarea, [role="tab"]',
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

async function triggerDsarExportDownload(page: Page): Promise<Download> {
  const downloadPromise = page.waitForEvent('download');
  await page.locator('[data-testid="export-submit-btn"]').click();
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
    await page.locator('[data-testid="export-reauth-submit-btn"]').click();
  }
  return await downloadPromise;
}

async function setStudioCountersignatureMode(
  browser: Browser,
  mode: 'pre_signed' | 'explicit',
): Promise<void> {
  const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
  const page = await ownerContext.newPage();
  try {
    await page.goto('/en/settings/contracts');
    await expect(page.locator('[data-testid="contracts-settings-view"]')).toBeVisible();
    await page.locator('[data-testid="tab-signing"]').click();
    const radioTestId =
      mode === 'pre_signed' ? 'countersignature-mode-presigned' : 'countersignature-mode-explicit';
    await page.locator(`[data-testid="${radioTestId}"]`).check();
    await page.locator('[data-testid="save-signing-settings-btn"]').click();
    await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
      timeout: 10000,
    });
  } finally {
    await ownerContext.close();
  }
}

async function deleteRuleByNameIfPresent(page: Page, ruleName: string): Promise<void> {
  const cards = page.locator('[data-testid^="automation-card-"]', { hasText: ruleName });
  const count = await cards.count();
  for (let i = 0; i < count; i += 1) {
    const card = cards.first();
    const testId = await card.getAttribute('data-testid');
    if (!testId) continue;
    const ruleId = testId.replace('automation-card-', '');
    const deleteBtn = page.locator(`[data-testid="delete-automation-${ruleId}"]`);
    if (await isVisibleWithin(deleteBtn, 1500)) {
      await deleteBtn.click();
      const dialog = page.locator('[data-testid="automation-delete-dialog"]');
      await waitForDialogReady(dialog);
      await page.locator('[data-testid="confirm-delete-automation-btn"]').click();
      await expect(dialog).not.toBeVisible();
    }
  }
}

async function runLocaleUiJourney(
  browser: Browser,
  locale: 'en' | 'de',
  created: CreatedE8Resources,
): Promise<void> {
  const ts = String(Date.now());
  const isDe = locale === 'de';
  const suffix = `${locale.toUpperCase()} ${ts}`;

  const txSlug = `e8-journey-tx-${locale}-${ts}`;
  const txName = `E8 Journey Tx ${suffix}`;
  const mktSlug = `e8-journey-mkt-${locale}-${ts}`;
  const mktName = `E8 Journey Mkt ${suffix}`;

  const stageRuleName = `E8 Stage Booked ${suffix}`;
  const shootRuleName = `E8 Shoot Reminder ${suffix}`;
  const docRuleName = `E8 Doc Signed ${suffix}`;
  const qRuleName = `E8 Questionnaire Done ${suffix}`;
  const mktRuleName = `E8 Marketing Rule ${suffix}`;

  const clientDisplayName = 'Emma & Liam';
  const clientEmail = `emma.liam.e8.${locale}.${ts}@example.com`;
  const projectTitle = isDe ? `E8 Hochzeitsreise ${ts}` : `E8 Wedding Journey ${ts}`;
  const smtpSecretValue = `e8-smtp-secret-${locale}-${ts}`;
  const publicSubnetBase = isDe ? '203.0.113' : '198.51.100';

  const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
  await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ownerContext.newPage();

  try {
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 1: Sidebar NavLinks & /settings -> /settings/emails + SMTP
    // -----------------------------------------------------------------
    await page.goto(`/${locale}`);
    const navLabels = await page.locator('aside nav a span').allInnerTexts();
    const calLabel = isDe ? 'Kalender' : 'Calendar';
    const autoLabel = isDe ? 'Automatisierungen' : 'Automations';
    const setLabel = isDe ? 'Einstellungen' : 'Settings';
    const calIdx = navLabels.indexOf(calLabel);
    const autoIdx = navLabels.indexOf(autoLabel);
    const setIdx = navLabels.indexOf(setLabel);
    expect(calIdx).toBeGreaterThan(-1);
    expect(autoIdx).toBe(calIdx + 1);
    expect(setIdx).toBe(autoIdx + 1);

    await page.goto(`/${locale}/settings`);
    await page.locator('[data-testid="settings-card-emails"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/settings/emails`));
    await expect(page.locator('[data-testid="settings-nav-emails"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-emails-view"]')).toBeVisible();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText(
      isDe ? 'Umgebungs-Fallback (.env)' : 'Environment (.env) Fallback',
    );

    await assertInteractiveTargetsInContainer(page.locator('[data-testid="settings-emails-view"]'));
    await expectLightAndDarkAxeClean(page);

    // Save encrypted DB SMTP config using RFC 5737 TEST-NET-2 (passes SSRF guard when SMTP_ALLOW_PRIVATE_HOSTS is unset)
    await page.locator('[data-testid="smtp-host-input"]').fill('198.51.100.10');
    await page.locator('[data-testid="smtp-security-mode-select"]').selectOption('tls');
    await expect(page.locator('[data-testid="smtp-port-input"]')).toHaveValue('465');
    await page.locator('[data-testid="smtp-username-input"]').fill('e8-studio-relay');
    await page.locator('[data-testid="smtp-password-input"]').fill(smtpSecretValue);
    await page.locator('[data-testid="smtp-from-name-input"]').fill('Solstice & Co. Studio');
    await page.locator('[data-testid="smtp-from-email-input"]').fill('studio@example.org');
    await page.locator('[data-testid="smtp-reply-to-email-input"]').fill('reply@example.org');
    await page.locator('[data-testid="smtp-save-btn"]').click();

    await expect(page.locator('[data-testid="smtp-success-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="smtp-password-input"]')).toHaveValue('');
    await expect(page.locator('[data-testid="smtp-password-stored-hint"]')).toBeVisible();

    const htmlAfterSmtpSave = await page.content();
    expect(htmlAfterSmtpSave).not.toContain(smtpSecretValue);
    expect(htmlAfterSmtpSave).not.toContain('passwordEncrypted');
    expect(htmlAfterSmtpSave).not.toContain('password_encrypted');

    // SendTestEmailDialog -> waitForDialogReady -> Light & Dark Axe -> Test Send -> Close
    await page.locator('[data-testid="open-send-test-email-btn"]').click();
    const testDialog = page.locator('[data-testid="send-test-email-dialog"]');
    await waitForDialogReady(testDialog);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="test-email-recipient-input"]').fill('verify.e8@example.org');
    await page.locator('[data-testid="submit-send-test-email-btn"]').click();
    await expect(page.locator('[data-testid="send-test-email-feedback"]')).toBeVisible({
      timeout: 20000,
    });
    await page.locator('[data-testid="cancel-send-test-email-btn"]').click();
    await expect(testDialog).not.toBeVisible();

    // Reset back to .env fallback so other journeys/specs see clean baseline
    await page.locator('[data-testid="smtp-reset-btn"]').click();
    const resetDialog = page.locator('[data-testid="smtp-reset-confirm-dialog"]');
    await waitForDialogReady(resetDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="confirm-smtp-reset-btn"]').click();
    await expect(resetDialog).not.toBeVisible();
    await expect(page.locator('[data-testid="smtp-source-badge"]')).toContainText(
      isDe ? 'Umgebungs-Fallback (.env)' : 'Environment (.env) Fallback',
    );

    // -----------------------------------------------------------------
    // Step 2: Email Templates (Bilingual Transactional + Marketing + Preview)
    // -----------------------------------------------------------------
    await page.locator('[data-testid="create-email-template-btn"]').click();
    const editorDialog = page.locator('[data-testid="email-template-editor-modal"]');
    await waitForDialogReady(editorDialog);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="email-template-name-input"]').fill(txName);
    await page.locator('[data-testid="email-template-slug-input"]').fill(txSlug);
    await page.locator('[data-testid="email-editor-tab-en"]').click();
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Booking update for {{client.name}} ({{project.stage}})');
    await page
      .locator('[data-testid="email-template-body-en-textarea"]')
      .fill(
        'Hello {{client.name}},\n\nYour **bold** session on {{shoot.date}} is in {{project.stage}}. Open [Portal](https://studio.example/p).',
      );

    await page.locator('[data-testid="email-editor-tab-de"]').click();
    await page
      .locator('[data-testid="email-template-subject-de-input"]')
      .fill('Buchungsupdate für {{client.name}} ({{project.stage}})');
    await page
      .locator('[data-testid="email-template-body-de-textarea"]')
      .fill(
        'Hallo {{client.name}},\n\nIhr **bold** Termin am {{shoot.date}} ist in {{project.stage}}. Zum [Portal](https://studio.example/p).',
      );

    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();
    created.templateSlugs.push(txSlug);

    // Edit to verify v2 version increment
    await page.locator(`[data-testid="edit-email-template-${txSlug}"]`).click();
    await waitForDialogReady(editorDialog);
    await page.locator('[data-testid="email-editor-tab-en"]').click();
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Booking confirmed for {{client.name}} ({{project.stage}})');
    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();
    await expect(page.locator(`[data-testid="email-template-version-${txSlug}"]`)).toContainText(
      'v2',
    );

    // Create Marketing template
    await page.locator('[data-testid="create-email-template-btn"]').click();
    await waitForDialogReady(editorDialog);
    await page.locator('[data-testid="email-template-name-input"]').fill(mktName);
    await page.locator('[data-testid="email-template-slug-input"]').fill(mktSlug);
    await page.locator('[data-testid="email-template-category-marketing"]').check();
    await expect(
      page.locator('[data-testid="email-template-marketing-consent-banner"]'),
    ).toBeVisible();
    await page.locator('[data-testid="email-editor-tab-en"]').click();
    await page
      .locator('[data-testid="email-template-subject-en-input"]')
      .fill('Seasonal mini sessions for {{client.name}}');
    await page
      .locator('[data-testid="email-template-body-en-textarea"]')
      .fill('Hello {{client.name}}, autumn mini sessions are open.');
    await page.locator('[data-testid="email-editor-tab-de"]').click();
    await page
      .locator('[data-testid="email-template-subject-de-input"]')
      .fill('Herbst-Shootings für {{client.name}}');
    await page
      .locator('[data-testid="email-template-body-de-textarea"]')
      .fill('Hallo {{client.name}}, unsere Herbst-Mini-Shootings sind geöffnet.');
    await page.locator('[data-testid="save-email-template-btn"]').click();
    await expect(editorDialog).not.toBeVisible();
    created.templateSlugs.push(mktSlug);

    // Preview Modal -> waitForDialogReady -> Light & Dark Axe -> Emma & Liam check
    await page.locator(`[data-testid="preview-email-template-${txSlug}"]`).click();
    const previewDialog = page.locator('[data-testid="email-template-preview-modal"]');
    await waitForDialogReady(previewDialog);
    await expectLightAndDarkAxeClean(page);

    const previewSubject = page.locator('[data-testid="email-preview-subject"]');
    const previewText = page.locator('[data-testid="email-preview-text"]');
    const previewIframe = page.locator('[data-testid="email-preview-html-iframe"]');

    await page.locator('[data-testid="email-preview-locale-en"]').click();
    await expect(previewSubject).toContainText('Emma & Liam');
    expect(await previewSubject.innerText()).not.toContain('&amp;');
    await expect(previewText).toContainText('Emma & Liam');
    expect(await previewText.innerText()).not.toContain('&amp;');

    await expect(previewIframe).toHaveAttribute('sandbox', '');
    const srcDoc = (await previewIframe.getAttribute('srcdoc')) ?? '';
    expect(srcDoc).toContain('Emma &amp; Liam');
    expect(srcDoc).toContain('<strong>bold</strong>');
    expect(srcDoc).toContain('https://studio.example/p');
    expect(srcDoc).not.toContain('<img');
    expect(srcDoc).not.toContain('<script');

    await page.locator('[data-testid="email-preview-locale-de"]').click();
    await expect(previewSubject).toContainText('Buchungsupdate für Emma & Liam');
    await expect(previewText).toContainText('Hallo Emma & Liam');
    expect(await previewText.innerText()).not.toContain('&amp;');
    await page.locator('[data-testid="close-email-preview-btn"]').click();
    await expect(previewDialog).not.toBeVisible();

    // Mobile 375px check on /settings/emails
    await page.setViewportSize({ width: 375, height: 667 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false);
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 3: /automations via sidebar NavLinks, starter paused check, Cycle Guard & Rules
    // -----------------------------------------------------------------
    await page.locator(`aside nav a[href="/${locale}/automations"]`).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/automations`));
    await expect(page.locator('[data-testid="automations-list-section"]')).toBeVisible();

    for (const seed of STARTER_WORKFLOW_AUTOMATIONS) {
      await expect(page.locator(`[data-testid="automation-status-${seed.id}"]`)).toContainText(
        isDe ? 'Pausiert' : 'Paused',
      );
    }

    await assertInteractiveTargetsInContainer(page.locator('[data-testid="automations-page"]'));
    await expectLightAndDarkAxeClean(page);

    // Cycle rejection check (self-loop Booked -> Booked)
    await page.locator('[data-testid="create-automation-btn"]').click();
    const ruleModal = page.locator('[data-testid="automation-rule-modal"]');
    await waitForDialogReady(ruleModal);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="automation-name-input"]').fill(`E8 Cycle ${suffix}`);
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page.locator('[data-testid="automation-action-type-0"]').selectOption('move_stage');
    await page
      .locator('[data-testid="automation-action-target-stage-0"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page.locator('[data-testid="save-automation-modal-btn"]').click();

    const cycleBanner = page.locator('[data-testid="automation-modal-error-banner"]');
    await expect(cycleBanner).toBeVisible();
    await expect(cycleBanner).toHaveAttribute('role', 'alert');
    await expect(cycleBanner).toContainText(isDe ? 'Zyklus erkannt' : 'Cycle detected');
    await page.locator('[data-testid="cancel-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();

    // Resolve newly created template IDs from select options
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(ruleModal);
    const txTplId = await page
      .locator('[data-testid="automation-action-template-0"] option', { hasText: txName })
      .first()
      .getAttribute('value');
    const mktTplId = await page
      .locator('[data-testid="automation-action-template-0"] option', { hasText: mktName })
      .first()
      .getAttribute('value');
    expect(txTplId).toBeTruthy();
    expect(mktTplId).toBeTruthy();

    // Rule 1: stage_changed -> Booked
    await page.locator('[data-testid="automation-name-input"]').fill(stageRuleName);
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_BOOKED_ID);
    await page.locator('[data-testid="automation-action-template-0"]').selectOption(txTplId ?? '');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();
    created.ruleNames.push(stageRuleName);

    // Rule 2: days_before_shoot (3 days, 09:00 shoot.timezone)
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(shootRuleName);
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('days_before_shoot');
    await page.locator('[data-testid="automation-offset-days-input"]').fill('3');
    await page.locator('[data-testid="automation-send-time-input"]').fill('09:00');
    await page.locator('[data-testid="automation-action-template-0"]').selectOption(txTplId ?? '');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();
    created.ruleNames.push(shootRuleName);

    // Rule 3: document_signed
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(docRuleName);
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('document_signed');
    await page.locator('[data-testid="automation-action-template-0"]').selectOption(txTplId ?? '');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();
    created.ruleNames.push(docRuleName);

    // Rule 4: questionnaire_completed
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(qRuleName);
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('questionnaire_completed');
    await page.locator('[data-testid="automation-action-template-0"]').selectOption(txTplId ?? '');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();
    created.ruleNames.push(qRuleName);

    // Rule 5: marketing stage_changed -> Delivered
    await page.locator('[data-testid="create-automation-btn"]').click();
    await waitForDialogReady(ruleModal);
    await page.locator('[data-testid="automation-name-input"]').fill(mktRuleName);
    await page.locator('[data-testid="automation-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="automation-enabled-checkbox"]').check();
    await page
      .locator('[data-testid="automation-trigger-type-select"]')
      .selectOption('stage_changed');
    await page
      .locator('[data-testid="automation-to-stage-select"]')
      .selectOption(E2E_STAGE_DELIVERED_ID);
    await page.locator('[data-testid="automation-action-template-0"]').selectOption(mktTplId ?? '');
    await page.locator('[data-testid="save-automation-modal-btn"]').click();
    await expect(ruleModal).not.toBeVisible();
    created.ruleNames.push(mktRuleName);

    // -----------------------------------------------------------------
    // Step 4: Create Client (Emma & Liam), Wedding Project & Europe/Berlin Shoot
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/clients/new`);
    await page.locator('[data-testid="display-name-input"]').fill(clientDisplayName);
    await page.locator('[data-testid="given-name-input"]').fill('Emma');
    await page.locator('[data-testid="family-name-input"]').fill(`E8${ts}`);
    await page.locator('[data-testid="email-input"]').fill(clientEmail);
    await page.locator('[data-testid="preferred-locale-select"]').selectOption(locale);
    await page.locator('[data-testid="submit-client-btn"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/clients/[0-9a-f-]{36}`), {
      timeout: 10000,
    });
    const clientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
    expect(clientId).not.toBe('');
    created.clients.push({ id: clientId, displayName: clientDisplayName });

    await page.goto(`/${locale}/projects?view=list`);
    await page.locator('[data-testid="new-project-btn"]').first().click();
    const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
    await waitForDialogReady(newProjectDialog);
    await page.locator('[data-testid="new-project-title-input"]').fill(projectTitle);
    await page.locator('[data-testid="new-project-client-select"]').selectOption(clientId);
    await page.locator('[data-testid="new-project-type-select"]').selectOption('wedding');
    await page.locator('[data-testid="new-project-price-input"]').fill('3500.00');
    await page.locator('[data-testid="new-project-submit-btn"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/projects/[0-9a-f-]{36}`), {
      timeout: 10000,
    });
    const projectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
    expect(projectId).not.toBe('');
    created.projectIds.push(projectId);

    // Add future shoot in Europe/Berlin (+20 days) -> materializes scheduled days_before_shoot run
    await page.locator('[data-testid="tab-shoots"]').click();
    await page.locator('[data-testid="add-shoot-btn"]').click();
    const shootDialog = page.locator('[data-testid="add-shoot-dialog"]');
    await waitForDialogReady(shootDialog);
    const futureStart = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    futureStart.setHours(14, 0, 0, 0);
    const futureEnd = new Date(futureStart.getTime() + 2 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const toInputVal = (d: Date) =>
      `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    await page
      .locator('[data-testid="add-shoot-title-input"]')
      .fill(isDe ? 'Hochzeitstag Shooting' : 'Wedding Day Shoot');
    await page.locator('[data-testid="add-shoot-starts-at-input"]').fill(toInputVal(futureStart));
    await page.locator('[data-testid="add-shoot-ends-at-input"]').fill(toInputVal(futureEnd));
    await page.locator('[data-testid="add-shoot-timezone-input"]').fill('Europe/Berlin');
    await page.locator('[data-testid="add-shoot-submit-btn"]').click();
    await expect(shootDialog).not.toBeVisible({ timeout: 10000 });

    // -----------------------------------------------------------------
    // Step 5: Dry-Run Simulation + Pause / Hold / Resume / Cancel Pending
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/automations`);
    await expect(page.locator('[data-testid="automation-run-log-section"]')).toBeVisible();
    const runsTabCountBefore = await page.locator('[data-testid="run-log-tab-runs"]').innerText();

    const shootRuleCard = page.locator('[data-testid^="automation-card-"]', {
      hasText: shootRuleName,
    });
    const shootRuleId = ((await shootRuleCard.getAttribute('data-testid')) ?? '').replace(
      'automation-card-',
      '',
    );
    expect(shootRuleId).not.toBe('');

    const mktRuleCard = page.locator('[data-testid^="automation-card-"]', {
      hasText: mktRuleName,
    });
    const mktRuleId = ((await mktRuleCard.getAttribute('data-testid')) ?? '').replace(
      'automation-card-',
      '',
    );
    expect(mktRuleId).not.toBe('');

    // Dry-run on shoot rule (Europe/Berlin timezone schedule)
    await page.locator(`[data-testid="dry-run-automation-${shootRuleId}"]`).click();
    const dryRunModal = page.locator('[data-testid="automation-dry-run-modal"]');
    await waitForDialogReady(dryRunModal);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="dry-run-project-select"]').selectOption(projectId);
    await expect(page.locator('[data-testid="dry-run-scheduled-local"]')).toContainText(
      'Europe/Berlin',
    );
    await expect(page.locator('[data-testid="dry-run-scheduled-utc"]')).toContainText('Z');
    await page.locator('[data-testid="close-dry-run-modal-btn"]').click();
    await expect(dryRunModal).not.toBeVisible();

    // Dry-run on marketing rule against unconsented project -> suppressed: missing_marketing_consent
    await page.locator(`[data-testid="dry-run-automation-${mktRuleId}"]`).click();
    await waitForDialogReady(dryRunModal);
    await page.locator('[data-testid="dry-run-project-select"]').selectOption(projectId);
    await page.locator('[data-testid="dry-run-run-btn"]').click();
    await expect(page.locator('[data-testid="dry-run-consent-status-0-0"]')).toContainText(
      'suppressed: missing_marketing_consent',
    );
    await page.locator('[data-testid="close-dry-run-modal-btn"]').click();
    await expect(dryRunModal).not.toBeVisible();

    await page.reload();
    await expect(page.locator('[data-testid="run-log-tab-runs"]')).toHaveText(runsTabCountBefore);

    // Pause -> held -> Resume -> scheduled -> Cancel all pending
    await expect(
      page.locator(`[data-testid="automation-pending-count-${shootRuleId}"]`),
    ).toContainText(isDe ? '1 ausstehend' : '1 pending');

    await page.locator(`[data-testid="toggle-automation-${shootRuleId}"]`).click();
    const toggleDialog = page.locator('[data-testid="automation-toggle-dialog"]');
    await waitForDialogReady(toggleDialog);
    await page.locator('[data-testid="confirm-toggle-automation-btn"]').click();
    await expect(toggleDialog).not.toBeVisible();
    await expect(page.locator(`[data-testid="automation-status-${shootRuleId}"]`)).toContainText(
      isDe ? 'Pausiert' : 'Paused',
    );

    await page.locator(`[data-testid="toggle-automation-${shootRuleId}"]`).click();
    await waitForDialogReady(toggleDialog);
    await page.locator('[data-testid="confirm-toggle-automation-btn"]').click();
    await expect(toggleDialog).not.toBeVisible();
    await expect(page.locator(`[data-testid="automation-status-${shootRuleId}"]`)).toContainText(
      isDe ? 'Aktiv' : 'Active',
    );

    await page.locator(`[data-testid="cancel-pending-automation-${shootRuleId}"]`).click();
    const cancelPendingDialog = page.locator('[data-testid="automation-cancel-pending-dialog"]');
    await waitForDialogReady(cancelPendingDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="confirm-cancel-pending-btn"]').click();
    await expect(cancelPendingDialog).not.toBeVisible();
    await expect(
      page.locator(`[data-testid="automation-pending-count-${shootRuleId}"]`),
    ).toContainText(isDe ? '0 ausstehend' : '0 pending');

    // -----------------------------------------------------------------
    // Step 6: Cross-Epic Triggers (stage_changed, document_signed, questionnaire_completed)
    // -----------------------------------------------------------------
    // 6a. stage_changed -> Booked
    await page.goto(`/${locale}/projects/${projectId}`);
    await page.locator('[data-testid="stage-step-booked"]').click();
    const warningDialog = page.locator('[data-testid="task-warning-dialog"]');
    if (await isVisibleWithin(warningDialog, 2000)) {
      await page.locator('[data-testid="task-warning-confirm-btn"]').click();
      await expect(warningDialog).not.toBeVisible({ timeout: 10000 });
    }
    await expect(page.locator('[data-testid="stage-step-booked"]')).toHaveAttribute(
      'aria-current',
      'step',
      { timeout: 10000 },
    );

    // 6b. document_signed: explicit mode -> signed_by_client does NOT fire; countersigned 'signed' DOES fire
    await setStudioCountersignatureMode(browser, 'explicit');
    await page.goto(`/${locale}/projects/${projectId}/contracts/new`);
    await expect(page.locator('[data-testid="contract-composer"]')).toBeVisible();
    await page
      .locator('[data-testid="contract-template-select"]')
      .selectOption(E2E_CONTRACT_TEMPLATE_WEDDING_ID);
    await page.locator('[data-testid="open-send-contract-btn"]').click();
    const sendContractModal = page.locator('[data-testid="send-contract-modal"]');
    await waitForDialogReady(sendContractModal);
    await page.locator('[data-testid="confirm-send-contract-btn"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/projects/${projectId}\\?contractSent=1`), {
      timeout: 15000,
    });

    await page.locator('[data-testid="tab-contracts"]').click();
    const contractItem = page.locator('[data-testid^="contract-item-"]').first();
    const contractId = ((await contractItem.getAttribute('data-testid')) ?? '').replace(
      'contract-item-',
      '',
    );
    expect(contractId).not.toBe('');

    await page.locator(`[data-testid="contract-copy-link-btn-${contractId}"]`).click();
    await expect(page.locator('[data-testid="contract-link-copied-feedback"]')).toBeVisible();
    const copiedContractUrl = await page.evaluate(() => navigator.clipboard.readText());
    const contractToken = /\/c\/([A-Za-z0-9_-]+)/.exec(copiedContractUrl)?.[1] ?? '';
    expect(contractToken).not.toBe('');

    const signingCtx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': `${publicSubnetBase}.211` },
    });
    try {
      const signPage = await signingCtx.newPage();
      await signPage.goto(`/${locale}/c/${contractToken}`);
      await signPage.locator('[data-testid="open-signing-modal-btn"]').click();
      const signingModal = signPage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signingModal);
      await signPage.locator('[data-testid="signature-tab-type"]').click();
      await signPage.locator('[data-testid="signing-legal-name-input"]').fill('Emma Meyer');
      await signPage.locator('[data-testid="signing-email-input"]').fill(clientEmail);
      await signPage.locator('[data-testid="signing-consent-checkbox"]').check();
      await signPage.locator('[data-testid="submit-signing-btn"]').click();
      await expect(signingModal).not.toBeVisible({ timeout: 15000 });
      await expect(
        signPage.locator('[data-testid="contract-awaiting-countersign-banner"]'),
      ).toBeVisible();
    } finally {
      await signingCtx.close();
    }

    // Verify document_signed rule has ZERO runs on signed_by_client
    await page.goto(`/${locale}/automations`);
    await expect(
      page.locator('[data-testid^="run-log-item-"]', { hasText: docRuleName }),
    ).toHaveCount(0);

    // Owner countersigns contract -> status === 'signed' -> document_signed run materialized
    await page.goto(`/${locale}/projects/${projectId}/contracts/${contractId}`);
    await page.locator('[data-testid="open-countersign-modal-btn"]').click();
    const countersignModal = page.locator('[data-testid="studio-countersign-modal"]');
    await waitForDialogReady(countersignModal);
    await page.locator('[data-testid="confirm-countersign-btn"]').click();
    await expect(countersignModal).not.toBeVisible({ timeout: 15000 });

    // 6c. questionnaire_completed
    await page.goto(`/${locale}/projects/${projectId}/questionnaires/new`);
    await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
    await page
      .locator('[data-testid="questionnaire-template-select"]')
      .selectOption(E2E_QT_WEDDING_TIMELINE_ID);
    await page.locator('[data-testid="questionnaire-locale-select"]').selectOption(locale);
    await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
    await expect(page).toHaveURL(
      new RegExp(`/${locale}/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
      { timeout: 10000 },
    );
    const questionnaireId = page.url().split('/').pop() ?? '';

    await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
    const sendQModal = page.locator('[data-testid="send-questionnaire-modal"]');
    await waitForDialogReady(sendQModal);
    await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();
    await expect(page.locator('[data-testid="sent-questionnaire-share-url"]')).toBeVisible({
      timeout: 10000,
    });
    const shareQVal = await page
      .locator('[data-testid="sent-questionnaire-share-url"]')
      .inputValue();
    const qToken = /\/q\/([A-Za-z0-9_-]+)/.exec(shareQVal)?.[1] ?? '';
    expect(qToken).not.toBe('');
    await page.locator('[data-testid="done-send-questionnaire-btn"]').click();

    const qClientCtx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': `${publicSubnetBase}.212` },
    });
    try {
      const qPage = await qClientCtx.newPage();
      await qPage.goto(`/${locale}/q/${qToken}`);
      await qPage.locator('[data-testid="input-couple_names"]').fill('Emma & Liam');
      await qPage.locator('[data-testid="q-day_timeline-0-time"]').fill('14:00');
      await qPage
        .locator('[data-testid="q-day_timeline-0-title"]')
        .fill(isDe ? 'Freie Trauung' : 'Ceremony');
      await qPage.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(qPage.locator('[data-testid="questionnaire-completed-banner"]')).toBeVisible({
        timeout: 15000,
      });
    } finally {
      await qClientCtx.close();
    }

    // Verify stage_changed, document_signed, and questionnaire_completed runs exist in Run Log
    await page.goto(`/${locale}/automations`);
    await expect(
      page.locator('[data-testid^="run-log-item-"]', { hasText: stageRuleName }).first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid^="run-log-item-"]', { hasText: docRuleName }).first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid^="run-log-item-"]', { hasText: qRuleName }).first(),
    ).toBeVisible();

    // Mobile 375px check + Light/Dark Axe on /automations
    await page.setViewportSize({ width: 375, height: 667 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false);
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 7: Marketing Consent Grant via Client UI + Timeline & DSAR Export
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/clients/${clientId}`);
    await expect(page.locator('[data-testid="client-timeline-section"]')).toBeVisible();
    await assertInteractiveTargetsInContainer(
      page.locator('[data-testid="client-timeline-section"]'),
    );

    await page.locator('[data-testid="record-consent-btn"]').click();
    const consentDialog = page.locator('[data-testid="consent-dialog"]');
    await waitForDialogReady(consentDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="consent-purpose-marketing"]').check();
    await page.locator('[data-testid="consent-status-granted"]').check();
    await page.locator('[data-testid="consent-method-select"]').selectOption('in_person');
    await page.locator('[data-testid="consent-dialog-submit-btn"]').click();
    await expect(consentDialog).not.toBeVisible();
    await page.reload();
    await expect(page.locator('[data-event-type="consent.granted"]').first()).toBeVisible();

    // Verify E8 + E3 + E4 timeline events on seeded Client (E2E_PROJECT_INQUIRY_2_ID) in current locale
    await page.goto(`/${locale}/projects/${E2E_PROJECT_INQUIRY_2_ID}`);
    const seededClientHref = await page
      .locator('[data-testid="project-client-link"]')
      .getAttribute('href');
    const seededClientId = /\/clients\/([0-9a-f-]{36})/.exec(seededClientHref ?? '')?.[1] ?? '';
    expect(seededClientId).not.toBe('');

    await page.goto(`/${locale}/clients/${seededClientId}`);
    const timelineEvents = isDe
      ? [
          { type: 'shoot.scheduled', label: 'Shooting geplant' },
          { type: 'appointment.scheduled', label: 'Termin vereinbart' },
          { type: 'appointment.cancelled', label: 'Termin abgesagt' },
          { type: 'email.sent', label: 'Automatisierte E-Mail gesendet' },
          { type: 'automation.executed', label: 'Workflow-Automatisierung ausgeführt' },
          { type: 'automation.failed', label: 'Workflow-Automatisierung fehlgeschlagen' },
        ]
      : [
          { type: 'shoot.scheduled', label: 'Shoot scheduled' },
          { type: 'appointment.scheduled', label: 'Appointment scheduled' },
          { type: 'appointment.cancelled', label: 'Appointment cancelled' },
          { type: 'email.sent', label: 'Automated email sent' },
          { type: 'automation.executed', label: 'Workflow automation executed' },
          { type: 'automation.failed', label: 'Workflow automation failed' },
        ];

    for (const item of timelineEvents) {
      const row = page.locator(`[data-event-type="${item.type}"]`).first();
      await expect(row).toBeVisible();
      await expect(row).toContainText(item.label);
      await expect(row.locator('span[aria-hidden="true"] svg')).toBeVisible();
    }

    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 375, height: 667 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false);
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // DSAR JSON export verification on seeded E8 client
    await page.locator('[data-testid^="export-contact-btn-"]').first().click();
    const exportDialog = page.locator('[data-testid="export-data-dialog"]');
    await waitForDialogReady(exportDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="export-format-json-btn"]').click();
    const dsarDownload = await triggerDsarExportDownload(page);
    const dsarPath = await dsarDownload.path();
    expect(dsarPath).toBeTruthy();
    if (dsarPath) {
      const rawExport = fs.readFileSync(dsarPath, 'utf8');
      expect(rawExport).not.toContain('password_encrypted');
      expect(rawExport).not.toContain('passwordEncrypted');
      expect(rawExport).not.toContain('dedupe_key');
      expect(rawExport).not.toContain('dedupeKey');
      expect(rawExport).not.toContain('error_summary');
      expect(rawExport).not.toContain('error_code');

      const parsed = JSON.parse(rawExport) as {
        schema: string;
        categories?: {
          emails_automations?: { record_type: string; status: string }[];
        };
      };
      expect(parsed.schema).toBe('ownlight.dsar.v1');
      const e8Items = parsed.categories?.emails_automations ?? [];
      expect(e8Items.length).toBeGreaterThan(0);
      expect(e8Items.some((item) => item.record_type === 'email_message')).toBe(true);
      expect(e8Items.some((item) => item.record_type === 'automation_run')).toBe(true);
    }

    // Touch questionnaireId so unused check stays satisfied
    expect(questionnaireId).not.toBe('');
  } finally {
    await ownerContext.close();
  }
}

test.describe.serial('TASK-0105: Epic E8 Complete E2E Journey Regression Test', () => {
  const created: CreatedE8Resources = {
    templateSlugs: [],
    ruleNames: [],
    projectIds: [],
    clients: [],
  };

  let fakeSmtp: FakeSmtpServerInstance | null = null;
  let bundledDriverPath = '';

  test.beforeAll(async () => {
    fakeSmtp = await createFakeSmtpServer();
    bundledDriverPath = await bundleWorkerDriver(process.cwd());
  });

  test.afterAll(async ({ browser }) => {
    if (fakeSmtp) {
      await fakeSmtp.close();
      fakeSmtp = null;
    }
    if (bundledDriverPath && fs.existsSync(bundledDriverPath)) {
      fs.unlinkSync(bundledDriverPath);
    }

    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
      // Restore countersignature mode to pre_signed baseline
      await page.goto('/en/settings/contracts');
      if (await isVisibleWithin(page.locator('[data-testid="tab-signing"]'), 2000)) {
        await page.locator('[data-testid="tab-signing"]').click();
        await page.locator('[data-testid="countersignature-mode-presigned"]').check();
        await page.locator('[data-testid="save-signing-settings-btn"]').click();
        await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
          timeout: 10000,
        });
      }

      // Reset SMTP settings if enabled
      await page.goto('/en/settings/emails');
      const resetBtn = page.locator('[data-testid="smtp-reset-btn"]');
      if (await isVisibleWithin(resetBtn, 1500)) {
        await resetBtn.click();
        const resetDialog = page.locator('[data-testid="smtp-reset-confirm-dialog"]');
        await waitForDialogReady(resetDialog);
        await page.locator('[data-testid="confirm-smtp-reset-btn"]').click();
        await expect(resetDialog).not.toBeVisible();
      }

      // Delete created automation rules
      if (created.ruleNames.length > 0) {
        await page.goto('/en/automations');
        for (const name of created.ruleNames) {
          await deleteRuleByNameIfPresent(page, name);
        }
      }

      // Archive created email templates
      if (created.templateSlugs.length > 0) {
        await page.goto('/en/settings/emails');
        for (const slug of created.templateSlugs) {
          const archiveBtn = page.locator(`[data-testid="archive-email-template-${slug}"]`);
          if (await isVisibleWithin(archiveBtn, 1500)) {
            await archiveBtn.click();
            const dialog = page.locator('[data-testid="email-template-archive-dialog"]');
            await waitForDialogReady(dialog);
            await page.locator('[data-testid="confirm-archive-email-template-btn"]').click();
            await expect(dialog).not.toBeVisible();
          }
        }
      }

      // Delete created projects
      for (const projectId of created.projectIds) {
        await page.goto('/en/projects?view=list');
        page.once('dialog', (dialog) => void dialog.accept());
        const trigger = page.locator(`[data-testid="project-actions-trigger-${projectId}"]`);
        if (await isVisibleWithin(trigger, 2000)) {
          await trigger.click();
          const deleteBtn = page.locator(`[data-testid="project-action-delete-${projectId}"]`);
          if (await isVisibleWithin(deleteBtn, 2000)) {
            await deleteBtn.click();
            await expect(
              page.locator(`[data-testid="project-table-row-${projectId}"]`),
            ).not.toBeVisible({ timeout: 5000 });
          }
        }
      }

      // Erase created clients
      for (const client of created.clients) {
        await page.goto(`/en/clients/${client.id}`);
        const deleteBtn = page.locator('[data-testid="delete-client-btn"]');
        if (await isVisibleWithin(deleteBtn, 2000)) {
          await deleteBtn.click();
          const confirmInput = page.locator('[data-testid="erasure-confirmation-input"]');
          if (await isVisibleWithin(confirmInput, 2000)) {
            await confirmInput.fill(client.displayName);
            await page.locator('[data-testid="erasure-submit-btn"]').click();
            await expect(page).toHaveURL(/\/en\/clients/, { timeout: 5000 });
          }
        }
      }
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-3: Unauthenticated requests to /settings/emails and /automations redirect to sign-in in EN and DE', async ({
    browser,
  }) => {
    const unauthContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const unauthPage = await unauthContext.newPage();

    try {
      for (const locale of ['en', 'de'] as const) {
        await unauthPage.goto(`/${locale}/settings/emails`);
        await expect(unauthPage).toHaveURL(
          new RegExp(`/${locale}/sign-in\\?callbackUrl=%2F${locale}%2Fsettings%2Femails`),
        );
        expect(await unauthPage.content()).not.toContain('data-testid="smtp-settings-card"');

        await unauthPage.goto(`/${locale}/automations`);
        await expect(unauthPage).toHaveURL(
          new RegExp(`/${locale}/sign-in\\?callbackUrl=%2F${locale}%2Fautomations`),
        );
        expect(await unauthPage.content()).not.toContain('data-testid="automations-list-section"');
      }
    } finally {
      await unauthContext.close();
    }
  });

  test('AC-1, AC-2, AC-4 (EN): Full Epic E8 UI journey in English with Responsive & WCAG 2.2 AA Axe checks', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleUiJourney(browser, 'en', created);
  });

  test('AC-1, AC-2, AC-4 (DE): Full Epic E8 UI journey in German with Responsive & WCAG 2.2 AA Axe checks', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleUiJourney(browser, 'de', created);
  });

  test('AC-1, AC-2: Worker execution, outbox delivery, RFC 3834 headers, unescaped Emma & Liam, CRLF stripping, marketing consent gate (EN/DE opt-out footer), >24h stale_window, and DSAR parity over real local SMTP', async () => {
    test.setTimeout(90000);
    expect(fakeSmtp).not.toBeNull();
    expect(bundledDriverPath).not.toBe('');
    if (!fakeSmtp) return;

    fakeSmtp.reset();
    const result = await executeWorkerDriver(
      bundledDriverPath,
      fakeSmtp.port,
      path.resolve(process.cwd(), 'drizzle'),
    );

    // 1. Trigger execution & pause/resume/stale_window assertions
    expect(result.stageChangedSentCount).toBe(1);
    expect(result.shootScheduledForUtc).toBe('2027-07-12T07:00:00.000Z');
    expect(result.pauseHeldCount).toBe(1);
    expect(result.resumeRestoredCount).toBe(1);
    expect(result.resumeStaleSkippedCount).toBe(1);
    expect(result.staleRunSkipReason).toBe('stale_window');
    expect(result.daysBeforeShootSentCount).toBe(1);
    expect(result.docRunsOnClientSigned).toBe(0);
    expect(result.docRunsOnCountersigned).toBe(1);
    expect(result.questionnaireRunsCreated).toBe(1);

    // 2. Marketing consent gate: suppressed before consent, delivered in EN & DE after grant
    expect(result.suppressedEmailStatus).toBe('suppressed');
    expect(result.suppressedEmailReason).toBe('missing_marketing_consent');
    expect(result.suppressedMailDelta).toBe(0);
    expect(result.enMarketingSentCount).toBe(1);
    expect(result.deMarketingSentCount).toBe(1);

    // 3. DSAR export parity & audit PII-free verification (I1-S01)
    expect(result.dsarHasEmailsAutomations).toBe(true);
    expect(result.dsarExportLength).toBeGreaterThan(200);
    expect(result.dsarLeaksSensitiveKeys).toBe(false);
    expect(result.auditCount).toBeGreaterThan(0);
    expect(result.auditLeaksPiiOrBodies).toBe(false);
    expect(result.crlfSentCount).toBe(1);

    // 4. Real wire-level SMTP inspection (7 E8 automation emails: 4 transactional + 1 EN marketing + 1 DE marketing + 1 active CRLF check)
    const e8AutomationEmails = fakeSmtp.messages.filter((msg) =>
      /^(Update for |Autumn sessions for |Herbst-Shootings für |Notice for )/.test(msg.subject),
    );
    expect(e8AutomationEmails).toHaveLength(7);

    for (const msg of e8AutomationEmails) {
      expect(msg.headers.get('auto-submitted')).toBe('auto-generated');
      expect(msg.headers.get('precedence')).toBe('bulk');
      expect(msg.headers.get('x-auto-response-suppress')).toBe('All');

      // CRLF stripped from Subject and headers
      expect(msg.subject).not.toMatch(/[\r\n\x00]/);
      expect(msg.subject).toContain('Emma & Liam');
      expect(msg.subject).not.toContain('&amp;');

      // Plain text unescaped, HTML escaped and strictly tracking-free
      expect(msg.text).toBeTruthy();
      expect(msg.text).toContain('Emma & Liam');
      expect(msg.text).not.toContain('&amp;');

      expect(msg.html).toBeTruthy();
      expect(msg.html).toContain('Emma &amp; Liam');
      expect(msg.html).not.toContain('<img');
      expect(msg.html).not.toContain('<script');
    }

    // Active CRLF injection check (I1-S02): injected Bcc header line was collapsed into Subject, never promoted to MIME Bcc header
    const crlfMail = e8AutomationEmails.find((msg) => msg.subject.startsWith('Notice for '));
    expect(crlfMail).toBeDefined();
    expect(crlfMail?.headers.has('bcc')).toBe(false);
    expect(crlfMail?.subject).toBe('Notice for Emma & Liam — Gala  Bcc: injected@example.org');

    // Verify transactional emails contain rendered Markdown bold & direct link (no click tracking)
    const txMail = e8AutomationEmails.find((msg) => msg.subject.startsWith('Update for '));
    expect(txMail).toBeDefined();
    expect(txMail?.html).toContain('<strong>shoot</strong>');
    expect(txMail?.html).toContain('https://studio.example/p');
    expect(txMail?.text).not.toContain('simply reply to this email');

    // Verify EN & DE marketing emails carry localized reply-to opt-out footer
    const enMarketingMail = e8AutomationEmails.find((msg) =>
      msg.subject.startsWith('Autumn sessions for '),
    );
    expect(enMarketingMail).toBeDefined();
    expect(enMarketingMail?.rcptTo).toContain('emma.liam.e8@example.com');
    expect(enMarketingMail?.text).toContain(
      'To opt out of future studio updates, simply reply to this email.',
    );
    expect(enMarketingMail?.html).toContain(
      'To opt out of future studio updates, simply reply to this email.',
    );

    const deMarketingMail = e8AutomationEmails.find((msg) =>
      msg.subject.startsWith('Herbst-Shootings für '),
    );
    expect(deMarketingMail).toBeDefined();
    expect(deMarketingMail?.rcptTo).toContain('emma.liam.de.e8@example.com');
    expect(deMarketingMail?.text).toContain(
      'Wenn Sie keine weiteren Studio-Informationen erhalten möchten, antworten Sie einfach auf diese E-Mail.',
    );
    expect(deMarketingMail?.html).toContain(
      'Wenn Sie keine weiteren Studio-Informationen erhalten möchten, antworten Sie einfach auf diese E-Mail.',
    );
  });
});
