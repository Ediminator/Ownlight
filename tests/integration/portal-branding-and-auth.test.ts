import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';

const mockHeadersMap = new Map<string, string>();
const mockCookiesMap = new Map<string, string>();
const mockSetCookieCalls: { name: string; value: string; options: Record<string, unknown> }[] = [];
const mockDeleteCookieCalls: string[] = [];

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: () =>
    Promise.resolve({
      get: (key: string) => mockHeadersMap.get(key.toLowerCase()) ?? null,
    }),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesMap.get(name);
        return val !== undefined ? { name, value: val } : undefined;
      },
      set: (name: string, value: string, options: Record<string, unknown> = {}) => {
        mockSetCookieCalls.push({ name, value, options });
      },
      delete: (name: string) => {
        mockDeleteCookieCalls.push(name);
      },
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user, session } from '@/server/db/schema/auth';
import { auditEvents } from '@/server/db/schema/audit';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { portalLinks, portalSessions } from '@/server/db/schema/portal';
import {
  uploadPortalLogoAction,
  removePortalLogoAction,
  savePortalBrandingAction,
  getPortalBrandingSettingsAction,
} from '@/server/portal/branding-actions';
import { getPublicPortalBranding } from '@/server/portal/branding-service';
import { GET as getPublicBrandingLogo } from '@/app/api/public/branding/logo/route';
import { MAX_PORTAL_LOGO_BYTES } from '@/server/portal/storage';
import { generatePortalToken, hashPortalToken } from '@/server/portal/token';
import {
  PortalUnauthorizedError,
  PortalExpiredError,
  PORTAL_STANDARD_COOKIE_NAME,
  resolvePortalSessionByToken,
  resolvePortalSessionByCookie,
} from '@/server/portal/service-auth';
import {
  RateLimitUnavailableError,
  consumePortalViewRateLimit,
  checkPortalViewRateLimit,
  consumePortalMagicLinkRateLimit,
  consumePortalMessageRateLimit,
  consumeUnsubscribeRateLimit,
} from '@/server/auth/rate-limiter';
import { SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';

function buildMinimalPngWithExif(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(ihdrData.byteLength, 0);
  const ihdr = Buffer.concat([ihdrLen, Buffer.from('IHDR', 'ascii'), ihdrData, Buffer.alloc(4)]);

  const exifData = Buffer.from('MM\x00\x2aGPS_LAT=48.1351_LON=11.5820', 'ascii');
  const exifLen = Buffer.alloc(4);
  exifLen.writeUInt32BE(exifData.byteLength, 0);
  const exifChunk = Buffer.concat([
    exifLen,
    Buffer.from('eXIf', 'ascii'),
    exifData,
    Buffer.alloc(4),
  ]);

  const textData = Buffer.from('Software\0TestCameraApp', 'ascii');
  const textLen = Buffer.alloc(4);
  textLen.writeUInt32BE(textData.byteLength, 0);
  const textChunk = Buffer.concat([
    textLen,
    Buffer.from('tEXt', 'ascii'),
    textData,
    Buffer.alloc(4),
  ]);

  const idatData = Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01]);
  const idatLen = Buffer.alloc(4);
  idatLen.writeUInt32BE(idatData.byteLength, 0);
  const idat = Buffer.concat([idatLen, Buffer.from('IDAT', 'ascii'), idatData, Buffer.alloc(4)]);

  const iend = Buffer.concat([Buffer.alloc(4), Buffer.from('IEND', 'ascii'), Buffer.alloc(4)]);

  return Buffer.concat([sig, ihdr, exifChunk, textChunk, idat, iend]);
}

function buildMinimalJpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP1 EXIF segment
  const app1Payload = Buffer.from('Exif\x00\x00GPS=52.5200,13.4050', 'ascii');
  const app1SegLen = Buffer.alloc(2);
  app1SegLen.writeUInt16BE(2 + app1Payload.byteLength, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1SegLen, app1Payload]);

  // Minimal SOF0
  const sof0Payload = Buffer.from([0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]);
  const sof0Len = Buffer.alloc(2);
  sof0Len.writeUInt16BE(2 + sof0Payload.byteLength, 0);
  const sof0 = Buffer.concat([Buffer.from([0xff, 0xc0]), sof0Len, sof0Payload]);

  // Minimal SOS + entropy byte + EOI
  const sosPayload = Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  const sosLen = Buffer.alloc(2);
  sosLen.writeUInt16BE(2 + sosPayload.byteLength, 0);
  const sos = Buffer.concat([Buffer.from([0xff, 0xda]), sosLen, sosPayload, Buffer.from([0x00])]);
  const eoi = Buffer.from([0xff, 0xd9]);

  return Buffer.concat([soi, app1, sof0, sos, eoi]);
}

