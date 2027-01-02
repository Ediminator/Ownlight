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
import { E2E_PROJECT_BOOKED_ID, E2E_PROJECT_EDITING_ID } from '../helpers/e2e-projects-helper';
import { E2E_CATALOGUE_ITEM_1_ID, E2E_PACKAGE_WEDDING_ID } from '../helpers/e2e-proposals-helper';
import { E2E_CONTRACT_TEMPLATE_WEDDING_ID } from '../helpers/e2e-contracts-helper';
import { E2E_QT_PORTRAIT_PREFS_ID } from '../helpers/e2e-questionnaires-helper';
import {
  E2E_JOURNEY_MAGIC_LINK_DE_TOKEN,
  E2E_JOURNEY_MAGIC_LINK_EN_TOKEN,
  E2E_JOURNEY_UNSUB_DE_TOKEN,
  E2E_JOURNEY_UNSUB_EN_TOKEN,
} from '../helpers/e2e-portal-helper';
import type { E9WorkerDriverResult } from '../helpers/e9-worker-driver';

const execFileAsync = promisify(execFile);

const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const SVG_XSS_BUFFER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  'utf8',
);

function buildPngChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.byteLength, 0);
  header.write(type, 4, 4, 'ascii');
  const crc = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
  return Buffer.concat([header, data, crc]);
}

function buildTinyPngWithExifAndText(): Buffer {
  // Insert synthetic eXIf and tEXt chunks right after PNG signature (8) + IHDR chunk (25) = offset 33
  const head = TINY_PNG_BUFFER.subarray(0, 33);
  const tail = TINY_PNG_BUFFER.subarray(33);
  const exifChunk = buildPngChunk('eXIf', Buffer.from('MM\0*\0\0\0\x08GPS_HOME_ADDR', 'ascii'));
  const textChunk = buildPngChunk('tEXt', Buffer.from('Author\0Synthetic Photographer', 'latin1'));
  return Buffer.concat([head, exifChunk, textChunk, tail]);
}

interface CreatedE9Resources {
  projectIds: string[];
  clients: { id: string; displayName: string }[];
}

async function executeWorkerDriver(
  driverPath: string,
  smtpPort: number,
  drizzleDir: string,
): Promise<E9WorkerDriverResult> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [driverPath, String(smtpPort), drizzleDir],
    { cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024 },
  );
  const resultLine = stdout.split(/\r?\n/).find((line) => line.startsWith('E9_DRIVER_RESULT:'));
  if (!resultLine) {
    throw new Error(`Worker driver did not emit E9_DRIVER_RESULT. Output: ${stdout}`);
  }
  return JSON.parse(resultLine.slice('E9_DRIVER_RESULT:'.length)) as E9WorkerDriverResult;
}

