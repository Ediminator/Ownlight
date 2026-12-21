import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Download,
  type Page,
} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import { E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin, waitForDialogReady } from '../helpers/e2e-visibility';

function buildJpegSegment(markerByte: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt8(0xff, 0);
  header.writeUInt8(markerByte, 1);
  header.writeUInt16BE(payload.byteLength + 2, 2);
  return Buffer.concat([header, payload]);
}

/**
 * Builds a minimal valid synthetic JPEG containing an APP1 Exif\0\0 segment
 * with GPS coordinates so E2E upload tests can verify EXIF GPS removal on download.
 */
function buildSyntheticJpegWithExifGps(): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]; // SOI

  // APP0 JFIF
  parts.push(
    buildJpegSegment(
      0xe0,
      Buffer.from([
        0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      ]),
    ),
  );

  // APP1 EXIF with synthetic GPS IFD payload (non-personal Berlin test coords)
  parts.push(
    buildJpegSegment(
      0xe1,
      Buffer.from('Exif\0\0MM\0*\0\0\0\x08GPS_LAT=52.520008,GPS_LON=13.404954', 'ascii'),
    ),
  );

  // DQT, SOF0, DRI, DHT
  parts.push(buildJpegSegment(0xdb, Buffer.alloc(65, 0x10)));
  parts.push(buildJpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])));
  parts.push(buildJpegSegment(0xdd, Buffer.from([0x00, 0x04])));
  parts.push(buildJpegSegment(0xc4, Buffer.from([0x00, 0x01, 0x00])));

  // SOS + entropy stream + EOI
  parts.push(buildJpegSegment(0xda, Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00])));
  parts.push(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]));
  parts.push(Buffer.from([0xff, 0xd9]));

  return Buffer.concat(parts);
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

interface JourneyCreatedResources {
  templateSlugs: string[];
  projectIds: string[];
  clients: { id: string; displayName: string }[];
}