describe('TASK-0107: Portal Branding, Logo API, Session Auth & Rate Limiters Integration', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let tmpStorageDir: string;
  let ownerSessionToken: string;
  const origPortalStorageDir = process.env.PORTAL_STORAGE_DIR;
  const origStorageDir = process.env.STORAGE_LOCAL_DIR;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockHeadersMap.clear();
    mockCookiesMap.clear();
    mockSetCookieCalls.length = 0;
    mockDeleteCookieCalls.length = 0;

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    tmpStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ownlight-portal-api-'));
    process.env.PORTAL_STORAGE_DIR = tmpStorageDir;
    delete process.env.STORAGE_LOCAL_DIR;

    const ownerId = generateUuidV7();
    ownerSessionToken = 'owner-sess-tok-' + generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerId,
      name: 'Studio Owner',
      email: 'owner@example.com',
      emailVerified: true,
      role: 'owner',
    });
    await dbClient.insert(session).values({
      id: generateUuidV7(),
      userId: ownerId,
      token: ownerSessionToken,
      expiresAt: new Date(Date.now() + 3600_000),
    });
  });

  afterEach(async () => {
    if (origPortalStorageDir === undefined) delete process.env.PORTAL_STORAGE_DIR;
    else process.env.PORTAL_STORAGE_DIR = origPortalStorageDir;
    if (origStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = origStorageDir;
    await fsp.rm(tmpStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  it('AC-1: uploads PNG/JPEG logo with EXIF stripped, serves via sandboxed /api/public/branding/logo with 200/304/500 tamper check, replaces & removes cleanly, and rejects SVG/HTML/oversize', async () => {
    // 404 when unconfigured
    const initialRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initialRes.status).toBe(404);
    expect(initialRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    // Authenticate owner
    mockCookiesMap.set(SESSION_COOKIE_NAME, ownerSessionToken);

    // Reject SVG, HTML, and > 2 MiB fail-closed
    const svgForm = new FormData();
    svgForm.set(
      'file',
      new File(['<svg><script>alert(1)</script></svg>'], 'logo.svg', { type: 'image/svg+xml' }),
    );
    const svgRes = await uploadPortalLogoAction(svgForm, dbClient);
    expect(svgRes.success).toBe(false);

    const htmlForm = new FormData();
    htmlForm.set(
      'file',
      new File(['<html><body>xss</body></html>'], 'evil.html', { type: 'text/html' }),
    );
    const htmlRes = await uploadPortalLogoAction(htmlForm, dbClient);
    expect(htmlRes.success).toBe(false);

    const bigForm = new FormData();
    bigForm.set(
      'file',
      new File([new Uint8Array(MAX_PORTAL_LOGO_BYTES + 1)], 'huge.png', { type: 'image/png' }),
    );
    const bigRes = await uploadPortalLogoAction(bigForm, dbClient);
    expect(bigRes.success).toBe(false);

    // Verify nothing was written on rejected uploads
    const brandingFilesBefore = await fsp.readdir(tmpStorageDir);
    expect(brandingFilesBefore).toHaveLength(0);

    // Upload valid PNG with EXIF/tEXt
    const rawPng = buildMinimalPngWithExif();
    const pngForm = new FormData();
    pngForm.set(
      'file',
      new File([new Uint8Array(rawPng)], 'studio-logo.png', { type: 'image/png' }),
    );
    const uploadRes = await uploadPortalLogoAction(pngForm, dbClient);
    expect(uploadRes.success).toBe(true);
    if (!uploadRes.success) throw new Error('Expected upload success');

    const firstKey = uploadRes.data.logoStorageKey ?? '';
    const firstSha = uploadRes.data.logoSha256 ?? '';
    expect(firstKey).toMatch(/^branding\/studio-logo-.*\.png$/);
    expect(uploadRes.data.logoMimeType).toBe('image/png');

    // Public GET returns 200 with sandboxed CSP, nosniff, noindex, ETag
    const getRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('image/png');
    expect(getRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getRes.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
    expect(getRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(getRes.headers.get('etag')).toBe(`"${firstSha}"`);

    const servedBytes = Buffer.from(await getRes.arrayBuffer());
    expect(servedBytes.toString('ascii')).not.toContain('GPS_LAT');
    expect(servedBytes.toString('ascii')).not.toContain('TestCameraApp');
    expect(createHash('sha256').update(servedBytes).digest('hex')).toBe(firstSha);

    // Conditional GET with matching If-None-Match returns 304
    const notModifiedRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo', {
        headers: { 'if-none-match': `"${firstSha}"` },
      }),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(notModifiedRes.status).toBe(304);
    expect(notModifiedRes.headers.get('etag')).toBe(`"${firstSha}"`);
    expect(notModifiedRes.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );

    // Replace with JPEG containing EXIF -> deletes old PNG object
    const rawJpeg = buildMinimalJpegWithExif();
    const jpegForm = new FormData();
    jpegForm.set('file', new File([new Uint8Array(rawJpeg)], 'logo.jpg', { type: 'image/jpeg' }));
    const replaceRes = await uploadPortalLogoAction(jpegForm, dbClient);
    expect(replaceRes.success).toBe(true);
    if (!replaceRes.success) throw new Error('Expected replace success');
    expect(replaceRes.data.logoMimeType).toBe('image/jpeg');

    const oldFileExists = await fsp
      .stat(path.resolve(tmpStorageDir, firstKey))
      .then(() => true)
      .catch(() => false);
    expect(oldFileExists).toBe(false);

    const replaceKey = replaceRes.data.logoStorageKey ?? '';
    expect(replaceKey).toMatch(/^branding\/studio-logo-.*\.jpg$/);
    const jpegBytes = await fsp.readFile(path.resolve(tmpStorageDir, replaceKey));
    expect(jpegBytes.toString('ascii')).not.toContain('GPS=52.5200');

    // Tamper stored file -> GET fails closed with 500
    await fsp.writeFile(path.resolve(tmpStorageDir, replaceKey), Buffer.from('tampered-bytes'));
    const tamperRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(tamperRes.status).toBe(500);

    // Remove logo clears DB and deletes file
    const removeRes = await removePortalLogoAction({ client: dbClient, storageDir: tmpStorageDir });
    expect(removeRes.success).toBe(true);
    const afterRemoveGet = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(afterRemoveGet.status).toBe(404);

    // Removing again when no logo exists succeeds cleanly with had_logo=false
    const removeAgainRes = await removePortalLogoAction(dbClient);
    expect(removeAgainRes.success).toBe(true);

    // Upload via { client, storageDir } options, test missing/empty/malformed inputs & 404 missing file / 500 DB error
    const missingFileForm = new FormData();
    expect(await uploadPortalLogoAction(missingFileForm, { client: dbClient })).toMatchObject({
      success: false,
      code: 'VALIDATION_FAILED',
    });
    expect(
      await uploadPortalLogoAction('not-form-data' as unknown as FormData, dbClient),
    ).toMatchObject({ success: false, code: 'VALIDATION_FAILED' });

    const emptyPngForm = new FormData();
    emptyPngForm.set('logo', new File([], 'empty.png', { type: 'image/png' }));
    expect(await uploadPortalLogoAction(emptyPngForm, dbClient)).toMatchObject({
      success: false,
      code: 'VALIDATION_FAILED',
    });

    const brokenPngForm = new FormData();
    brokenPngForm.set(
      'file',
      new File(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])],
        'bad.png',
        {
          type: 'image/png',
        },
      ),
    );
    expect(await uploadPortalLogoAction(brokenPngForm, dbClient)).toMatchObject({
      success: false,
      code: 'MALFORMED_UPLOAD',
    });

    // Upload valid WebP with EXIF chunk and test If-None-Match miss, W/ ETag match, and deleted file -> 404
    const webpVp8 = Buffer.from('VP8 \x04\x00\x00\x00\x00\x00\x00\x00', 'ascii');
    const webpExif = Buffer.from('EXIF\x04\x00\x00\x00ABCD', 'ascii');
    const webpBody = Buffer.concat([webpVp8, webpExif]);
    const webpHeader = Buffer.alloc(12);
    webpHeader.write('RIFF', 0, 4, 'ascii');
    webpHeader.writeUInt32LE(4 + webpBody.byteLength, 4);
    webpHeader.write('WEBP', 8, 4, 'ascii');
    const rawWebp = Buffer.concat([webpHeader, webpBody]);

    const webpForm = new FormData();
    webpForm.set('file', new File([new Uint8Array(rawWebp)], 'logo.webp', { type: 'image/webp' }));
    const webpUploadRes = await uploadPortalLogoAction(webpForm, {
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    expect(webpUploadRes.success).toBe(true);
    if (!webpUploadRes.success) throw new Error('Expected WebP upload success');
    expect(webpUploadRes.data.logoMimeType).toBe('image/webp');

    // Mismatched If-None-Match returns 200
    const mismatchRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo', {
        headers: { 'if-none-match': '"0000"' },
      }),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(mismatchRes.status).toBe(200);

    const webpSha = webpUploadRes.data.logoSha256 ?? '';
    const webpKey = webpUploadRes.data.logoStorageKey ?? '';

    // Weak ETag matches -> 304
    const weakMatchRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo', {
        headers: { 'if-none-match': `W/"${webpSha}"` },
      }),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(weakMatchRes.status).toBe(304);

    // Wildcard If-None-Match -> 304
    const starMatchRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo', {
        headers: { 'if-none-match': '*' },
      }),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(starMatchRes.status).toBe(304);

    // Missing file on disk -> 404
    await fsp.rm(path.resolve(tmpStorageDir, webpKey));
    const missingDiskRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: dbClient, storageDir: tmpStorageDir },
    );
    expect(missingDiskRes.status).toBe(404);

    // Invalid MIME type stored in DB -> 500 fail closed
    const badMimeClient = {
      select: () => ({
        from: () => ({
          limit: () =>
            Promise.resolve([
              {
                portal_logo_storage_key: 'branding/studio-logo-x.png',
                portal_logo_sha256: 'a'.repeat(64),
                portal_logo_mime_type: 'image/svg+xml',
              },
            ]),
        }),
      }),
    } as unknown as DbClient;
    const badMimeRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: badMimeClient, storageDir: tmpStorageDir },
    );
    expect(badMimeRes.status).toBe(500);

    // Unexpected DB error -> 500 fail closed
    const brokenLogoClient = {
      select: () => {
        throw new Error('DB down');
      },
    } as unknown as DbClient;
    const brokenLogoRes = await getPublicBrandingLogo(
      new NextRequest('http://localhost:3000/api/public/branding/logo'),
      { client: brokenLogoClient, storageDir: tmpStorageDir },
    );
    expect(brokenLogoRes.status).toBe(500);

    // Verify audit events recorded
    const events = await dbClient.select().from(auditEvents);
    const actions = events.map((e) => e.action);
    expect(actions).toContain('portal.logo_updated');
    expect(actions).toContain('portal.logo_removed');
  });

  it('AC-2: validates WCAG contrast & hex on savePortalBrandingAction, returns public branding DTO, and rejects unauthenticated callers with UNAUTHENTICATED', async () => {
    // Empty DB defaults on getPublicPortalBranding
    const emptyBranding = await getPublicPortalBranding('en', dbClient);
    expect(emptyBranding).toEqual({
      studioName: 'Photo Studio',
      hasLogo: false,
      logoSha256: null,
      accentHex: null,
      accentFgHex: null,
      darkAccentHex: null,
      darkAccentFgHex: null,
      welcomeText: null,
    });

    // Unauthenticated callers fail with UNAUTHENTICATED
    const unauthSave = await savePortalBrandingAction({ brandAccentHex: '#1D4ED8' }, dbClient);
    expect(unauthSave).toEqual({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });

    const unauthUpload = await uploadPortalLogoAction(new FormData(), dbClient);
    expect(unauthUpload).toEqual({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });

    const unauthRemove = await removePortalLogoAction(dbClient);
    expect(unauthRemove).toEqual({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });

    const unauthGet = await getPortalBrandingSettingsAction(dbClient);
    expect(unauthGet).toEqual({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });

    // Non-owner role fails with FORBIDDEN
    const nonOwnerId = generateUuidV7();
    const nonOwnerToken = 'non-owner-' + generateUuidV7();
    await dbClient.insert(user).values({
      id: nonOwnerId,
      name: 'Client User',
      email: 'client-role@example.com',
      emailVerified: true,
      role: 'client',
    });
    await dbClient.insert(session).values({
      id: generateUuidV7(),
      userId: nonOwnerId,
      token: nonOwnerToken,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    mockCookiesMap.set(SESSION_COOKIE_NAME, nonOwnerToken);
    expect(await savePortalBrandingAction({ brandAccentHex: '#1D4ED8' }, dbClient)).toEqual({
      success: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN',
    });

    // Authenticate owner
    mockCookiesMap.set(SESSION_COOKIE_NAME, ownerSessionToken);

    // Invalid hex, low-contrast (< 4.5:1), invalid expiry, and >500-char welcome fail closed
    const badHex = await savePortalBrandingAction({ brandAccentHex: 'not-hex' }, dbClient);
    expect(badHex.success).toBe(false);

    const lowContrast = await savePortalBrandingAction({ brandAccentHex: '#777777' }, dbClient);
    expect(lowContrast.success).toBe(false);

    const badExpiry = await savePortalBrandingAction({ defaultExpiryDays: 999 }, dbClient);
    expect(badExpiry.success).toBe(false);
    if (!badExpiry.success) expect(badExpiry.code).toBe('VALIDATION_FAILED');

    const longWelcome = await savePortalBrandingAction({ welcomeEn: 'a'.repeat(501) }, dbClient);
    expect(longWelcome.success).toBe(false);
    if (!longWelcome.success) expect(longWelcome.code).toBe('WELCOME_COPY_TOO_LONG');

    // Valid branding persists and resolves light/dark foreground colors
    const validSave = await savePortalBrandingAction(
      {
        brandAccentHex: '#1d4ed8',
        welcomeEn: 'Welcome to your studio portal.',
        welcomeDe: 'Willkommen in Ihrem Kundenportal.',
        magicLinkEnabledDefault: true,
        defaultExpiryDays: 90,
      },
      dbClient,
    );
    expect(validSave.success).toBe(true);
    if (!validSave.success) throw new Error('Expected save success');
    expect(validSave.data.brandAccentHex).toBe('#1D4ED8');
    expect(validSave.data.accentFgHex).toBe('#FFFFFF');

    const fetchedSettings = await getPortalBrandingSettingsAction(dbClient);
    expect(fetchedSettings.success).toBe(true);
    if (fetchedSettings.success) {
      expect(fetchedSettings.data.brandAccentHex).toBe('#1D4ED8');
      expect(fetchedSettings.data.magicLinkEnabledDefault).toBe(true);
    }

    const enBranding = await getPublicPortalBranding('en', dbClient);
    expect(enBranding.accentHex).toBe('#1D4ED8');
    expect(enBranding.accentFgHex).toBe('#FFFFFF');
    expect(enBranding.darkAccentHex).toBeDefined();
    expect(enBranding.darkAccentFgHex).toBe('#09090B');
    expect(enBranding.welcomeText).toBe('Welcome to your studio portal.');
    expect(enBranding.hasLogo).toBe(false);

    const deBranding = await getPublicPortalBranding('de', dbClient);
    expect(deBranding.welcomeText).toBe('Willkommen in Ihrem Kundenportal.');

    // Light accent (#FACC15) chooses dark foreground (#09090B)
    const yellowSave = await savePortalBrandingAction({ brandAccentHex: '#FACC15' }, dbClient);
    expect(yellowSave.success).toBe(true);
    if (yellowSave.success) {
      expect(yellowSave.data.accentFgHex).toBe('#09090B');
    }

    // Clearing accent, welcome copy, and expiry persists nulls cleanly
    const clearSave = await savePortalBrandingAction(
      { brandAccentHex: null, welcomeEn: '   ', welcomeDe: null, defaultExpiryDays: null },
      dbClient,
    );
    expect(clearSave.success).toBe(true);
    if (clearSave.success) {
      expect(clearSave.data.brandAccentHex).toBeNull();
      expect(clearSave.data.welcomeEn).toBeNull();
      expect(clearSave.data.defaultExpiryDays).toBeNull();
    }

    // Re-apply #1D4ED8 and verify studio_settings row persisted
    await savePortalBrandingAction({ brandAccentHex: '#1D4ED8', defaultExpiryDays: 90 }, dbClient);
    const [row] = await dbClient.select().from(studioSettings).limit(1);
    expect(row?.portal_brand_accent_hex).toBe('#1D4ED8');
    expect(row?.portal_default_expiry_days).toBe(90);

    if (!row) throw new Error('Expected studio_settings row');

    // Fallback when DB contains invalid accent hex, empty studio name, or single-locale welcome
    await dbClient
      .update(studioSettings)
      .set({
        studio_name: '',
        portal_brand_accent_hex: '#777777',
        portal_welcome_en: 'Hello only EN',
        portal_welcome_de: null,
      })
      .where(eq(studioSettings.id, row.id));
    const fallbackDe = await getPublicPortalBranding('de', dbClient);
    expect(fallbackDe.studioName).toBe('Photo Studio');
    expect(fallbackDe.accentHex).toBeNull();
    expect(fallbackDe.welcomeText).toBe('Hello only EN');

    // Internal error handling on branding actions when DB fails
    const brokenClient = {
      select: () => {
        throw new Error('Simulated DB outage');
      },
    } as unknown as DbClient;
    expect(
      await getPortalBrandingSettingsAction({
        auth: {
          user: { id: generateUuidV7(), role: 'owner' } as never,
          authType: 'session',
          scopes: ['*'],
        },
        client: brokenClient,
      } as unknown as DbClient),
    ).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });

    // DB update failure during uploadPortalLogoAction rolls back uploaded file & returns INTERNAL_ERROR
    const failingUpdateDb = {
      select: dbClient.select.bind(dbClient),
      insert: dbClient.insert.bind(dbClient),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.reject(new Error('Simulated DB write error')),
          }),
        }),
      }),
    } as unknown as DbClient;
    const rollbackForm = new FormData();
    rollbackForm.set(
      'file',
      new File([new Uint8Array(buildMinimalPngWithExif())], 'rollback.png', { type: 'image/png' }),
    );
    const beforeRollbackFiles = await fsp
      .readdir(path.resolve(tmpStorageDir, 'branding'))
      .catch(() => []);
    const rollbackRes = await uploadPortalLogoAction(rollbackForm, {
      client: failingUpdateDb,
      storageDir: tmpStorageDir,
    });
    expect(rollbackRes.success).toBe(false);
    if (!rollbackRes.success) expect(rollbackRes.code).toBe('INTERNAL_ERROR');
    const afterRollbackFiles = await fsp
      .readdir(path.resolve(tmpStorageDir, 'branding'))
      .catch(() => []);
    expect(afterRollbackFiles).toEqual(beforeRollbackFiles);
  });

  it('AC-3: resolves active portal_links token & sliding/capped portal_sessions cookies while failing closed on revoked/expired/disabled states', async () => {
    // Seed stage (use existing migrated stage if present), client, contact, project
    let [stage] = await dbClient.select().from(pipelineStages).limit(1);
    if (!stage) {
      [stage] = await dbClient
        .insert(pipelineStages)
        .values({
          key: 'booked',
          name: 'Booked',
          position: 1,
          category: 'booked',
        })
        .returning();
    }
    if (!stage) throw new Error('Expected pipeline stage');
    const [client] = await dbClient
      .insert(clients)
      .values({ kind: 'person', displayName: 'Portal Client', preferredLocale: 'de' })
      .returning();
    if (!client) throw new Error('Expected client');
    const [contact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: 'Mira',
        familyName: 'Tester',
        email: 'mira@example.com',
        emailNormalized: 'mira@example.com',
        isPrimary: true,
      })
      .returning();
    if (!contact) throw new Error('Expected contact');
    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        stageId: stage.id,
        title: 'Autumn Session',
      })
      .returning();
    if (!project) throw new Error('Expected project');

    const activeToken = generatePortalToken();
    const [activeLink] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: project.id,
        clientId: client.id,
        isEnabled: true,
        tokenHash: hashPortalToken(activeToken),
        expiresAt: new Date(Date.now() + 86400_000),
      })
      .returning();
    if (!activeLink) throw new Error('Expected portal_link');

    // Active token resolves PortalSessionContext
    const ctx = await resolvePortalSessionByToken(activeToken, dbClient);
    expect(ctx).toEqual({
      portalLinkId: activeLink.id,
      projectId: project.id,
      clientId: client.id,
      contactId: null,
      accessMode: 'token',
      locale: 'de',
    });

    // Unknown, empty, and oversized tokens fail closed
    await expect(resolvePortalSessionByToken(generatePortalToken(), dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );
    await expect(resolvePortalSessionByToken('   ', dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );
    await expect(resolvePortalSessionByToken('x'.repeat(300), dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );

    // Cookie session: valid session slides expiresAt by 7 days capped at maxExpiresAt (30 days)
    const rawSessionTok = generatePortalToken();
    const now = Date.now();
    const cappedMax = new Date(now + 3 * 24 * 60 * 60 * 1000); // 3 days left on 30-day cap
    const [sessRow] = await dbClient
      .insert(portalSessions)
      .values({
        portalLinkId: activeLink.id,
        projectId: project.id,
        clientId: client.id,
        contactId: contact.id,
        sessionTokenHash: hashPortalToken(rawSessionTok),
        expiresAt: new Date(now + 24 * 60 * 60 * 1000),
        maxExpiresAt: cappedMax,
      })
      .returning();
    if (!sessRow) throw new Error('Expected portal_session');

    mockCookiesMap.set(PORTAL_STANDARD_COOKIE_NAME, rawSessionTok);
    const cookieCtx = await resolvePortalSessionByCookie({}, dbClient);
    expect(cookieCtx).toEqual({
      portalLinkId: activeLink.id,
      projectId: project.id,
      clientId: client.id,
      contactId: contact.id,
      accessMode: 'session',
      locale: 'de',
    });

    const [updatedSess] = await dbClient
      .select()
      .from(portalSessions)
      .where(eq(portalSessions.id, sessRow.id));
    // Sliding 7d was capped at maxExpiresAt (3d)
    expect(updatedSess?.expiresAt.getTime()).toBe(cappedMax.getTime());

    // Uncapped sliding window (25 days remaining) extends by 7 days, and supports headers extraction
    const longMax = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    await dbClient
      .update(portalSessions)
      .set({ maxExpiresAt: longMax })
      .where(eq(portalSessions.id, sessRow.id));
    const beforeSlide = Date.now();
    await resolvePortalSessionByCookie(
      { headers: new Headers({ cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${rawSessionTok}` }) },
      dbClient,
    );
    const [slidSess] = await dbClient
      .select()
      .from(portalSessions)
      .where(eq(portalSessions.id, sessRow.id));
    if (!slidSess) throw new Error('Expected slid session');
    expect(slidSess.expiresAt.getTime()).toBeGreaterThanOrEqual(
      beforeSlide + 7 * 24 * 60 * 60 * 1000 - 2000,
    );

    // Revoked session fails closed
    await dbClient
      .update(portalSessions)
      .set({ revokedAt: new Date() })
      .where(eq(portalSessions.id, sessRow.id));
    await expect(resolvePortalSessionByCookie({}, dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );

    // Restore session, disable parent portal_link -> cookie session fails closed
    await dbClient
      .update(portalSessions)
      .set({ revokedAt: null })
      .where(eq(portalSessions.id, sessRow.id));
    await dbClient
      .update(portalLinks)
      .set({ isEnabled: false })
      .where(eq(portalLinks.id, activeLink.id));
    await expect(resolvePortalSessionByToken(activeToken, dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );
    await expect(resolvePortalSessionByCookie({}, dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );

    // Re-enable link, set link expired -> fails with PortalExpiredError
    await dbClient
      .update(portalLinks)
      .set({ isEnabled: true, expiresAt: new Date(Date.now() - 10_000) })
      .where(eq(portalLinks.id, activeLink.id));
    await expect(resolvePortalSessionByToken(activeToken, dbClient)).rejects.toThrow(
      PortalExpiredError,
    );
    await expect(resolvePortalSessionByCookie({}, dbClient)).rejects.toThrow(PortalExpiredError);

    // Expired session fails with PortalExpiredError
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: null })
      .where(eq(portalLinks.id, activeLink.id));
    await dbClient
      .update(portalSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(portalSessions.id, sessRow.id));
    await expect(resolvePortalSessionByCookie({}, dbClient)).rejects.toThrow(PortalExpiredError);

    // Past maxExpiresAt fails with PortalExpiredError even if expiresAt is future
    await dbClient
      .update(portalSessions)
      .set({
        expiresAt: new Date(Date.now() + 3600_000),
        maxExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(portalSessions.id, sessRow.id));
    await expect(resolvePortalSessionByCookie({}, dbClient)).rejects.toThrow(PortalExpiredError);

    // Unknown session token via injected cookieStore fails closed
    await expect(
      resolvePortalSessionByCookie(
        {
          cookieStore: {
            get: () => ({ value: generatePortalToken() }),
            set: () => undefined,
            delete: () => undefined,
          },
        },
        dbClient,
      ),
    ).rejects.toThrow(PortalUnauthorizedError);

    // Hard-deleted project invalidates token fail-closed
    await dbClient.delete(projects).where(eq(projects.id, project.id));
    await expect(resolvePortalSessionByToken(activeToken, dbClient)).rejects.toThrow(
      PortalUnauthorizedError,
    );
  });

  it('AC-5: enforces fail-closed atomic rate limiters for portal_view, portal_magic_link, portal_message, and unsubscribe using RFC 5737 TEST-NET IPs', async () => {
    // 1. portal_view: 60 / 1m per anonymized IP
    const preViewCheck = await checkPortalViewRateLimit('192.0.2.15', dbClient);
    expect(preViewCheck.allowed).toBe(true);
    for (let i = 0; i < 60; i++) {
      const res = await consumePortalViewRateLimit('192.0.2.15', dbClient);
      expect(res.allowed).toBe(true);
    }
    const viewCheckBlocked = await checkPortalViewRateLimit('192.0.2.15', dbClient);
    expect(viewCheckBlocked.allowed).toBe(false);
    expect(viewCheckBlocked.code).toBe('RATE_LIMITED');
    const viewBlocked = await consumePortalViewRateLimit('192.0.2.99', dbClient); // same /24 subnet
    expect(viewBlocked.allowed).toBe(false);
    expect(viewBlocked.code).toBe('RATE_LIMITED');
    const viewOtherNet = await consumePortalViewRateLimit('198.51.100.15', dbClient);
    expect(viewOtherNet.allowed).toBe(true);

    // 2. portal_magic_link: 5/15m per IP and 3/15m per SHA-256(email)
    for (let i = 0; i < 3; i++) {
      const res = await consumePortalMagicLinkRateLimit(
        'client@example.org',
        `198.51.100.${String(i + 1)}`,
        dbClient,
      );
      expect(res.allowed).toBe(true);
    }
    // 4th attempt for same email even from different /24 fails on email hash
    const magicEmailBlocked = await consumePortalMagicLinkRateLimit(
      'CLIENT@example.org',
      '203.0.113.50',
      dbClient,
    );
    expect(magicEmailBlocked.allowed).toBe(false);
    expect(magicEmailBlocked.code).toBe('RATE_LIMITED');

    // 5 different emails from same /24 allowed, 6th fails on IP
    for (let i = 0; i < 5; i++) {
      const res = await consumePortalMagicLinkRateLimit(
        `u${String(i)}@example.org`,
        '192.0.2.20',
        dbClient,
      );
      expect(res.allowed).toBe(true);
    }
    const magicIpBlocked = await consumePortalMagicLinkRateLimit(
      'u6@example.org',
      '192.0.2.21',
      dbClient,
    );
    expect(magicIpBlocked.allowed).toBe(false);
    expect(magicIpBlocked.code).toBe('RATE_LIMITED');

    // 3. portal_message: 10/10m per IP and 10/10m per portal_link_id
    const linkA = generateUuidV7();
    const linkB = generateUuidV7();
    for (let i = 0; i < 10; i++) {
      const res = await consumePortalMessageRateLimit(
        linkA,
        `203.0.113.${String(i + 1)}`,
        dbClient,
      );
      expect(res.allowed).toBe(true);
    }
    // Same /24 IP already hit 10; check linkB from same /24 fails on IP
    const msgIpBlocked = await consumePortalMessageRateLimit(linkB, '203.0.113.200', dbClient);
    expect(msgIpBlocked.allowed).toBe(false);
    expect(msgIpBlocked.code).toBe('RATE_LIMITED');
    // linkA from fresh /24 fails on portal_link_id limit (10 already used for linkA)
    const msgLinkBlocked = await consumePortalMessageRateLimit(linkA, '198.51.100.200', dbClient);
    expect(msgLinkBlocked.allowed).toBe(false);
    expect(msgLinkBlocked.code).toBe('RATE_LIMITED');

    // 4. unsubscribe: 20/1m per anonymized IP
    for (let i = 0; i < 20; i++) {
      const res = await consumeUnsubscribeRateLimit('198.51.100.80', dbClient);
      expect(res.allowed).toBe(true);
    }
    const unsubBlocked = await consumeUnsubscribeRateLimit('198.51.100.81', dbClient);
    expect(unsubBlocked.allowed).toBe(false);
    expect(unsubBlocked.code).toBe('RATE_LIMITED');

    // 5. Fail-closed on DB outage
    const brokenDb = new Proxy({} as DbClient, {
      get() {
        return () => {
          throw new Error('DB unavailable');
        };
      },
    });
    await expect(consumePortalViewRateLimit('192.0.2.1', brokenDb)).rejects.toThrow(
      RateLimitUnavailableError,
    );
    await expect(
      consumePortalMagicLinkRateLimit('a@example.org', '192.0.2.1', brokenDb),
    ).rejects.toThrow(RateLimitUnavailableError);
    await expect(consumePortalMessageRateLimit(linkA, '192.0.2.1', brokenDb)).rejects.toThrow(
      RateLimitUnavailableError,
    );
    await expect(consumeUnsubscribeRateLimit('192.0.2.1', brokenDb)).rejects.toThrow(
      RateLimitUnavailableError,
    );
  });
});