async function bundleWorkerDriver(repoRoot: string): Promise<string> {
  const outDir = path.resolve(repoRoot, '.tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.resolve(outDir, `e9-worker-driver-${String(process.pid)}.mjs`);
  const srcDir = path.resolve(repoRoot, 'src');

  const stubPlugin: esbuild.Plugin = {
    name: 'e9-test-stubs',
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
            const store = globalThis.__e9MockCookies ?? new Map();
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
            const store = globalThis.__e9MockHeaders ?? new Map();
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
    entryPoints: [path.resolve(repoRoot, 'tests/helpers/e9-worker-driver.ts')],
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

async function createClientAndProjectWithPortal(
  page: Page,
  locale: 'en' | 'de',
  opts: {
    displayName: string;
    givenName: string;
    familyName: string;
    email: string;
    projectTitle: string;
    projectType: 'wedding' | 'portrait';
  },
): Promise<{ clientId: string; projectId: string; portalToken: string }> {
  await page.goto(`/${locale}/clients/new`);
  await page.locator('[data-testid="display-name-input"]').fill(opts.displayName);
  await page.locator('[data-testid="given-name-input"]').fill(opts.givenName);
  await page.locator('[data-testid="family-name-input"]').fill(opts.familyName);
  await page.locator('[data-testid="email-input"]').fill(opts.email);
  await page.locator('[data-testid="preferred-locale-select"]').selectOption(locale);
  await page.locator('[data-testid="submit-client-btn"]').click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/clients/[0-9a-f-]{36}`), {
    timeout: 10000,
  });
  const clientId = /\/clients\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
  expect(clientId).not.toBe('');

  await page.goto(`/${locale}/projects?view=list`);
  await page.locator('[data-testid="new-project-btn"]').first().click();
  const newProjectDialog = page.locator('[data-testid="new-project-dialog"]');
  await waitForDialogReady(newProjectDialog);
  await page.locator('[data-testid="new-project-title-input"]').fill(opts.projectTitle);
  await page.locator('[data-testid="new-project-client-select"]').selectOption(clientId);
  await page.locator('[data-testid="new-project-type-select"]').selectOption(opts.projectType);
  await page.locator('[data-testid="new-project-price-input"]').fill('3400.00');
  await page.locator('[data-testid="new-project-submit-btn"]').click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/projects/[0-9a-f-]{36}`), {
    timeout: 10000,
  });
  const projectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
  expect(projectId).not.toBe('');

  await page.locator('[data-testid="tab-portal"]').click();
  await page.locator('[data-testid="portal-create-link-btn"]').click();
  const urlInput = page.locator('[data-testid="portal-link-url-input"]');
  await expect(urlInput).toBeVisible({ timeout: 10000 });
  const portalUrl = await urlInput.inputValue();
  const portalToken = /\/portal\/([A-Za-z0-9_-]+)$/.exec(portalUrl)?.[1] ?? '';
  expect(portalToken).not.toBe('');

  return { clientId, projectId, portalToken };
}

async function createAndSendProposal(
  page: Page,
  locale: 'en' | 'de',
  projectId: string,
  recipientEmail: string,
): Promise<string> {
  await page.goto(`/${locale}/projects/${projectId}/proposals/new`);
  await expect(page.locator('[data-testid="proposal-builder-view"]')).toBeVisible();
  await page.locator('[data-testid="package-select"]').selectOption(E2E_PACKAGE_WEDDING_ID);
  await page
    .locator('[data-testid="catalogue-addon-select"]')
    .selectOption(E2E_CATALOGUE_ITEM_1_ID);
  await page.locator('[data-testid="add-catalogue-addon-btn"]').click();
  await page.locator('[data-testid="addon-optional-toggle-0"]').check();
  await page.locator('[data-testid="addon-max-quantity-0"]').fill('2');
  await page.locator('[data-testid="save-draft-btn"]').click();
  await expect(page).toHaveURL(
    new RegExp(`/${locale}/projects/${projectId}/proposals/[0-9a-f-]{36}`),
    { timeout: 10000 },
  );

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
  locale: 'en' | 'de',
  projectId: string,
): Promise<{ contractId: string; contractToken: string }> {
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
  locale: 'en' | 'de',
  projectId: string,
  title: string,
): Promise<{ questionnaireId: string; questionnaireToken: string }> {
  await page.goto(`/${locale}/projects/${projectId}/questionnaires/new`);
  await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
  await page
    .locator('[data-testid="questionnaire-template-select"]')
    .selectOption(E2E_QT_PORTRAIT_PREFS_ID);
  await page.locator('[data-testid="questionnaire-locale-select"]').selectOption(locale);
  await page.locator('[data-testid="questionnaire-title-input"]').fill(title);
  await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
  await expect(page).toHaveURL(
    new RegExp(`/${locale}/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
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

async function runLocaleE9Journey(
  browser: Browser,
  locale: 'en' | 'de',
  created: CreatedE9Resources,
): Promise<void> {
  const ts = String(Date.now());
  const isDe = locale === 'de';
  const ipThirdOctet = isDe ? '93' : '91';
  const ipIdorOctet = isDe ? '94' : '92';

  const welcomeEn = `Welcome to Ownlight Portal (${ts}).`;
  const welcomeDe = `Willkommen im Ownlight-Portal (${ts}).`;
  const expectedWelcome = isDe ? welcomeDe : welcomeEn;

  const clientAEmail = `clara.e9.${locale}.${ts}@example.org`;
  const clientADisplayName = `Clara & Jonas E9 ${locale.toUpperCase()} ${ts}`;
  const projectATitle = isDe ? `E9 Hochzeitsportal ${ts}` : `E9 Wedding Portal ${ts}`;

  const clientBEmail = `noah.e9.${locale}.${ts}@example.org`;
  const clientBDisplayName = `Noah E9 Target ${locale.toUpperCase()} ${ts}`;
  const projectBTitle = isDe ? `E9 IDOR Ziel ${ts}` : `E9 IDOR Target ${ts}`;

  const seededMagicToken = isDe ? E2E_JOURNEY_MAGIC_LINK_DE_TOKEN : E2E_JOURNEY_MAGIC_LINK_EN_TOKEN;
  const seededUnsubToken = isDe ? E2E_JOURNEY_UNSUB_DE_TOKEN : E2E_JOURNEY_UNSUB_EN_TOKEN;

  const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
  await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ownerContext.newPage();

  try {
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Ensure pre_signed countersignature mode so inline signing seals PDF immediately
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/settings/contracts`);
    await expect(page.locator('[data-testid="contracts-settings-view"]')).toBeVisible();
    await page.locator('[data-testid="tab-signing"]').click();
    await page.locator('[data-testid="signing-signatory-name-input"]').fill('Elena Vance');
    await page.locator('[data-testid="signing-signatory-title-input"]').fill('Studio Lead');
    await page.locator('[data-testid="countersignature-mode-presigned"]').check();
    await page.locator('[data-testid="save-signing-settings-btn"]').click();
    await expect(page.locator('[data-testid="signing-success-notification"]')).toBeVisible({
      timeout: 10000,
    });

    // -----------------------------------------------------------------
    // Step 1: Studio Portal Branding (/settings -> /settings/portal via SettingsNav)
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/settings`);
    await page.locator('[data-testid="settings-card-portal"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/settings/portal`));
    await expect(page.locator('[data-testid="settings-nav-portal"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-portal-view"]')).toBeVisible();

    // Reject SVG upload cleanly
    await page.locator('[data-testid="portal-logo-input"]').setInputFiles({
      name: 'malicious.svg',
      mimeType: 'image/svg+xml',
      buffer: SVG_XSS_BUFFER,
    });
    const logoError = page.locator('[data-testid="portal-logo-error"]');
    await expect(logoError).toBeVisible();
    await expect(logoError).toContainText('SVG');

    // Upload PNG with EXIF + tEXt chunks -> verify EXIF-stripped + sandbox headers on /api/public/branding/logo
    const pngWithExif = buildTinyPngWithExifAndText();
    await page.locator('[data-testid="portal-logo-input"]').setInputFiles({
      name: 'studio-logo-exif.png',
      mimeType: 'image/png',
      buffer: pngWithExif,
    });
    const logoImg = page.locator('[data-testid="portal-logo-preview-img"]');
    await expect(logoImg).toBeVisible({ timeout: 10000 });
    const logoSrc = await logoImg.getAttribute('src');
    expect(logoSrc).toMatch(/^\/api\/public\/branding\/logo\?v=[a-f0-9]{64}$/);

    const logoRes = await page.request.get(logoSrc ?? '/api/public/branding/logo');
    expect(logoRes.status()).toBe(200);
    expect(logoRes.headers()['content-type']).toBe('image/png');
    expect(logoRes.headers()['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(logoRes.headers()['x-content-type-options']).toBe('nosniff');
    const servedBytes = await logoRes.body();
    expect(servedBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(servedBytes.includes(Buffer.from('eXIf', 'ascii'))).toBe(false);
    expect(servedBytes.includes(Buffer.from('tEXt', 'ascii'))).toBe(false);
    expect(servedBytes.includes(Buffer.from('GPS_HOME_ADDR', 'ascii'))).toBe(false);
    expect(servedBytes.includes(Buffer.from('Synthetic Photographer', 'latin1'))).toBe(false);

    // Save WCAG 2.2 AA #RRGGBB accent and EN/DE welcome copy
    await page.locator('[data-testid="portal-accent-hex-input"]').fill('#1D4ED8');
    await expect(page.locator('[data-testid="portal-accent-contrast-badge"]')).toContainText(
      'WCAG AA',
    );
    await page.locator('[data-testid="portal-welcome-en-input"]').fill(welcomeEn);
    await page.locator('[data-testid="portal-welcome-de-input"]').fill(welcomeDe);
    await page.locator('[data-testid="portal-branding-save-btn"]').click();
    await expect(page.locator('[data-testid="portal-branding-success-banner"]')).toBeVisible();

    await assertInteractiveTargetsInContainer(page.locator('[data-testid="settings-portal-view"]'));
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await expectNoHorizontalOverflow(page);
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 2: Setup Project A + Europe/Berlin Shoot + Inline Docs + Project B (IDOR target)
    // -----------------------------------------------------------------
    const setupA = await createClientAndProjectWithPortal(page, locale, {
      displayName: clientADisplayName,
      givenName: 'Clara',
      familyName: `Meyer${ts}`,
      email: clientAEmail,
      projectTitle: projectATitle,
      projectType: 'wedding',
    });
    created.clients.push({ id: setupA.clientId, displayName: clientADisplayName });
    created.projectIds.push(setupA.projectId);

    // Add future shoot in Europe/Berlin
    await page.locator('[data-testid="tab-shoots"]').click();
    await page.locator('[data-testid="add-shoot-btn"]').click();
    const shootDialog = page.locator('[data-testid="add-shoot-dialog"]');
    await waitForDialogReady(shootDialog);
    const futureStart = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    futureStart.setHours(14, 0, 0, 0);
    const futureEnd = new Date(futureStart.getTime() + 2 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const toInputVal = (d: Date) =>
      `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    await page
      .locator('[data-testid="add-shoot-title-input"]')
      .fill(isDe ? 'Standesamt & Empfang' : 'Ceremony & Reception');
    await page.locator('[data-testid="add-shoot-starts-at-input"]').fill(toInputVal(futureStart));
    await page.locator('[data-testid="add-shoot-ends-at-input"]').fill(toInputVal(futureEnd));
    await page.locator('[data-testid="add-shoot-timezone-input"]').fill('Europe/Berlin');
    await page.locator('[data-testid="add-shoot-submit-btn"]').click();
    await expect(shootDialog).not.toBeVisible({ timeout: 10000 });

    await createAndSendProposal(page, locale, setupA.projectId, clientAEmail);
    const contractA = await createAndSendContract(page, locale, setupA.projectId);
    const questionnaireA = await createAndSendQuestionnaire(
      page,
      locale,
      setupA.projectId,
      isDe ? `Vorbereitung A ${ts}` : `Portal Prep A ${ts}`,
    );

    // Project A Portal tab: verify copy link & send invite email
    await page.goto(`/${locale}/projects/${setupA.projectId}`);
    await page.locator('[data-testid="tab-portal"]').click();
    await expect(page.locator('[data-testid="portal-link-manager-card"]')).toBeVisible();
    await page.locator('[data-testid="portal-copy-link-btn"]').click();
    await expect(page.locator('[data-testid="portal-link-status-message"]')).toBeVisible();
    const copiedPortalUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedPortalUrl).toContain(`/portal/${setupA.portalToken}`);

    await page.locator('[data-testid="portal-send-invite-btn"]').click();
    await expect(page.locator('[data-testid="portal-last-invited-at"]')).not.toContainText(
      isDe ? 'Nie' : 'Never',
    );
    await expectLightAndDarkAxeClean(page);

    // Project B (IDOR target: sealed contract PDF + uploaded questionnaire file)
    const setupB = await createClientAndProjectWithPortal(page, locale, {
      displayName: clientBDisplayName,
      givenName: 'Noah',
      familyName: `Weber${ts}`,
      email: clientBEmail,
      projectTitle: projectBTitle,
      projectType: 'portrait',
    });
    created.clients.push({ id: setupB.clientId, displayName: clientBDisplayName });
    created.projectIds.push(setupB.projectId);

    const contractB = await createAndSendContract(page, locale, setupB.projectId);
    const questionnaireB = await createAndSendQuestionnaire(
      page,
      locale,
      setupB.projectId,
      isDe ? `IDOR Fragebogen B ${ts}` : `IDOR Questionnaire B ${ts}`,
    );

    let fileBId = '';
    const seedBCtx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': `192.0.2.${ipIdorOctet}` },
    });
    try {
      const seedBPage = await seedBCtx.newPage();
      await seedBPage.goto(`/${locale}/c/${contractB.contractToken}`);
      await seedBPage.locator('[data-testid="open-signing-modal-btn"]').click();
      const signModalB = seedBPage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signModalB);
      await seedBPage.locator('[data-testid="signature-tab-type"]').click();
      await seedBPage.locator('[data-testid="typed-signature-input"]').fill('Noah Weber');
      await seedBPage.locator('[data-testid="signing-consent-checkbox"]').check();
      await seedBPage.locator('[data-testid="submit-signing-btn"]').click();
      await expect(seedBPage.locator('[data-testid="contract-signed-banner"]')).toBeVisible({
        timeout: 15000,
      });

      await seedBPage.goto(`/${locale}/q/${questionnaireB.questionnaireToken}`);
      await seedBPage.locator('[data-testid="file-input-moodboard_images"]').setInputFiles({
        name: 'idor-target.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      const fileItemB = seedBPage.locator('[data-testid^="file-item-"]').first();
      await expect(fileItemB).toBeVisible({ timeout: 10000 });
      fileBId = (await fileItemB.getAttribute('data-testid'))?.replace('file-item-', '') ?? '';
      expect(fileBId).not.toBe('');
    } finally {
      await seedBCtx.close();
    }

    // -----------------------------------------------------------------
    // Steps 3, 4 & 5: Cookieless /portal/[token], Inline E5/E6/E7, IDOR, & Messaging
    // -----------------------------------------------------------------
    const xssMessage = `Portal note <script>alert(1)</script> E9-${locale}-${ts}`;
    const clientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': `203.0.113.${ipThirdOctet}` },
    });

    try {
      const portalRes = await clientContext.request.get(`/${locale}/portal/${setupA.portalToken}`);
      expect(portalRes.status()).toBe(200);
      expect(portalRes.headers()['set-cookie']).toBeUndefined();
      expect(portalRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(portalRes.headers()['cache-control']).toBe('no-store, max-age=0');

      const clientPage = await clientContext.newPage();
      let jsDialogTriggered = false;
      clientPage.on('dialog', async (dialog) => {
        jsDialogTriggered = true;
        await dialog.dismiss();
      });

      await clientPage.setViewportSize({ width: 1280, height: 800 });
      await clientPage.goto(`/${locale}/portal/${setupA.portalToken}`);

      const shell = clientPage.locator('[data-testid="portal-shell"]');
      await expect(shell).toBeVisible();
      await expect(shell).toHaveAttribute('style', /--portal-accent:\s*#1D4ED8/i);
      await expect(clientPage.locator('[data-testid="portal-studio-logo"]')).toBeVisible();
      await expect(clientPage.locator('[data-testid="portal-overview-welcome"]')).toContainText(
        expectedWelcome,
      );
      await expect(clientPage.locator('[data-testid^="portal-shoot-tz-"]').first()).toContainText(
        'Europe/Berlin',
      );
      await expect(clientPage.locator('[data-testid="portal-tab-gallery"]')).toHaveCount(0);
      await expect(clientPage.locator('[data-testid="portal-tab-invoices"]')).toHaveCount(0);
      expect(await clientPage.evaluate(() => document.body.innerText)).not.toContain('Coming Soon');
      expect(await clientPage.evaluate(() => document.cookie)).toBe('');
      expect(await clientContext.cookies()).toEqual([]);

      await expectLightAndDarkAxeClean(clientPage);

      // Step 4a: Inline Proposal with add-on recalculation
      await clientPage.locator('[data-testid="portal-tab-proposals"]').click();
      await expect(clientPage.locator('[data-testid="portal-documents-proposals"]')).toBeVisible();
      const totalLocator = clientPage.locator('[data-testid="summary-total"]');
      const addonCheckbox = clientPage.locator('[data-testid^="addon-checkbox-"]').first();
      const initialTotal = (await totalLocator.innerText()).trim();
      if (await addonCheckbox.isChecked()) {
        await addonCheckbox.uncheck();
        await expect(totalLocator).not.toHaveText(initialTotal);
        await addonCheckbox.check();
        await expect(totalLocator).toHaveText(initialTotal);
      } else {
        await addonCheckbox.check();
        await expect(totalLocator).not.toHaveText(initialTotal);
      }

      await clientPage.locator('[data-testid="accept-proposal-btn"]').click();
      const acceptDialog = clientPage.locator('[data-testid="accept-proposal-dialog"]');
      await waitForDialogReady(acceptDialog);
      await expectLightAndDarkAxeClean(clientPage, '[data-testid="accept-proposal-dialog"]');

      await clientPage.locator('[data-testid="accepted-name-input"]').fill('Clara Meyer');
      await clientPage.locator('[data-testid="accepted-email-input"]').fill(clientAEmail);
      await clientPage.locator('[data-testid="agreement-checkbox"]').check();
      await clientPage.locator('[data-testid="confirm-accept-btn"]').click();
      await expect(acceptDialog).toBeHidden({ timeout: 15000 });
      await expect(clientPage.locator('[data-testid="proposal-accepted-banner"]')).toBeVisible({
        timeout: 15000,
      });

      // Step 4b: Inline Contract SES-sign + Proxy PDF download
      await clientPage.locator('[data-testid="portal-tab-contracts"]').click();
      await expect(clientPage.locator('[data-testid="portal-documents-contracts"]')).toBeVisible();
      await clientPage.locator('[data-testid="open-signing-modal-btn"]').click();
      const signModal = clientPage.locator('[data-testid="signing-ceremony-modal"]');
      await waitForDialogReady(signModal);
      await expectLightAndDarkAxeClean(clientPage, '[data-testid="signing-ceremony-modal"]');

      await clientPage.locator('[data-testid="signature-tab-type"]').click();
      await clientPage.locator('[data-testid="typed-signature-input"]').fill('Clara Meyer');
      await clientPage.locator('[data-testid="signing-consent-checkbox"]').check();
      await clientPage.locator('[data-testid="submit-signing-btn"]').click();
      await expect(signModal).toBeHidden({ timeout: 15000 });
      await expect(clientPage.locator('[data-testid="contract-signed-banner"]')).toBeVisible({
        timeout: 15000,
      });

      const pdfProxyPath = `/api/public/portal/${setupA.portalToken}/contracts/${contractA.contractId}/pdf`;
      await expect(clientPage.locator('[data-testid="download-signed-pdf-btn"]')).toHaveAttribute(
        'href',
        pdfProxyPath,
      );
      const pdfRes = await clientContext.request.get(pdfProxyPath);
      expect(pdfRes.status()).toBe(200);
      expect(pdfRes.headers()['content-type']).toBe('application/pdf');
      expect(pdfRes.headers()['content-disposition']).toContain('attachment');
      expect(pdfRes.headers()['x-content-type-options']).toBe('nosniff');
      expect((await pdfRes.body()).subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Step 4c: Inline Questionnaire autosave, upload, download proxy, submit
      await clientPage.locator('[data-testid="portal-tab-questionnaires"]').click();
      await expect(
        clientPage.locator('[data-testid="portal-documents-questionnaires"]'),
      ).toBeVisible();
      await clientPage.locator('[data-testid="input-preferred_date"]').fill('2027-09-10');
      await clientPage.locator('[data-testid="save-draft-btn"]').click();
      await expect(clientPage.locator('[data-testid="autosave-status"]')).toContainText(
        /Saved|Gespeichert/i,
        { timeout: 10000 },
      );

      await clientPage.locator('[data-testid="file-input-moodboard_images"]').setInputFiles({
        name: 'portal-ref.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      });
      const uploadedItem = clientPage.locator('[data-testid^="file-item-"]').first();
      await expect(uploadedItem).toBeVisible({ timeout: 10000 });
      const uploadedFileId =
        (await uploadedItem.getAttribute('data-testid'))?.replace('file-item-', '') ?? '';
      expect(uploadedFileId).not.toBe('');

      const fileProxyPath = `/api/public/portal/${setupA.portalToken}/questionnaires/${questionnaireA.questionnaireId}/files/${uploadedFileId}`;
      const fileDownloadRes = await clientContext.request.get(fileProxyPath);
      expect(fileDownloadRes.status()).toBe(200);
      expect(fileDownloadRes.headers()['content-disposition']).toContain('attachment');
      expect(fileDownloadRes.headers()['x-content-type-options']).toBe('nosniff');

      await clientPage.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(
        clientPage.locator('[data-testid="questionnaire-completed-banner"]'),
      ).toBeVisible({ timeout: 15000 });

      // Step 4d: Cross-project IDOR check against Project B -> fail closed (403)
      const idorPdfRes = await clientContext.request.get(
        `/api/public/portal/${setupA.portalToken}/contracts/${contractB.contractId}/pdf`,
      );
      expect(idorPdfRes.status()).toBe(403);
      const idorFileRes = await clientContext.request.get(
        `/api/public/portal/${setupA.portalToken}/questionnaires/${questionnaireB.questionnaireId}/files/${fileBId}`,
      );
      expect(idorFileRes.status()).toBe(403);

      // Step 5a: Plain-text messaging XSS check + mobile 375px audit on portal shell
      await clientPage.locator('[data-testid="portal-tab-messages"]').click();
      await clientPage.locator('[data-testid="portal-client-message-input"]').fill(xssMessage);
      await clientPage.locator('[data-testid="portal-client-message-submit-btn"]').click();
      await expect(clientPage.locator('[data-testid="portal-client-message-status"]')).toBeVisible({
        timeout: 10000,
      });
      await expect(clientPage.locator('[data-testid="portal-messages-view"]')).toContainText(
        xssMessage,
      );
      expect(jsDialogTriggered).toBe(false);

      await clientPage.setViewportSize({ width: 375, height: 812 });
      await expectNoHorizontalOverflow(clientPage);
      await assertInteractiveTargetsInContainer(shell);
      await expectLightAndDarkAxeClean(clientPage);
    } finally {
      await clientContext.close();
    }

    // Step 5b: Owner sees client message safely & replies from /projects/[id] Portal tab
    await page.goto(`/${locale}/projects/${setupA.projectId}`);
    await page.locator('[data-testid="tab-portal"]').click();
    const messagesPanel = page.locator('[data-testid="portal-messages-panel"]');
    await expect(messagesPanel).toContainText(xssMessage);
    const ownerReply = `Owner reply E9-${locale}-${ts}`;
    await page.locator('[data-testid="portal-message-textarea"]').fill(ownerReply);
    await page.locator('[data-testid="portal-message-submit-btn"]').click();
    await expect(page.locator('[data-testid="portal-messages-status"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(messagesPanel).toContainText(ownerReply);

    // -----------------------------------------------------------------
    // Step 6: Magic-Link Hybrid Auth (/portal/access -> /portal/access/[token] -> /portal/session)
    // -----------------------------------------------------------------
    const magicContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': `198.51.100.${ipThirdOctet}` },
    });
    try {
      const magicPage = await magicContext.newPage();
      await magicPage.setViewportSize({ width: 1280, height: 800 });
      await magicPage.goto(`/${locale}/portal/access`);
      await expect(magicPage.locator('[data-testid="portal-magic-link-form"]')).toBeVisible();
      await expectLightAndDarkAxeClean(magicPage);

      await magicPage
        .locator('[data-testid="portal-magic-link-email-input"]')
        .fill(`unknown-${ts}@example.org`);
      await magicPage.locator('[data-testid="portal-magic-link-submit-btn"]').click();
      await expect(magicPage.locator('[data-testid="portal-magic-link-confirmation"]')).toBeVisible(
        { timeout: 10000 },
      );
      const unknownFeedback = await magicPage
        .locator('[data-testid="portal-magic-link-confirmation"]')
        .innerText();

      await magicPage.locator('[data-testid="portal-magic-link-reset-btn"]').click();
      await magicPage.locator('[data-testid="portal-magic-link-email-input"]').fill(clientAEmail);
      await magicPage.locator('[data-testid="portal-magic-link-submit-btn"]').click();
      await expect(magicPage.locator('[data-testid="portal-magic-link-confirmation"]')).toBeVisible(
        { timeout: 10000 },
      );
      const knownFeedback = await magicPage
        .locator('[data-testid="portal-magic-link-confirmation"]')
        .innerText();
      expect(knownFeedback).toBe(unknownFeedback);

      // Prefetch-safe GET /portal/access/[token] does NOT consume token until POST
      await magicPage.goto(`/${locale}/portal/access/${seededMagicToken}`);
      await expect(
        magicPage.locator('[data-testid="portal-magic-link-continue-btn"]'),
      ).toBeVisible();
      await magicPage.reload();
      await expect(
        magicPage.locator('[data-testid="portal-magic-link-continue-btn"]'),
      ).toBeVisible();
      await expectLightAndDarkAxeClean(magicPage);

      await magicPage.locator('[data-testid="portal-magic-link-continue-btn"]').click();
      await expect(magicPage).toHaveURL(new RegExp(`/${locale}/portal/session$`), {
        timeout: 10000,
      });
      await expect(magicPage.locator('[data-testid="portal-shell"]')).toHaveAttribute(
        'data-access-mode',
        'session',
      );
      const cookies = await magicContext.cookies();
      const sessionCookie = cookies.find(
        (c) => c.name === 'ownlight_portal' || c.name === '__Host-ownlight_portal',
      );
      expect(sessionCookie).toBeDefined();
      expect(sessionCookie?.httpOnly).toBe(true);
      expect(sessionCookie?.sameSite).toBe('Lax');

      await magicPage.setViewportSize({ width: 375, height: 812 });
      await expectNoHorizontalOverflow(magicPage);
      await assertInteractiveTargetsInContainer(magicPage.locator('[data-testid="portal-shell"]'));
      await expectLightAndDarkAxeClean(magicPage);

      // Sign out revokes session and clears cookie
      await magicPage.locator('[data-testid="portal-sign-out-btn"]').click();
      await expect(magicPage).toHaveURL(new RegExp(`/${locale}/portal/access$`), {
        timeout: 10000,
      });
      await magicPage.goto(`/${locale}/portal/session`);
      await expect(magicPage).toHaveURL(new RegExp(`/${locale}/portal/access`), {
        timeout: 10000,
      });
    } finally {
      await magicContext.close();
    }

    // -----------------------------------------------------------------
    // Step 7: Link Rotation & Revocation (Radix Dialogs + Axe + Old Token Fails Closed)
    // -----------------------------------------------------------------
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${locale}/projects/${setupA.projectId}`);
    await page.locator('[data-testid="tab-portal"]').click();

    await page.locator('[data-testid="portal-rotate-link-btn"]').click();
    const rotateDialog = page.locator('[data-testid="portal-rotate-dialog"]');
    await waitForDialogReady(rotateDialog);
    await expectLightAndDarkAxeClean(page, '[data-testid="portal-rotate-dialog"]');
    await page.locator('[data-testid="portal-rotate-confirm-btn"]').click();
    await expect(rotateDialog).not.toBeVisible({ timeout: 10000 });

    const rotatedPortalUrl = await page
      .locator('[data-testid="portal-link-url-input"]')
      .inputValue();
    expect(rotatedPortalUrl).not.toContain(setupA.portalToken);

    const oldTokenCtx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'x-forwarded-for': `192.0.2.${ipIdorOctet}` },
    });
    try {
      const oldPage = await oldTokenCtx.newPage();
      await oldPage.goto(`/${locale}/portal/${setupA.portalToken}`);
      await expect(oldPage.locator('[data-testid="portal-unavailable"]')).toBeVisible();
      const unavailableBody = await oldPage.evaluate(() => document.body.innerText);
      expect(unavailableBody).not.toContain(projectATitle);
      expect(unavailableBody).not.toContain(clientADisplayName);
    } finally {
      await oldTokenCtx.close();
    }

    // Revoke link (with Radix dialog Axe scan) so portal.link_revoked emits on ClientTimeline
    await page.setViewportSize({ width: 375, height: 812 });
    await expectNoHorizontalOverflow(page);
    await assertInteractiveTargetsInContainer(page.locator('[data-testid="project-detail-view"]'));
    await page.locator('[data-testid="portal-revoke-link-btn"]').click();
    const revokeDialog = page.locator('[data-testid="portal-revoke-dialog"]');
    await waitForDialogReady(revokeDialog);
    await expectLightAndDarkAxeClean(page, '[data-testid="portal-revoke-dialog"]');
    await page.locator('[data-testid="portal-revoke-confirm-btn"]').click();
    await expect(revokeDialog).not.toBeVisible({ timeout: 10000 });
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 8: Self-Service Marketing Unsubscribe (/u/[token], GET vs POST, Axe)
    // -----------------------------------------------------------------
    const unsubContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      timezoneId: 'America/New_York',
      extraHTTPHeaders: { 'x-forwarded-for': `192.0.2.${ipThirdOctet}` },
    });
    try {
      const unsubPage = await unsubContext.newPage();
      const unsubRes = await unsubPage.goto(`/${locale}/u/${seededUnsubToken}`);
      expect(unsubRes).not.toBeNull();
      if (unsubRes) {
        expect(unsubRes.status()).toBe(200);
        expect(unsubRes.headers()['set-cookie']).toBeUndefined();
        expect(unsubRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
        expect(unsubRes.headers()['cache-control']).toBe('no-store, max-age=0');
      }
      await expect(unsubPage.locator('[data-testid="unsubscribe-confirm-btn"]')).toBeVisible();
      await unsubPage.reload();
      await expect(unsubPage.locator('[data-testid="unsubscribe-confirm-btn"]')).toBeVisible();

      await unsubPage.setViewportSize({ width: 1280, height: 800 });
      await expectLightAndDarkAxeClean(unsubPage);
      await unsubPage.setViewportSize({ width: 375, height: 812 });
      await expectNoHorizontalOverflow(unsubPage);
      await assertInteractiveTargetsInContainer(
        unsubPage.locator('[data-testid="unsubscribe-confirm-card"]'),
      );
      await expectLightAndDarkAxeClean(unsubPage);

      await unsubPage.locator('[data-testid="unsubscribe-confirm-btn"]').click();
      await expect(unsubPage.locator('[data-testid="unsubscribe-confirmed-banner"]')).toBeVisible({
        timeout: 10000,
      });
      await unsubPage.reload();
      await expect(unsubPage.locator('[data-testid="unsubscribe-confirmed-banner"]')).toBeVisible();
    } finally {
      await unsubContext.close();
    }

    // -----------------------------------------------------------------
    // Step 9: ClientTimeline (E9 + consent.withdrawn) & Zero-Secret DSAR Export
    // -----------------------------------------------------------------
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${locale}/clients/${setupA.clientId}`);
    await expect(page.locator('[data-testid="client-timeline-section"]')).toBeVisible();

    for (const eventType of [
      'portal.access_sent',
      'portal.link_revoked',
      'portal.message_received',
      'portal.message_sent',
    ]) {
      const row = page.locator(`[data-event-type="${eventType}"]`).first();
      await expect(row).toBeVisible();
      expect((await row.innerText()).trim().length).toBeGreaterThan(0);
    }

    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await expectNoHorizontalOverflow(page);
    await assertInteractiveTargetsInContainer(
      page.locator('[data-testid="client-timeline-section"]'),
    );
    await expectLightAndDarkAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // DSAR export on setupA.clientId -> 'client_portal' present, zero token secrets
    await page.locator('[data-testid^="export-contact-btn-"]').first().click();
    const exportDialog = page.locator('[data-testid="export-data-dialog"]');
    await waitForDialogReady(exportDialog);
    await expectLightAndDarkAxeClean(page, '[data-testid="export-data-dialog"]');
    await page.locator('[data-testid="export-format-json-btn"]').click();
    const dsarDownload = await triggerDsarExportDownload(page);
    const dsarPath = await dsarDownload.path();
    expect(dsarPath).toBeTruthy();
    if (dsarPath) {
      const rawExport = fs.readFileSync(dsarPath, 'utf8');
      expect(rawExport).not.toContain('token_hash');
      expect(rawExport).not.toContain('tokenHash');
      expect(rawExport).not.toContain('token_encrypted');
      expect(rawExport).not.toContain('tokenEncrypted');
      expect(rawExport).not.toContain('session_token_hash');
      expect(rawExport).not.toContain('sessionTokenHash');

      const parsed = JSON.parse(rawExport) as {
        schema: string;
        categories?: {
          client_portal?: { record_type: string }[];
        };
      };
      expect(parsed.schema).toBe('ownlight.dsar.v1');
      const portalItems = parsed.categories?.client_portal ?? [];
      expect(portalItems.length).toBeGreaterThan(0);
      expect(portalItems.some((item) => item.record_type === 'portal_link')).toBe(true);
      expect(portalItems.some((item) => item.record_type === 'portal_message')).toBe(true);
    }

    // Verify consent.withdrawn on the client whose unsubscribe token was confirmed in this locale
    const unsubProjectId = isDe ? E2E_PROJECT_EDITING_ID : E2E_PROJECT_BOOKED_ID;
    await page.goto(`/${locale}/projects/${unsubProjectId}`);
    const unsubClientHref = await page
      .locator('[data-testid="project-client-link"]')
      .getAttribute('href');
    const unsubClientId = /\/clients\/([0-9a-f-]{36})/.exec(unsubClientHref ?? '')?.[1] ?? '';
    expect(unsubClientId).not.toBe('');
    await page.goto(`/${locale}/clients/${unsubClientId}`);
    const consentWithdrawnRow = page.locator('[data-event-type="consent.withdrawn"]').first();
    await expect(consentWithdrawnRow).toBeVisible();
    expect((await consentWithdrawnRow.innerText()).trim().length).toBeGreaterThan(0);
  } finally {
    await ownerContext.close();
  }
}

test.describe.serial('TASK-0115: Epic E9 Client Portal E2E Journey Regression Test', () => {
  const created: CreatedE9Resources = {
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
    test.setTimeout(90000);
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
      // Restore studio portal branding defaults so baseline specs see clean theme
      await page.goto('/en/settings/portal');
      const removeLogoBtn = page.locator('[data-testid="portal-logo-remove-btn"]');
      if (await isVisibleWithin(removeLogoBtn, 2000)) {
        await removeLogoBtn.click();
        await expect(page.locator('[data-testid="portal-logo-placeholder"]')).toBeVisible();
      }
      const clearAccentBtn = page.locator('[data-testid="portal-accent-clear-btn"]');
      if (await isVisibleWithin(clearAccentBtn, 1000)) {
        await clearAccentBtn.click();
      } else {
        await page.locator('[data-testid="portal-accent-hex-input"]').fill('');
      }
      await page.locator('[data-testid="portal-welcome-en-input"]').fill('');
      await page.locator('[data-testid="portal-welcome-de-input"]').fill('');
      await page.locator('[data-testid="portal-branding-save-btn"]').click();
      await expect(page.locator('[data-testid="portal-branding-success-banner"]')).toBeVisible();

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

  test('AC-1, AC-2, AC-3, AC-4 (EN): Full Epic E9 Client Portal UI journey in English with Light/Dark Axe & 375px mobile checks', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleE9Journey(browser, 'en', created);
  });

  test('AC-1, AC-2, AC-3, AC-4 (DE): Full Epic E9 Client Portal UI journey in German with Light/Dark Axe & 375px mobile checks', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleE9Journey(browser, 'de', created);
  });

  test('AC-1, AC-4: Portal outbox SMTP delivery (invites, zero-body alerts, magic-link token clearing, RFC 3834, RFC 8058 /u/[token] + E8 suppression, rotation, zero-secret DSAR)', async () => {
    test.setTimeout(90000);
    expect(fakeSmtp).not.toBeNull();
    expect(bundledDriverPath).not.toBe('');
    if (!fakeSmtp) return;

    fakeSmtp.reset();
    const res = await executeWorkerDriver(
      bundledDriverPath,
      fakeSmtp.port,
      path.resolve(process.cwd(), 'drizzle'),
    );

    // 1. Outbox invite & zero-body alert counts
    expect(res.enInviteSentCount).toBe(1);
    expect(res.deInviteSentCount).toBe(1);
    expect(res.clientMsgAlertSentCount).toBe(1);
    expect(res.ownerReplyAlertSentCount).toBe(1);
    expect(res.magicMailSentCount).toBe(1);

    // 2. Magic-link token_encrypted cleared after send & use; GET doesn't consume; sign-out revokes
    expect(res.magicEncryptedBeforeSend).toBe(true);
    expect(res.magicEncryptedAfterSend).toBe(false);
    expect(res.magicEncryptedAfterExchange).toBe(false);
    expect(res.magicInspectStatusBeforePost).toBe('valid');
    expect(res.magicExchangeSuccess).toBe(true);
    expect(res.sessionRevokedOnSignOut).toBe(true);

    // 3. Link rotation invalidates old token and revokes active cookie session
    expect(res.oldTokenRejectedAfterRotation).toBe(true);
    expect(res.sessionRevokedOnRotation).toBe(true);
    expect(res.rotatedTokenWorks).toBe(true);

    // 4. E8 marketing automation + /u/[token] GET vs POST + subsequent E8 suppression
    expect(res.marketingSentCount).toBe(1);
    expect(res.unsubGetValid).toBe(true);
    expect(res.unsubGetAlreadyWithdrawn).toBe(false);
    expect(res.consentStatusAfterGet).toBe('granted');
    expect(res.unsubConfirmStatus).toBe('withdrawn');
    expect(res.consentStatusAfterPost).toBe('withdrawn');
    expect(res.consentMethodAfterPost).toBe('unsubscribe_link');
    expect(res.consentWithdrawnTimelineCount).toBe(1);
    expect(res.subsequentMarketingSentCount).toBe(0);
    expect(res.subsequentMarketingSuppressedCount).toBe(1);
    expect(res.subsequentEmailStatus).toBe('suppressed');
    expect(res.subsequentEmailReason).toBe('missing_marketing_consent');

    // 5. DSAR & audit zero-secret verification
    expect(res.dsarHasClientPortal).toBe(true);
    expect(res.dsarPortalRecordTypes).toEqual(
      expect.arrayContaining([
        'portal_link',
        'portal_message',
        'portal_magic_link_token',
        'portal_session',
        'unsubscribe_token',
      ]),
    );
    expect(res.dsarLeaksSecrets).toBe(false);
    expect(res.auditCount).toBeGreaterThan(0);
    expect(res.auditLeaksSecretsOrBodies).toBe(false);

    // 6. Wire-level SMTP assertions (RFC 3834, zero-body alerts, localized links, RFC 8058)
    expect(fakeSmtp.messages.length).toBe(8);
    for (const msg of fakeSmtp.messages) {
      expect(msg.headers.get('auto-submitted')).toBe('auto-generated');
      expect(msg.headers.get('precedence')).toBe('bulk');
      expect(msg.headers.get('x-auto-response-suppress')).toBe('All');
      expect(msg.text).toBeTruthy();
      if (msg.html) {
        expect(msg.html).not.toContain('<img');
        expect(msg.html).not.toContain('<script');
      }
      // Zero raw portal message body leakage in ANY SMTP relay
      expect(msg.rawMessage).not.toContain(res.secretClientBody);
      expect(msg.rawMessage).not.toContain(res.secretOwnerBody);
      expect(msg.text ?? '').not.toContain(res.secretClientBody);
      expect(msg.text ?? '').not.toContain(res.secretOwnerBody);
      expect(msg.html ?? '').not.toContain(res.secretClientBody);
      expect(msg.html ?? '').not.toContain(res.secretOwnerBody);
    }

    const enInviteMail = fakeSmtp.messages.find(
      (m) =>
        m.rcptTo.includes('clara.e9@example.org') &&
        m.text?.includes(`/en/portal/${res.enPortalToken}`),
    );
    expect(enInviteMail).toBeDefined();

    const deInviteMail = fakeSmtp.messages.find(
      (m) =>
        m.rcptTo.includes('mira.e9@example.de.example.org') &&
        m.text?.includes(`/de/portal/${res.dePortalToken}`),
    );
    expect(deInviteMail).toBeDefined();

    const ownerMsgAlert = fakeSmtp.messages.find(
      (m) => m.rcptTo.includes('owner@example.org') && m.text?.includes('/projects/'),
    );
    expect(ownerMsgAlert).toBeDefined();

    const clientMsgAlert = fakeSmtp.messages.find(
      (m) =>
        m !== enInviteMail &&
        m.rcptTo.includes('clara.e9@example.org') &&
        m.text?.includes(`/en/portal/${res.enPortalToken}`),
    );
    expect(clientMsgAlert).toBeDefined();

    const magicLinkMail = fakeSmtp.messages.find(
      (m) => m.rcptTo.includes('clara.e9@example.org') && m.text?.includes('/en/portal/access/'),
    );
    expect(magicLinkMail).toBeDefined();

    const marketingMail = fakeSmtp.messages.find(
      (m) => m.rcptTo.includes('clara.e9@example.org') && m.headers.has('list-unsubscribe'),
    );
    expect(marketingMail).toBeDefined();
    expect(marketingMail?.headers.get('list-unsubscribe')).toMatch(
      /^<https?:\/\/[^>]+\/api\/public\/unsubscribe\/[A-Za-z0-9_-]+>$/,
    );
    expect(marketingMail?.headers.get('list-unsubscribe-post')).toBe('List-Unsubscribe=One-Click');
    expect(marketingMail?.text).toMatch(/\/en\/u\/[A-Za-z0-9_-]+/);
    expect(marketingMail?.html).toMatch(/\/en\/u\/[A-Za-z0-9_-]+/);
  });
});