async function runLocaleJourney(
  browser: Browser,
  locale: 'en' | 'de',
  created: JourneyCreatedResources,
): Promise<void> {
  const ts = String(Date.now());
  const isDe = locale === 'de';
  const templateName = `E7 Journey Template ${locale.toUpperCase()} ${ts}`;
  const templateSlug = `e7-journey-template-${locale}-${ts}`;
  const clientDisplayName = `E7 Journey Client ${locale.toUpperCase()} ${ts}`;
  const clientEmail = `e7.journey.${locale}.${ts}@example.com`;
  const projectTitle = isDe ? `E7 Hochzeitsreise ${ts}` : `E7 Wedding Journey ${ts}`;
  const locationName = isDe ? 'Rosengarten' : 'Rose Garden';
  const questionnaireTitle = isDe
    ? `E7 Tagesablauf & Wunschliste ${ts}`
    : `E7 Day-Of Schedule & Shot List ${ts}`;
  const secretInternalNote = `STUDIO_ONLY_INTERNAL_NOTE_${locale}_${ts}`;
  const expectedTaskTitle = isDe ? 'Fragebogen' : 'Questionnaire';
  const initialCoupleNames = isDe ? 'Lena & Jonas Beispiel' : 'Clara & Jonas Example';
  const updatedCoupleNames = isDe ? 'Lena & Jonas Aktualisiert' : 'Clara & Jonas Updated';

  const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
  await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ownerContext.newPage();

  try {
    await page.setViewportSize({ width: 1280, height: 800 });

    // -----------------------------------------------------------------
    // Step 1: Studio Settings (/settings/questionnaires) - Create, Edit & Preview
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/settings/questionnaires`);
    await expect(
      page.locator('[data-testid="questionnaire-templates-settings-view"]'),
    ).toBeVisible();
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="create-questionnaire-template-btn"]').click();
    const builderDialog = page.locator('[data-testid="questionnaire-template-builder-modal"]');
    await waitForDialogReady(builderDialog);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="qt-name-input"]').fill(templateName);
    await expect(page.locator('[data-testid="qt-slug-input"]')).toHaveValue(templateSlug);
    await page.locator('[data-testid="qt-project-type-select"]').selectOption('wedding');
    await page
      .locator('[data-testid="qt-title-en-input"]')
      .fill(`E7 Wedding Planning Guide (${ts})`);
    await page
      .locator('[data-testid="qt-title-de-input"]')
      .fill(`E7 Hochzeitsplanungs-Leitfaden (${ts})`);
    await page
      .locator('[data-testid="qt-desc-en-input"]')
      .fill('Share your schedule, group shots, and inspiration files.');
    await page
      .locator('[data-testid="qt-desc-de-input"]')
      .fill('Teilt euren Tagesablauf, Gruppenfotos und Inspirationsdateien.');

    // Initial fields: 0 = section, 1 = long_text
    // 2: short_text
    await page.locator('[data-testid="add-field-type-select"]').selectOption('short_text');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-2"]').fill('couple_names');
    await page.locator('[data-testid="field-label-en-2"]').fill('Couple Names');
    await page.locator('[data-testid="field-label-de-2"]').fill('Namen des Paares');
    await page.locator('[data-testid="field-required-2"]').check();

    // 3: single_choice
    await page.locator('[data-testid="add-field-type-select"]').selectOption('single_choice');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-3"]').fill('ceremony_setting');
    await page.locator('[data-testid="field-label-en-3"]').fill('Ceremony Setting');
    await page.locator('[data-testid="field-label-de-3"]').fill('Trauungsort');
    await page.locator('[data-testid="field-required-3"]').check();
    await page.locator('[data-testid="field-opt-val-3-0"]').fill('outdoor');
    await page.locator('[data-testid="field-opt-en-3-0"]').fill('Outdoor Garden');
    await page.locator('[data-testid="field-opt-de-3-0"]').fill('Garten im Freien');
    await page.locator('[data-testid="field-opt-val-3-1"]').fill('indoor');
    await page.locator('[data-testid="field-opt-en-3-1"]').fill('Indoor Hall');
    await page.locator('[data-testid="field-opt-de-3-1"]').fill('Innenbereich');

    // 4: date
    await page.locator('[data-testid="add-field-type-select"]').selectOption('date');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-4"]').fill('rehearsal_date');
    await page.locator('[data-testid="field-label-en-4"]').fill('Rehearsal Date');
    await page.locator('[data-testid="field-label-de-4"]').fill('Probetermin');

    // 5: time
    await page.locator('[data-testid="add-field-type-select"]').selectOption('time');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-5"]').fill('arrival_time');
    await page.locator('[data-testid="field-label-en-5"]').fill('Arrival Time');
    await page.locator('[data-testid="field-label-de-5"]').fill('Ankunftszeit');

    // 6: repeatable_group (timeline)
    await page.locator('[data-testid="add-field-type-select"]').selectOption('repeatable_group');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-6"]').fill('day_timeline');
    await page.locator('[data-testid="field-preset-6"]').selectOption('timeline');
    await page.locator('[data-testid="field-required-6"]').check();

    // 7: repeatable_group (shot_list)
    await page.locator('[data-testid="add-field-type-select"]').selectOption('repeatable_group');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-7"]').fill('shot_list_groups');
    await page.locator('[data-testid="field-preset-7"]').selectOption('shot_list');
    await page.locator('[data-testid="field-label-en-7"]').fill('Family & Group Shot List');
    await page.locator('[data-testid="field-label-de-7"]').fill('Gruppenfoto-Wunschliste');

    // 8: file_upload with explicit limits
    await page.locator('[data-testid="add-field-type-select"]').selectOption('file_upload');
    await page.locator('[data-testid="add-field-btn"]').click();
    await page.locator('[data-testid="field-id-input-8"]').fill('ref_uploads');
    await page.locator('[data-testid="field-label-en-8"]').fill('Venue Inspiration Upload');
    await page.locator('[data-testid="field-label-de-8"]').fill('Inspirations-Upload');
    await page.locator('[data-testid="field-max-files-8"]').fill('3');
    await page.locator('[data-testid="field-max-size-8"]').fill('5');

    await page.locator('[data-testid="save-questionnaire-template-btn"]').click();
    await expect(builderDialog).not.toBeVisible({ timeout: 10000 });
    created.templateSlugs.push(templateSlug);

    const createdTemplateRow = page.locator(
      `[data-testid="questionnaire-template-row-${templateSlug}"]`,
    );
    await expect(createdTemplateRow).toBeVisible();
    await expect(
      createdTemplateRow.locator(`[data-testid="qt-version-${templateSlug}"]`),
    ).toContainText('v1');

    // Edit template to verify v2 version bump
    await page.locator(`[data-testid="edit-qt-${templateSlug}"]`).click();
    await waitForDialogReady(builderDialog);
    await page
      .locator('[data-testid="qt-desc-en-input"]')
      .fill('Share your schedule, group shots, and inspiration images (v2).');
    await page.locator('[data-testid="save-questionnaire-template-btn"]').click();
    await expect(builderDialog).not.toBeVisible({ timeout: 10000 });
    await expect(
      createdTemplateRow.locator(`[data-testid="qt-version-${templateSlug}"]`),
    ).toContainText('v2');

    // Open Live Preview Modal -> waitForDialogReady -> Light & Dark Axe
    await page.locator(`[data-testid="preview-qt-${templateSlug}"]`).click();
    const previewDialog = page.locator('[data-testid="questionnaire-template-preview-modal"]');
    await waitForDialogReady(previewDialog);
    await expect(page.locator('[data-testid="preview-mode-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="preview-file-hint-ref_uploads"]')).toContainText(
      '5 MB',
    );
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="preview-locale-de"]').click();
    await expect(page.locator('[data-testid="preview-template-title"]')).toContainText(
      `E7 Hochzeitsplanungs-Leitfaden (${ts})`,
    );
    await page.locator('[data-testid="preview-locale-en"]').click();
    await expect(page.locator('[data-testid="preview-template-title"]')).toContainText(
      `E7 Wedding Planning Guide (${ts})`,
    );
    await page.locator('[data-testid="close-preview-btn"]').click();
    await expect(previewDialog).not.toBeVisible();

    // -----------------------------------------------------------------
    // Step 2: Client, Project, Shoot, Location, Task, Composer & Send
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/clients/new`);
    await page.locator('[data-testid="display-name-input"]').fill(clientDisplayName);
    await page.locator('[data-testid="given-name-input"]').fill(isDe ? 'Lena' : 'Clara');
    await page.locator('[data-testid="family-name-input"]').fill(`E7${ts}`);
    await page.locator('[data-testid="email-input"]').fill(clientEmail);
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
    await page.locator('[data-testid="new-project-price-input"]').fill('3400.00');
    await page.locator('[data-testid="new-project-submit-btn"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/projects/[0-9a-f-]{36}`), {
      timeout: 10000,
    });
    const projectId = /\/projects\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? '';
    expect(projectId).not.toBe('');
    created.projectIds.push(projectId);

    // Add shoot session (for Timeline Sync target)
    await page.locator('[data-testid="tab-shoots"]').click();
    await page.locator('[data-testid="add-shoot-btn"]').click();
    const shootDialog = page.locator('[data-testid="add-shoot-dialog"]');
    await waitForDialogReady(shootDialog);
    await page
      .locator('[data-testid="add-shoot-title-input"]')
      .fill(isDe ? 'Hochzeitstag Shooting' : 'Wedding Day Shoot');
    await page.locator('[data-testid="add-shoot-starts-at-input"]').fill('2027-07-15T09:00');
    await page.locator('[data-testid="add-shoot-timezone-input"]').fill('Europe/Berlin');
    await page.locator('[data-testid="add-shoot-submit-btn"]').click();
    await expect(shootDialog).not.toBeVisible({ timeout: 10000 });

    // Add shoot location (for location name matching in SyncTimelineModal)
    await page.locator('[data-testid="tab-locations"]').click();
    await page.locator('[data-testid="add-location-btn"]').click();
    const locDialog = page.locator('[data-testid="add-location-dialog"]');
    await waitForDialogReady(locDialog);
    await page.locator('[data-testid="add-location-name-input"]').fill(locationName);
    await page.locator('[data-testid="add-location-submit-btn"]').click();
    await expect(locDialog).not.toBeVisible({ timeout: 10000 });

    // Add project task titled "Questionnaire" / "Fragebogen" to verify auto-completion on submit
    await page.locator('[data-testid="tab-tasks"]').click();
    await page.locator('[data-testid="add-task-btn"]').click();
    const taskDialog = page.locator('[data-testid="add-task-dialog"]');
    await waitForDialogReady(taskDialog);
    await page.locator('#add-task-title').fill(expectedTaskTitle);
    await page.locator('[data-testid="add-task-submit-btn"]').click();
    await expect(taskDialog).not.toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="stage-tasks-list"]')).toContainText(expectedTaskTitle);
    const questionnaireTaskTitle = page
      .locator('[data-testid^="task-title-"]', { hasText: expectedTaskTitle })
      .first();
    await expect(questionnaireTaskTitle).not.toHaveClass(/line-through/);

    // Questionnaires tab initial empty state + Light & Dark Axe scan
    await page.locator('[data-testid="tab-questionnaires"]').click();
    await expect(page.locator('[data-testid="questionnaires-empty-state"]')).toBeVisible();
    await expectLightAndDarkAxeClean(page);

    // Navigate to Composer
    await page.locator('[data-testid="new-questionnaire-btn"]').first().click();
    await expect(page).toHaveURL(
      new RegExp(`/${locale}/projects/${projectId}/questionnaires/new`),
      { timeout: 10000 },
    );
    await expect(page.locator('[data-testid="questionnaire-composer"]')).toBeVisible();
    await expectLightAndDarkAxeClean(page);

    // Select newly created template by label match
    const templateOptionValue = await page
      .locator('[data-testid="questionnaire-template-select"] option', {
        hasText: templateName,
      })
      .first()
      .getAttribute('value');
    expect(templateOptionValue).toBeTruthy();
    await page
      .locator('[data-testid="questionnaire-template-select"]')
      .selectOption(templateOptionValue ?? '');

    await page.locator('[data-testid="questionnaire-title-input"]').fill(questionnaireTitle);
    await page.locator('[data-testid="questionnaire-locale-select"]').selectOption(locale);
    await page.locator('[data-testid="questionnaire-due-at-input"]').fill('2027-07-01');
    await page
      .locator('[data-testid="questionnaire-internal-notes-input"]')
      .fill(secretInternalNote);

    await page.locator('[data-testid="save-questionnaire-draft-btn"]').click();
    await expect(page).toHaveURL(
      new RegExp(`/${locale}/projects/${projectId}/questionnaires/[0-9a-f-]{36}$`),
      { timeout: 10000 },
    );
    const questionnaireId = page.url().split('/').pop() ?? '';
    expect(questionnaireId).not.toBe('');

    // Open SendQuestionnaireModal -> waitForDialogReady -> Light & Dark Axe -> Send
    await page.locator('[data-testid="open-send-questionnaire-btn"]').click();
    const sendModal = page.locator('[data-testid="send-questionnaire-modal"]');
    await waitForDialogReady(sendModal);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="confirm-send-questionnaire-btn"]').click();
    const shareUrlInput = page.locator('[data-testid="sent-questionnaire-share-url"]');
    await expect(shareUrlInput).toBeVisible({ timeout: 10000 });
    await expect(shareUrlInput).toHaveValue(/\/q\/[A-Za-z0-9_-]+/);
    await page.locator('[data-testid="done-send-questionnaire-btn"]').click();
    await expect(page.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible({
      timeout: 10000,
    });

    // Return to Project Detail Questionnaires tab -> grab active /q/[token] via Copy Link
    await page.goto(`/${locale}/projects/${projectId}`);
    await page.locator('[data-testid="tab-questionnaires"]').click();
    await expect(
      page.locator(`[data-testid="questionnaire-status-badge-${questionnaireId}"]`),
    ).toContainText(isDe ? 'Versendet' : 'Sent');

    await page.locator(`[data-testid="questionnaire-copy-link-btn-${questionnaireId}"]`).click();
    await expect(page.locator('[data-testid="questionnaire-link-copied-feedback"]')).toBeVisible({
      timeout: 5000,
    });
    const copiedShareUrl = await page.evaluate(() => navigator.clipboard.readText());
    const rawToken = /\/q\/([A-Za-z0-9_-]+)/.exec(copiedShareUrl)?.[1] ?? '';
    expect(rawToken).not.toBe('');

    // -----------------------------------------------------------------
    // Step 3: Cookieless Client Completion (/q/[token] & /{locale}/q/[token])
    // -----------------------------------------------------------------
    const clientContext: BrowserContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      locale: isDe ? 'de-DE' : 'en-US',
      timezoneId: 'America/New_York',
    });

    let uploadedFileId = '';
    const syntheticJpegWithExif = buildSyntheticJpegWithExifGps();
    expect(syntheticJpegWithExif.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(true);
    expect(syntheticJpegWithExif.includes(Buffer.from('GPS_LAT=52.520008', 'ascii'))).toBe(true);

    try {
      // AC-2: Verify HTTP privacy headers & zero Set-Cookie on /q/[token] and /{locale}/q/[token]
      const redirectRes = await clientContext.request.get(`/q/${rawToken}`, {
        maxRedirects: 0,
      });
      expect([307, 308]).toContain(redirectRes.status());
      expect(redirectRes.headers()['set-cookie']).toBeUndefined();
      expect(redirectRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(redirectRes.headers()['cache-control']).toContain('no-store');

      const publicGetRes = await clientContext.request.get(`/${locale}/q/${rawToken}`);
      expect(publicGetRes.status()).toBe(200);
      expect(publicGetRes.headers()['set-cookie']).toBeUndefined();
      expect(publicGetRes.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(publicGetRes.headers()['cache-control']).toContain('no-store');

      const publicHtml = await publicGetRes.text();
      expect(publicHtml).not.toContain(secretInternalNote);
      expect(publicHtml).not.toContain('tokenEncrypted');
      expect(publicHtml).not.toContain('token_encrypted');

      // Browser navigation via /q/[token] -> cookieless, Art. 9 notice, zero internal_notes
      const clientPage = await clientContext.newPage();
      await clientPage.setViewportSize({ width: 1280, height: 800 });
      await clientPage.goto(`/q/${rawToken}`);
      await expect(clientPage).toHaveURL(new RegExp(`/${locale}/q/${rawToken}$`));
      await expect(clientPage.locator('[data-testid="public-questionnaire-view"]')).toBeVisible();
      await expect(clientPage.locator('[data-testid="art9-discretion-banner"]')).toBeVisible();
      expect(await clientPage.evaluate(() => document.cookie)).toBe('');
      expect(await clientContext.cookies()).toEqual([]);
      expect(await clientPage.content()).not.toContain(secretInternalNote);

      // AC-4: Light & Dark Axe scan on active /q/[token] form
      await expectLightAndDarkAxeClean(clientPage);

      // Fill short_text, single_choice, date, time
      await clientPage.locator('[data-testid="input-couple_names"]').fill(initialCoupleNames);
      await clientPage.locator('[data-testid="radio-ceremony_setting-outdoor"]').check();
      await clientPage.locator('[data-testid="input-rehearsal_date"]').fill('2027-07-14');
      await clientPage.locator('[data-testid="input-arrival_time"]').fill('09:30');

      // Fill repeatable timeline rows
      await clientPage.locator('[data-testid="q-day_timeline-0-time"]').fill('14:00');
      await clientPage
        .locator('[data-testid="q-day_timeline-0-title"]')
        .fill(isDe ? 'Freie Trauung' : 'Outdoor Ceremony');
      await clientPage.locator('[data-testid="q-day_timeline-0-location"]').fill(locationName);

      await clientPage.locator('[data-testid="repeatable-add-day_timeline"]').click();
      await clientPage.locator('[data-testid="q-day_timeline-1-time"]').fill('16:30');
      await clientPage
        .locator('[data-testid="q-day_timeline-1-title"]')
        .fill(isDe ? 'Sonnenuntergang Portraits' : 'Sunset Portraits');

      // Fill repeatable shot_list row
      await clientPage
        .locator('[data-testid="q-shot_list_groups-0-group_name"]')
        .fill(isDe ? 'Brautpaar & Eltern' : 'Couple & Parents');
      await clientPage
        .locator('[data-testid="q-shot_list_groups-0-participants"]')
        .fill(isDe ? 'Lena, Jonas, Eltern' : 'Clara, Jonas, Parents');
      await clientPage
        .locator('[data-testid="q-shot_list_groups-0-priority"]')
        .selectOption('must_have');

      // Upload synthetic JPEG with EXIF GPS IFD
      await clientPage.locator('[data-testid="file-input-ref_uploads"]').setInputFiles({
        name: 'venue-inspiration.jpg',
        mimeType: 'image/jpeg',
        buffer: syntheticJpegWithExif,
      });
      const fileList = clientPage.locator('[data-testid="file-list-ref_uploads"]');
      await expect(fileList).toContainText('venue-inspiration.jpg', { timeout: 10000 });

      uploadedFileId =
        (await fileList.locator('li').first().getAttribute('data-testid'))?.replace(
          'file-item-',
          '',
        ) ?? '';
      expect(uploadedFileId).not.toBe('');

      // AC-2: Download via public endpoint & verify EXIF GPS stripped + valid JPEG + SHA-256 passes (200)
      const publicFileRes = await clientContext.request.get(
        `/api/public/q/${rawToken}/files/${uploadedFileId}`,
      );
      expect(publicFileRes.status()).toBe(200);
      expect(publicFileRes.headers()['set-cookie']).toBeUndefined();
      expect(publicFileRes.headers()['x-content-type-options']).toBe('nosniff');
      expect(publicFileRes.headers()['content-disposition']).toContain('attachment');

      const publicFileBytes = await publicFileRes.body();
      expect(publicFileBytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(publicFileBytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
      expect(publicFileBytes.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);
      expect(publicFileBytes.includes(Buffer.from('GPS_LAT=52.520008', 'ascii'))).toBe(false);
      expect(publicFileBytes.includes(Buffer.from([0xff, 0xe1]))).toBe(false);
      expect(Buffer.compare(publicFileBytes, syntheticJpegWithExif)).not.toBe(0);

      // Deterministic wait on debounced autosave aria-live="polite" status (zero waitForTimeout)
      await expect(clientPage.locator('[data-testid="autosave-status"]')).toContainText(
        isDe ? 'Gespeichert um' : 'Saved at',
        { timeout: 10000 },
      );

      // Reload /q/[token] -> verify draft answers & uploaded file resume cleanly
      await clientPage.reload();
      await expect(clientPage.locator('[data-testid="input-couple_names"]')).toHaveValue(
        initialCoupleNames,
      );
      await expect(
        clientPage.locator('[data-testid="radio-ceremony_setting-outdoor"]'),
      ).toBeChecked();
      await expect(clientPage.locator('[data-testid="input-rehearsal_date"]')).toHaveValue(
        '2027-07-14',
      );
      await expect(clientPage.locator('[data-testid="input-arrival_time"]')).toHaveValue('09:30');
      await expect(clientPage.locator('[data-testid="q-day_timeline-0-title"]')).toHaveValue(
        isDe ? 'Freie Trauung' : 'Outdoor Ceremony',
      );
      await expect(
        clientPage.locator('[data-testid="q-shot_list_groups-0-group_name"]'),
      ).toHaveValue(isDe ? 'Brautpaar & Eltern' : 'Couple & Parents');
      await expect(clientPage.locator('[data-testid="file-list-ref_uploads"]')).toContainText(
        'venue-inspiration.jpg',
      );

      // Submit questionnaire -> read-only confirmation view
      await clientPage.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(
        clientPage.locator('[data-testid="questionnaire-completed-banner"]'),
      ).toBeVisible({
        timeout: 15000,
      });
      await expect(
        clientPage.locator('[data-testid="questionnaire-completed-summary"]'),
      ).toContainText(initialCoupleNames);
      await expect(
        clientPage.locator('[data-testid="submit-questionnaire-btn"]'),
      ).not.toBeVisible();
      expect(await clientPage.evaluate(() => document.cookie)).toBe('');
      expect(await clientContext.cookies()).toEqual([]);

      await clientPage.close();
    } finally {
      await clientContext.close();
    }

    // -----------------------------------------------------------------
    // Step 4: Project Task Auto-Complete, Response Viewer & Shoot Timeline Sync
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/projects/${projectId}`);
    await page.locator('[data-testid="tab-tasks"]').click();
    const completedTaskTitle = page
      .locator('[data-testid^="task-title-"]', { hasText: expectedTaskTitle })
      .first();
    await expect(completedTaskTitle).toHaveClass(/line-through/, { timeout: 10000 });

    // Response Viewer
    await page.goto(`/${locale}/projects/${projectId}/questionnaires/${questionnaireId}`);
    await expect(page.locator('[data-testid="questionnaire-response-viewer"]')).toBeVisible();
    await expect(page.locator('[data-testid="art15-redaction-notice"]')).toContainText(
      isDe ? 'DSGVO Art. 15' : 'GDPR Art. 15(4)',
    );
    await expect(page.locator('[data-testid="viewer-internal-notes"]')).toContainText(
      secretInternalNote,
    );
    await expect(page.locator('[data-testid="repeatable-table-day_timeline"]')).toContainText(
      isDe ? 'Freie Trauung' : 'Outdoor Ceremony',
    );
    await expect(page.locator('[data-testid="repeatable-table-shot_list_groups"]')).toContainText(
      isDe ? 'Brautpaar & Eltern' : 'Couple & Parents',
    );

    // Owner file download check (200, attachment, nosniff, EXIF GPS stripped)
    const ownerFileRes = await ownerContext.request.get(
      `/api/questionnaires/${questionnaireId}/files/${uploadedFileId}`,
    );
    expect(ownerFileRes.status()).toBe(200);
    expect(ownerFileRes.headers()['content-disposition']).toContain('attachment');
    expect(ownerFileRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(ownerFileRes.headers()['cache-control']).toContain('no-store');
    const ownerFileBytes = await ownerFileRes.body();
    expect(ownerFileBytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(ownerFileBytes.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);
    expect(ownerFileBytes.includes(Buffer.from('GPS_LAT=52.520008', 'ascii'))).toBe(false);

    // Project Detail Questionnaires tab -> SyncTimelineModal
    await page.goto(`/${locale}/projects/${projectId}`);
    await page.locator('[data-testid="tab-questionnaires"]').click();
    await expect(
      page.locator(`[data-testid="questionnaire-status-badge-${questionnaireId}"]`),
    ).toContainText(isDe ? 'Abgeschlossen' : 'Completed');

    await page
      .locator(`[data-testid="questionnaire-sync-timeline-btn-${questionnaireId}"]`)
      .click();
    const syncModal = page.locator('[data-testid="sync-timeline-modal"]');
    await waitForDialogReady(syncModal);
    await expect(page.locator('[data-testid="sync-timeline-shoot-timezone"]')).toContainText(
      'Europe/Berlin',
    );
    await expect(page.locator('[data-testid="sync-preview-items"]')).toContainText(
      isDe ? 'Freie Trauung' : 'Outdoor Ceremony',
    );
    await expect(page.locator('[data-testid="sync-preview-items"]')).toContainText(locationName);
    await expectLightAndDarkAxeClean(page);

    await page.locator('[data-testid="sync-timeline-confirm-btn"]').click();
    await expect(syncModal).not.toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="questionnaire-action-success"]')).toBeVisible();

    await page.locator('[data-testid="tab-timeline"]').click();
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText(
      isDe ? 'Freie Trauung' : 'Outdoor Ceremony',
    );
    await expect(page.locator('[data-testid="timeline-list"]')).toContainText(
      isDe ? 'Sonnenuntergang Portraits' : 'Sunset Portraits',
    );

    // -----------------------------------------------------------------
    // Step 5: AC-3 Shoot-Day Exports (200) & Bearer API Key Rejection (403)
    // -----------------------------------------------------------------
    const pdfRes = await ownerContext.request.get(
      `/api/questionnaires/${questionnaireId}/export?format=pdf`,
    );
    expect(pdfRes.status()).toBe(200);
    expect(pdfRes.headers()['content-disposition']).toContain('attachment');
    expect(pdfRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(pdfRes.headers()['cache-control']).toContain('no-store');
    const pdfBytes = await pdfRes.body();
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const mdRes = await ownerContext.request.get(
      `/api/questionnaires/${questionnaireId}/export?format=md`,
    );
    expect(mdRes.status()).toBe(200);
    expect(mdRes.headers()['content-disposition']).toContain('attachment');
    expect(mdRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(await mdRes.text()).toContain(isDe ? 'Freie Trauung' : 'Outdoor Ceremony');

    const jsonRes = await ownerContext.request.get(
      `/api/questionnaires/${questionnaireId}/export?format=json`,
    );
    expect(jsonRes.status()).toBe(200);
    expect(jsonRes.headers()['content-disposition']).toContain('attachment');
    expect(jsonRes.headers()['x-content-type-options']).toBe('nosniff');
    const jsonExportBody = (await jsonRes.json()) as {
      questionnaire?: { id?: string };
      submittedAnswers?: Record<string, unknown>;
    };
    expect(jsonExportBody.questionnaire?.id).toBe(questionnaireId);

    const bearerContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    try {
      const unauthExport = await bearerContext.request.get(
        `/api/questionnaires/${questionnaireId}/export?format=pdf`,
      );
      expect(unauthExport.status()).toBe(401);

      const bearerExport = await bearerContext.request.get(
        `/api/questionnaires/${questionnaireId}/export?format=pdf`,
        {
          headers: { Authorization: 'Bearer ow_live_e7_forbidden_test_key' },
        },
      );
      expect(bearerExport.status()).toBe(403);
      const bearerExportJson = (await bearerExport.json()) as { code?: string };
      expect(bearerExportJson.code).toBe('FORBIDDEN');

      const bearerFile = await bearerContext.request.get(
        `/api/questionnaires/${questionnaireId}/files/${uploadedFileId}`,
        {
          headers: { Authorization: 'Bearer ow_live_e7_forbidden_test_key' },
        },
      );
      expect(bearerFile.status()).toBe(403);
      const bearerFileJson = (await bearerFile.json()) as { code?: string };
      expect(bearerFileJson.code).toBe('FORBIDDEN');
    } finally {
      await bearerContext.close();
    }

    // -----------------------------------------------------------------
    // Step 6: Owner Reopen & Client Re-Submit
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/projects/${projectId}/questionnaires/${questionnaireId}`);
    await page.locator('[data-testid="reopen-questionnaire-btn"]').click();
    const reopenDialog = page.locator('[data-testid="reopen-confirm-dialog"]');
    await waitForDialogReady(reopenDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="confirm-reopen-btn"]').click();
    await expect(reopenDialog).not.toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="viewer-status-badge"]')).toContainText(
      isDe ? 'In Bearbeitung' : 'In Progress',
    );

    const reopenClientContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      locale: isDe ? 'de-DE' : 'en-US',
      timezoneId: 'America/New_York',
    });
    try {
      const reopenClientPage = await reopenClientContext.newPage();
      await reopenClientPage.goto(`/${locale}/q/${rawToken}`);
      await expect(reopenClientPage.locator('[data-testid="input-couple_names"]')).toHaveValue(
        initialCoupleNames,
      );
      await reopenClientPage.locator('[data-testid="input-couple_names"]').fill(updatedCoupleNames);
      await reopenClientPage.locator('[data-testid="submit-questionnaire-btn"]').click();
      await expect(
        reopenClientPage.locator('[data-testid="questionnaire-completed-banner"]'),
      ).toBeVisible({ timeout: 15000 });
      await expect(
        reopenClientPage.locator('[data-testid="questionnaire-completed-summary"]'),
      ).toContainText(updatedCoupleNames);
      expect(await reopenClientContext.cookies()).toEqual([]);
      await reopenClientPage.close();
    } finally {
      await reopenClientContext.close();
    }

    // -----------------------------------------------------------------
    // Step 7: Client Timeline & DSAR Export
    // -----------------------------------------------------------------
    await page.goto(`/${locale}/clients/${clientId}`);
    await expect(page.locator('[data-testid="client-timeline-section"]')).toBeVisible();

    await expect(page.locator('[data-event-type="questionnaire.sent"]').first()).toContainText(
      isDe ? 'Fragebogen gesendet' : 'Questionnaire sent',
    );
    await expect(page.locator('[data-event-type="questionnaire.submitted"]').first()).toContainText(
      isDe ? 'Fragebogen eingereicht' : 'Questionnaire submitted',
    );
    await expect(page.locator('[data-event-type="questionnaire.reopened"]').first()).toContainText(
      isDe ? 'Fragebogen wieder geöffnet' : 'Questionnaire reopened',
    );

    // DSAR Export
    await page.locator('[data-testid^="export-contact-btn-"]').first().click();
    const exportDialog = page.locator('[data-testid="export-data-dialog"]');
    await waitForDialogReady(exportDialog);
    await expectLightAndDarkAxeClean(page);
    await page.locator('[data-testid="export-format-json-btn"]').click();
    const dsarDownload = await triggerDsarExportDownload(page);
    const dsarPath = await dsarDownload.path();
    expect(dsarPath).toBeTruthy();

    if (dsarPath) {
      const dsarRaw = fs.readFileSync(dsarPath, 'utf8');
      expect(dsarRaw).not.toContain(secretInternalNote);
      expect(dsarRaw).not.toContain('"token_hash"');
      expect(dsarRaw).not.toContain('"token_encrypted"');
      expect(dsarRaw).not.toContain('"internal_notes"');
      expect(dsarRaw).not.toContain('"storage_key"');
      expect(dsarRaw).not.toContain('"tokenHash"');
      expect(dsarRaw).not.toContain('"tokenEncrypted"');
      expect(dsarRaw).not.toContain('"internalNotes"');
      expect(dsarRaw).not.toContain('"storageKey"');

      const dsarJson = JSON.parse(dsarRaw) as {
        schema: string;
        categories?: {
          questionnaires?: {
            id: string;
            title: string;
            question_answers: { field_id: string; submitted_answer: unknown }[];
            files: { id: string; exif_stripped: boolean }[];
          }[];
        };
      };

      expect(dsarJson.schema).toBe('ownlight.dsar.v1');
      const qCategory = dsarJson.categories?.questionnaires;
      expect(Array.isArray(qCategory)).toBe(true);
      const exportedQ = qCategory?.find((item) => item.id === questionnaireId);
      expect(exportedQ).toBeDefined();
      expect(exportedQ?.title).toBe(questionnaireTitle);
      expect(
        exportedQ?.question_answers.some(
          (qa) => qa.field_id === 'couple_names' && qa.submitted_answer === updatedCoupleNames,
        ),
      ).toBe(true);
      expect(exportedQ?.files.some((f) => f.id === uploadedFileId && f.exif_stripped)).toBe(true);
    }
  } finally {
    await ownerContext.close();
  }
}

test.describe.serial('TASK-0086: Epic E7 Questionnaires Complete E2E Journey', () => {
  const created: JourneyCreatedResources = {
    templateSlugs: [],
    projectIds: [],
    clients: [],
  };

  test.afterAll(async ({ browser }) => {
    const ownerContext = await browser.newContext({ storageState: '.auth/owner.json' });
    const page = await ownerContext.newPage();

    try {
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

      if (created.templateSlugs.length > 0) {
        await page.goto('/en/settings/questionnaires');
        for (const slug of created.templateSlugs) {
          const archiveBtn = page.locator(`[data-testid="archive-qt-${slug}"]`);
          if (await isVisibleWithin(archiveBtn, 2000)) {
            await archiveBtn.click();
            const archiveDialog = page.locator(
              '[data-testid="questionnaire-template-archive-dialog"]',
            );
            await waitForDialogReady(archiveDialog);
            await page.locator('[data-testid="confirm-archive-qt-btn"]').click();
            await expect(archiveDialog).not.toBeVisible({ timeout: 5000 });
          }
        }
      }
    } finally {
      await ownerContext.close();
    }
  });

  test('AC-1, AC-2, AC-3, AC-4 (EN): Full E7 journey in English (Settings -> Composer -> Cookieless Autosave/EXIF Strip/Submit -> Timeline Sync -> Export & Bearer 403 -> Reopen -> Timeline & DSAR -> Axe)', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleJourney(browser, 'en', created);
  });

  test('AC-1, AC-2, AC-3, AC-4 (DE): Full E7 journey in German (Einstellungen -> Composer -> Cookieless Autosave/EXIF-Bereinigung/Absenden -> Zeitplan-Sync -> Export & Bearer 403 -> Erneut öffnen -> Timeline & DSAR -> Axe)', async ({
    browser,
  }) => {
    test.setTimeout(180000);
    await runLocaleJourney(browser, 'de', created);
  });
});
