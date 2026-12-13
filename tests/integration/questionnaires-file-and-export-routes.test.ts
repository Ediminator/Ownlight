import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

const mockCookiesStore = new Map<string, string>();
const mockHeadersStore = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesStore.get(name);
        return val ? { name, value: val } : undefined;
      },
      set: (name: string, value: string) => {
        mockCookiesStore.set(name, value);
      },
      delete: (name: string) => {
        mockCookiesStore.delete(name);
      },
    }),
  headers: () =>
    Promise.resolve({
      get: (name: string) => mockHeadersStore.get(name.toLowerCase()) ?? null,
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients } from '@/server/db/schema/clients';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { questionnaireFiles } from '@/server/db/schema/questionnaires';
import { auditEvents } from '@/server/db/schema/audit';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { createApiKey } from '@/server/auth/api-keys';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireAction,
  sendQuestionnaireAction,
} from '@/server/questionnaires/actions';
import { submitQuestionnaireAction } from '@/server/questionnaires/public-actions';
import { resetEphemeralTestQuestionnaireTokenKeyForTests } from '@/server/questionnaires/token';
import { POST as uploadPublicFileRoute } from '@/app/api/public/q/[token]/files/route';
import {
  GET as downloadPublicFileRoute,
  DELETE as deletePublicFileRoute,
} from '@/app/api/public/q/[token]/files/[fileId]/route';
import { GET as ownerDownloadFileRoute } from '@/app/api/questionnaires/[id]/files/[fileId]/route';
import { GET as ownerExportRoute } from '@/app/api/questionnaires/[id]/export/route';

function buildJpegWithExif(markerNote = 'GPS=48.1351,11.5820'): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0Payload = Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'ascii');
  const app0 = Buffer.concat([
    Buffer.from([0xff, 0xe0, 0x00, app0Payload.byteLength + 2]),
    app0Payload,
  ]);
  const app1Payload = Buffer.from(`Exif\0\0MM\0*\0\0\0\x08${markerNote}`, 'ascii');
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, 0x00, app1Payload.byteLength + 2]),
    app1Payload,
  ]);
  const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x11, 0x22]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sof0, sos, eoi]);
}

function buildValidPdf(sizeBytes = 128): Buffer {
  const prefix = Buffer.from('%PDF-1.7\n%Synthetic moodboard\n', 'ascii');
  const suffix = Buffer.from('\n%%EOF\n', 'ascii');
  const padLen = Math.max(0, sizeBytes - prefix.byteLength - suffix.byteLength);
  return Buffer.concat([prefix, Buffer.alloc(padLen, 0x20), suffix]);
}

function buildMultipartRequest(
  url: string,
  fieldId: string,
  fileBytes: Buffer,
  filename: string,
  mimeType: string,
  ip = '198.51.100.10',
): NextRequest {
  const formData = new FormData();
  formData.set('fieldId', fieldId);
  formData.set('file', new File([new Uint8Array(fileBytes)], filename, { type: mimeType }));

  return new NextRequest(url, {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: formData,
  });
}

describe('TASK-0081: Public File Routes & Owner Download/Export Routes Integration (AC-4, AC-5, AC-6)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let ownerSessionToken: string;
  let nonOwnerSessionToken: string;
  let ownerApiKey: string;
  let testClientId: string;
  let testProjectId: string;
  let tempStorageDir: string;

  const origEncKey = process.env.ENCRYPTION_KEY;
  const origStorageDir = process.env.QUESTIONNAIRES_STORAGE_DIR;
  const origTrustedProxy = process.env.TRUSTED_PROXY_COUNT;

  const uploadSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Paar-Namen',
        label_de: 'Namen des Brautpaares',
        required: true,
        maxLength: 150,
      },
      {
        id: 'moodboard_photos',
        type: 'file_upload',
        label_en: 'Inspiration Photos',
        label_de: 'Inspirationsfotos (€ / Übersicht)',
        required: false,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
        maxFiles: 2,
        maxFileSizeMb: 10,
      },
      {
        id: 'bulk_docs',
        type: 'file_upload',
        label_en: 'Venue Documents',
        label_de: 'Veranstaltungsdokumente',
        required: false,
        allowedMimeTypes: ['application/pdf'],
        maxFiles: 10,
        maxFileSizeMb: 10,
      },
    ],
  };

  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    process.env.TRUSTED_PROXY_COUNT = '1';
    resetEphemeralTestQuestionnaireTokenKeyForTests();

    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-q-routes-0081-'));
    process.env.QUESTIONNAIRES_STORAGE_DIR = tempStorageDir;

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    await seedDefaultPipelineStages(dbClient);

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Lichtstärke Fotografie Studio',
      default_locale: 'de',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      studio_email: 'studio@example.org',
    });

    const [insertedOwner] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Studio Owner',
        email: 'owner@example.org',
        role: 'owner',
        emailVerified: true,
      })
      .returning();
    if (!insertedOwner) throw new Error('Owner insert failed');
    ownerUser = insertedOwner;

    const ownerSession = await createSession(ownerUser.id, dbClient);
    ownerSessionToken = ownerSession.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const [insertedClientUser] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Client User',
        email: 'client-user@example.com',
        role: 'client',
        emailVerified: true,
      })
      .returning();
    if (!insertedClientUser) throw new Error('Non-owner insert failed');
    const clientSession = await createSession(insertedClientUser.id, dbClient);
    nonOwnerSessionToken = clientSession.token;

    const apiKeyResult = await createApiKey({
      userId: ownerUser.id,
      name: 'Wildcard Key',
      scopes: ['*'],
      client: dbClient,
    });
    ownerApiKey = apiKeyResult.apiKey;

    const [insertedClient] = await dbClient
      .insert(clients)
      .values({
        id: generateUuidV7(),
        kind: 'person',
        displayName: 'Bärbel & Jürgen Weiß',
        preferredLocale: 'de',
      })
      .returning();
    if (!insertedClient) throw new Error('Client insert failed');
    testClientId = insertedClient.id;

    const [bookedStage] = await dbClient
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.key, 'booked'))
      .limit(1);
    if (!bookedStage) throw new Error('Booked stage missing');

    const [insertedProject] = await dbClient
      .insert(projects)
      .values({
        id: generateUuidV7(),
        clientId: testClientId,
        stageId: bookedStage.id,
        title: 'Hochzeit Weiß — München',
        projectTypeKey: 'wedding',
      })
      .returning();
    if (!insertedProject) throw new Error('Project insert failed');
    testProjectId = insertedProject.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origEncKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = origEncKey;

    if (origStorageDir === undefined) delete process.env.QUESTIONNAIRES_STORAGE_DIR;
    else process.env.QUESTIONNAIRES_STORAGE_DIR = origStorageDir;

    if (origTrustedProxy === undefined) delete process.env.TRUSTED_PROXY_COUNT;
    else process.env.TRUSTED_PROXY_COUNT = origTrustedProxy;

    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  async function setupSentQuestionnaire() {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Hochzeits-Fragebogen Weiß (€2.500 Paket)',
        locale: 'de',
        schemaSnapshot: uploadSchema,
      },
      dbClient,
    );
    if (!created.success) throw new Error(created.error);

    const sent = await sendQuestionnaireAction(
      { questionnaireId: created.data.id, validityDays: 14 },
      dbClient,
    );
    if (!sent.success) throw new Error(sent.error);

    mockCookiesStore.clear();
    return { questionnaireId: created.data.id, token: sent.data.token };
  }

  it('AC-4: public upload strips EXIF GPS, enforces magic bytes, maxFiles, >10 MiB & 50 MiB total caps, verifies SHA-256 on download with attachment+nosniff headers, and deletes cleanly', async () => {
    const { questionnaireId, token } = await setupSentQuestionnaire();

    // 1. Valid JPEG with EXIF GPS
    const jpegWithExif = buildJpegWithExif('GPS=48.1351,11.5820');
    const uploadReq = buildMultipartRequest(
      `http://localhost:3000/api/public/q/${token}/files`,
      'moodboard_photos',
      jpegWithExif,
      '../../venue-photo.jpg',
      'image/jpeg',
    );
    const uploadRes = await uploadPublicFileRoute(uploadReq, {
      params: Promise.resolve({ token }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as {
      id: string;
      mimeType: string;
      exifStripped: boolean;
      byteSize: number;
      sha256: string;
      originalFilename: string;
    };
    expect(uploadBody.mimeType).toBe('image/jpeg');
    expect(uploadBody.exifStripped).toBe(true);
    expect(uploadBody.originalFilename).toBe('venue-photo.jpg');

    const [fileRow] = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.id, uploadBody.id))
      .limit(1);
    expect(fileRow?.exifStripped).toBe(true);

    // 2. Download via public route verifies SHA-256 and sets attachment + nosniff
    const downloadReq = new NextRequest(
      `http://localhost:3000/api/public/q/${token}/files/${uploadBody.id}`,
      { method: 'GET', headers: { 'x-forwarded-for': '198.51.100.10' } },
    );
    const downloadRes = await downloadPublicFileRoute(downloadReq, {
      params: Promise.resolve({ token, fileId: uploadBody.id }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-disposition')).toContain('attachment');
    expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(downloadRes.headers.get('cache-control')).toContain('no-store');
    expect(downloadRes.headers.get('x-robots-tag')).toContain('noindex');
    const downloadedBuf = Buffer.from(await downloadRes.arrayBuffer());
    expect(downloadedBuf.toString('ascii')).not.toContain('GPS=48.1351');

    // 3. Reject SVG disguised as JPEG (400)
    const svgRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        'evil.jpg',
        'image/jpeg',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(svgRes.status).toBe(400);

    // 4. Reject >10 MiB payload (413)
    const oversizedBuf = buildValidPdf(10 * 1024 * 1024 + 64);
    const oversizedRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        oversizedBuf,
        'huge.pdf',
        'application/pdf',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(oversizedRes.status).toBe(413);

    // 5. Enforce maxFiles (2) on moodboard_photos
    const secondValidRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildValidPdf(512),
        'second.pdf',
        'application/pdf',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(secondValidRes.status).toBe(201);

    const thirdExceedsCount = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildValidPdf(512),
        'third.pdf',
        'application/pdf',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(thirdExceedsCount.status).toBe(400);

    // 6. Enforce 50 MiB total questionnaire storage cap (413)
    // Upload 5 x 9.5 MiB PDFs to bulk_docs (total ~47.5 MiB) across distinct /24 subnets, then a 6th 5 MiB PDF exceeds 50 MiB
    const chunkPdf = buildValidPdf(9.5 * 1024 * 1024);
    for (let i = 0; i < 5; i++) {
      const res = await uploadPublicFileRoute(
        buildMultipartRequest(
          `http://localhost:3000/api/public/q/${token}/files`,
          'bulk_docs',
          chunkPdf,
          `doc-${String(i)}.pdf`,
          'application/pdf',
          `198.51.${String(110 + i)}.10`,
        ),
        {
          params: Promise.resolve({ token }),
          client: dbClient,
          storageDir: tempStorageDir,
        },
      );
      expect(res.status).toBe(201);
    }

    const over50Res = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'bulk_docs',
        buildValidPdf(5 * 1024 * 1024),
        'over50.pdf',
        'application/pdf',
        '198.51.120.10',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(over50Res.status).toBe(413);

    // 7. Delete uploaded file cleanly
    const deleteReq = new NextRequest(
      `http://localhost:3000/api/public/q/${token}/files/${uploadBody.id}`,
      { method: 'DELETE', headers: { 'x-forwarded-for': '198.51.100.10' } },
    );
    const deleteRes = await deletePublicFileRoute(deleteReq, {
      params: Promise.resolve({ token, fileId: uploadBody.id }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(deleteRes.status).toBe(200);

    const [deletedAudit] = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'questionnaire.file_deleted'))
      .limit(1);
    expect(deletedAudit?.metadata).toMatchObject({
      questionnaire_id: questionnaireId,
      file_id: uploadBody.id,
    });
  });

  it('AC-4 & AC-6: public upload rejects post-submit questionnaire with ALREADY_COMPLETED and enforces 10/min upload rate limit (429)', async () => {
    const { token } = await setupSentQuestionnaire();

    // Exhaust 10/min upload rate limit for 198.51.100.99
    for (let i = 0; i < 10; i++) {
      const res = await uploadPublicFileRoute(
        buildMultipartRequest(
          `http://localhost:3000/api/public/q/${token}/files`,
          'moodboard_photos',
          Buffer.from('not-valid'),
          'bad.bin',
          'application/octet-stream',
          '198.51.100.99',
        ),
        {
          params: Promise.resolve({ token }),
          client: dbClient,
          storageDir: tempStorageDir,
        },
      );
      expect(res.status).toBe(400);
    }

    const rateLimitedRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildValidPdf(),
        'valid.pdf',
        'application/pdf',
        '198.51.100.99',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(rateLimitedRes.status).toBe(429);

    // Submit questionnaire, then upload attempt must fail with ALREADY_COMPLETED
    const submitted = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Bärbel & Jürgen' },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(submitted.success).toBe(true);

    const postSubmitUpload = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildValidPdf(),
        'late.pdf',
        'application/pdf',
        '198.51.130.55',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(postSubmitUpload.status).toBe(409);
    const body = (await postSubmitUpload.json()) as { code: string };
    expect(body.code).toBe('ALREADY_COMPLETED');
  });

  it('AC-4 & AC-5: detects tampered storage files on download (500), prevents cross-questionnaire file IDOR, and validates export format query parameter', async () => {
    const { questionnaireId: q1Id, token: q1Token } = await setupSentQuestionnaire();
    const { questionnaireId: q2Id, token: q2Token } = await setupSentQuestionnaire();

    const uploadRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${q1Token}/files`,
        'moodboard_photos',
        buildValidPdf(256),
        'floorplan.pdf',
        'application/pdf',
        '198.51.140.10',
      ),
      {
        params: Promise.resolve({ token: q1Token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { id: string };

    // Cross-questionnaire IDOR via public token q2Token -> 403
    const crossPublicRes = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${q2Token}/files/${uploaded.id}`, {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.140.11' },
      }),
      {
        params: Promise.resolve({ token: q2Token, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(crossPublicRes.status).toBe(403);

    // Cross-questionnaire IDOR via owner route (/api/questionnaires/q2Id/files/uploaded.id) -> 404
    const ownerCookieHeader = `${SESSION_COOKIE_NAME}=${ownerSessionToken}`;
    const crossOwnerRes = await ownerDownloadFileRoute(
      new NextRequest(`http://localhost:3000/api/questionnaires/${q2Id}/files/${uploaded.id}`, {
        headers: { cookie: ownerCookieHeader },
      }),
      {
        params: Promise.resolve({ id: q2Id, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(crossOwnerRes.status).toBe(404);

    // Invalid export format -> 400
    const badFormatRes = await ownerExportRoute(
      new NextRequest(`http://localhost:3000/api/questionnaires/${q1Id}/export?format=html`, {
        headers: { cookie: ownerCookieHeader },
      }),
      { params: Promise.resolve({ id: q1Id }), client: dbClient },
    );
    expect(badFormatRes.status).toBe(400);

    // Tamper stored file on disk -> 500 TAMPERED_QUESTIONNAIRE_FILE
    const [fileRow] = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.id, uploaded.id))
      .limit(1);
    if (!fileRow) throw new Error('File row missing');

    const diskPath = path.resolve(tempStorageDir, fileRow.storageKey);
    const originalBytes = await fs.readFile(diskPath);
    const tampered = Buffer.from(originalBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await fs.writeFile(diskPath, tampered);

    const tamperedPublicRes = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${q1Token}/files/${uploaded.id}`, {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.140.12' },
      }),
      {
        params: Promise.resolve({ token: q1Token, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(tamperedPublicRes.status).toBe(500);

    const tamperedOwnerRes = await ownerDownloadFileRoute(
      new NextRequest(`http://localhost:3000/api/questionnaires/${q1Id}/files/${uploaded.id}`, {
        headers: { cookie: ownerCookieHeader },
      }),
      {
        params: Promise.resolve({ id: q1Id, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(tamperedOwnerRes.status).toBe(500);
  });

  it('AC-5: owner download & export routes enforce session-only requireOwnerSession (401 unauth, 403 Bearer/non-owner) and stream verified file + PDF/MD/JSON exports with ä/ö/ü/ß/€', async () => {
    const { questionnaireId, token } = await setupSentQuestionnaire();

    // Upload a file as client
    const uploadRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildJpegWithExif(),
        'saalplan.jpg',
        'image/jpeg',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { id: string };

    // Submit questionnaire with German umlauts + €
    const submitRes = await submitQuestionnaireAction(
      {
        token,
        answers: {
          couple_names: 'Bärbel & Jürgen Weiß — €2.500',
          moodboard_photos: [uploaded.id],
        },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(submitRes.success).toBe(true);

    // 1. Unauthenticated -> 401
    const unauthFileRes = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${uploaded.id}`,
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(unauthFileRes.status).toBe(401);

    const unauthExportRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=pdf`,
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(unauthExportRes.status).toBe(401);

    // 2. Bearer API key (even wildcard) -> 403
    const bearerFileRes = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${uploaded.id}`,
        {
          headers: { authorization: `Bearer ${ownerApiKey}` },
        },
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(bearerFileRes.status).toBe(403);

    const bearerExportRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=json`,
        {
          headers: { authorization: `Bearer ${ownerApiKey}` },
        },
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(bearerExportRes.status).toBe(403);

    // 3. Non-owner web session -> 403
    const clientRoleExportRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=md`,
        {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${nonOwnerSessionToken}` },
        },
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(clientRoleExportRes.status).toBe(403);

    // 4. Valid owner web session: file download + PDF/MD/JSON exports succeed with Cache-Control: no-store
    const ownerCookieHeader = `${SESSION_COOKIE_NAME}=${ownerSessionToken}`;

    const okFileRes = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${uploaded.id}`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(okFileRes.status).toBe(200);
    expect(okFileRes.headers.get('cache-control')).toContain('no-store');
    expect(okFileRes.headers.get('content-disposition')).toContain('attachment');
    expect(okFileRes.headers.get('x-content-type-options')).toBe('nosniff');

    const okPdfRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=pdf`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(okPdfRes.status).toBe(200);
    expect(okPdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(okPdfRes.headers.get('cache-control')).toContain('no-store');
    expect(okPdfRes.headers.get('x-content-type-options')).toBe('nosniff');
    const pdfBytes = Buffer.from(await okPdfRes.arrayBuffer());
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const okMdRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=md`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(okMdRes.status).toBe(200);
    expect(okMdRes.headers.get('cache-control')).toContain('no-store');
    const mdText = await okMdRes.text();
    expect(mdText).toContain('Bärbel & Jürgen Weiß — €2.500');
    expect(mdText).toContain('saalplan.jpg');

    const okJsonRes = await ownerExportRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/export?format=json`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      { params: Promise.resolve({ id: questionnaireId }), client: dbClient },
    );
    expect(okJsonRes.status).toBe(200);
    expect(okJsonRes.headers.get('cache-control')).toContain('no-store');
    const jsonBody = (await okJsonRes.json()) as Record<string, unknown>;
    expect(jsonBody.schemaVersion).toBe(1);
    expect(JSON.stringify(jsonBody)).toContain('Bärbel & Jürgen Weiß — €2.500');
  });

  it('AC-4, AC-5 & AC-6: handles malformed multipart, missing fields, invalid UUIDs, nonexistent resources, missing storage objects, and non-owner file downloads', async () => {
    const { questionnaireId, token } = await setupSentQuestionnaire();
    const ownerCookieHeader = `${SESSION_COOKIE_NAME}=${ownerSessionToken}`;

    // Malformed multipart body -> 400
    const badMultipartReq = new NextRequest(`http://localhost:3000/api/public/q/${token}/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.150.10' },
      body: '{}',
    });
    const badMultipartRes = await uploadPublicFileRoute(badMultipartReq, {
      params: Promise.resolve({ token }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(badMultipartRes.status).toBe(400);

    // Missing fieldId -> 400
    const missingFieldFd = new FormData();
    missingFieldFd.set(
      'file',
      new File([new Uint8Array(buildValidPdf())], 'a.pdf', { type: 'application/pdf' }),
    );
    const missingFieldRes = await uploadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.150.10' },
        body: missingFieldFd,
      }),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingFieldRes.status).toBe(400);

    // Missing file part -> 400
    const missingFileFd = new FormData();
    missingFileFd.set('fieldId', 'moodboard_photos');
    const missingFileRes = await uploadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.150.10' },
        body: missingFileFd,
      }),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingFileRes.status).toBe(400);

    // Invalid target fieldId (short_text instead of file_upload) -> 400
    const wrongFieldRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'couple_names',
        buildValidPdf(),
        'a.pdf',
        'application/pdf',
        '198.51.150.10',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(wrongFieldRes.status).toBe(400);

    // Empty file -> 400
    const emptyFileRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        Buffer.alloc(0),
        'empty.pdf',
        'application/pdf',
        '198.51.150.10',
      ),
      {
        params: Promise.resolve({ token }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(emptyFileRes.status).toBe(400);

    // Invalid UUIDs on public GET/DELETE and owner routes -> 400
    const badPublicGet = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/not-a-uuid`, {
        headers: { 'x-forwarded-for': '198.51.150.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: 'not-a-uuid' }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(badPublicGet.status).toBe(400);

    const badPublicDel = await deletePublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/not-a-uuid`, {
        method: 'DELETE',
        headers: { 'x-forwarded-for': '198.51.150.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: 'not-a-uuid' }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(badPublicDel.status).toBe(400);

    const badOwnerFile = await ownerDownloadFileRoute(
      new NextRequest('http://localhost:3000/api/questionnaires/not-a-uuid/files/not-a-uuid', {
        headers: { cookie: ownerCookieHeader },
      }),
      {
        params: Promise.resolve({ id: 'not-a-uuid', fileId: 'not-a-uuid' }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(badOwnerFile.status).toBe(400);

    const badOwnerExport = await ownerExportRoute(
      new NextRequest('http://localhost:3000/api/questionnaires/not-a-uuid/export', {
        headers: { cookie: ownerCookieHeader },
      }),
      { params: Promise.resolve({ id: 'not-a-uuid' }), client: dbClient },
    );
    expect(badOwnerExport.status).toBe(400);

    // Nonexistent UUIDs on public & owner routes -> 404
    const missingUuid = generateUuidV7();
    const missingPublicGet = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${missingUuid}`, {
        headers: { 'x-forwarded-for': '198.51.150.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: missingUuid }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingPublicGet.status).toBe(404);

    const missingPublicDel = await deletePublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${missingUuid}`, {
        method: 'DELETE',
        headers: { 'x-forwarded-for': '198.51.150.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: missingUuid }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingPublicDel.status).toBe(404);

    const missingOwnerFile = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${missingUuid}`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: missingUuid }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingOwnerFile.status).toBe(404);

    const missingOwnerExport = await ownerExportRoute(
      new NextRequest(`http://localhost:3000/api/questionnaires/${missingUuid}/export`, {
        headers: { cookie: ownerCookieHeader },
      }),
      { params: Promise.resolve({ id: missingUuid }), client: dbClient },
    );
    expect(missingOwnerExport.status).toBe(404);

    // Upload a file then delete its underlying disk object -> 404 on both public and owner GET
    const uploadRes = await uploadPublicFileRoute(
      buildMultipartRequest(
        `http://localhost:3000/api/public/q/${token}/files`,
        'moodboard_photos',
        buildValidPdf(256),
        'missing-blob.pdf',
        'application/pdf',
        '198.51.150.10',
      ),
      { params: Promise.resolve({ token }), client: dbClient, storageDir: tempStorageDir },
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { id: string };
    const [fileRow] = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.id, uploaded.id))
      .limit(1);
    if (!fileRow) throw new Error('File row missing');
    await fs.unlink(path.resolve(tempStorageDir, fileRow.storageKey));

    const missingBlobPublic = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${uploaded.id}`, {
        headers: { 'x-forwarded-for': '198.51.150.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingBlobPublic.status).toBe(404);

    const missingBlobOwner = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${uploaded.id}`,
        {
          headers: { cookie: ownerCookieHeader },
        },
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(missingBlobOwner.status).toBe(404);

    // Non-owner session on owner file download -> 403
    const clientFileRes = await ownerDownloadFileRoute(
      new NextRequest(
        `http://localhost:3000/api/questionnaires/${questionnaireId}/files/${uploaded.id}`,
        {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${nonOwnerSessionToken}` },
        },
      ),
      {
        params: Promise.resolve({ id: questionnaireId, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(clientFileRes.status).toBe(403);

    // Exhaust general rate limit on public download/delete -> 429
    for (let i = 0; i < 30; i++) {
      await downloadPublicFileRoute(
        new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${uploaded.id}`, {
          headers: { 'x-forwarded-for': '198.51.160.10' },
        }),
        {
          params: Promise.resolve({ token, fileId: uploaded.id }),
          client: dbClient,
          storageDir: tempStorageDir,
        },
      );
    }
    const rateLimitedGet = await downloadPublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${uploaded.id}`, {
        headers: { 'x-forwarded-for': '198.51.160.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(rateLimitedGet.status).toBe(429);

    const rateLimitedDel = await deletePublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${uploaded.id}`, {
        method: 'DELETE',
        headers: { 'x-forwarded-for': '198.51.160.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(rateLimitedDel.status).toBe(429);

    // Unknown token on public download/delete -> 404
    const unknownGet = await downloadPublicFileRoute(
      new NextRequest(
        `http://localhost:3000/api/public/q/dummy-unknown-token/files/${uploaded.id}`,
        {
          headers: { 'x-forwarded-for': '198.51.161.10' },
        },
      ),
      {
        params: Promise.resolve({ token: 'dummy-unknown-token', fileId: uploaded.id }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(unknownGet.status).toBe(404);
  });

  it('I1-S01 (AC-4 & AC-6): rejects >11 MiB Content-Length, oversized chunked streams, 429 rate-limited requests, and invalid tokens BEFORE buffering/parsing formData, and never double-counts rate limits', async () => {
    const { token } = await setupSentQuestionnaire();

    // 1. Verify 10 consecutive valid uploads succeed without double-counting rate-limit tokens; 11th returns 429
    for (let i = 0; i < 10; i++) {
      const res = await uploadPublicFileRoute(
        buildMultipartRequest(
          `http://localhost:3000/api/public/q/${token}/files`,
          'bulk_docs',
          buildValidPdf(128),
          `ok-${String(i)}.pdf`,
          'application/pdf',
          '198.51.170.10',
        ),
        { params: Promise.resolve({ token }), client: dbClient, storageDir: tempStorageDir },
      );
      expect(res.status).toBe(201);
    }

    // Spy stream on 11th (rate-limited) request: body must NEVER be read and formData() never called
    let streamReadWhenRateLimited = false;
    const rateLimitedStream = new ReadableStream<Uint8Array>(
      {
        pull() {
          streamReadWhenRateLimited = true;
          return undefined;
        },
      },
      { highWaterMark: 0 },
    );
    const rateLimitedReq = new NextRequest(`http://localhost:3000/api/public/q/${token}/files`, {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=----TestBoundary',
        'x-forwarded-for': '198.51.170.10',
      },
      body: rateLimitedStream,
      duplex: 'half',
    });
    const formDataSpyRate = vi.spyOn(rateLimitedReq, 'formData');
    const rateLimitedRes = await uploadPublicFileRoute(rateLimitedReq, {
      params: Promise.resolve({ token }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(rateLimitedRes.status).toBe(429);
    expect(streamReadWhenRateLimited).toBe(false);
    expect(formDataSpyRate).not.toHaveBeenCalled();

    // 2. Oversized Content-Length (50 MiB) must be rejected with 413 WITHOUT reading request body
    let streamReadOnContentLength = false;
    const oversizedHeaderStream = new ReadableStream<Uint8Array>(
      {
        pull() {
          streamReadOnContentLength = true;
          return undefined;
        },
      },
      { highWaterMark: 0 },
    );
    const oversizedHeaderReq = new NextRequest(
      `http://localhost:3000/api/public/q/${token}/files`,
      {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
          'content-length': String(50 * 1024 * 1024),
          'x-forwarded-for': '198.51.171.10',
        },
        body: oversizedHeaderStream,
        duplex: 'half',
      },
    );
    const formDataSpyLen = vi.spyOn(oversizedHeaderReq, 'formData');
    const oversizedHeaderRes = await uploadPublicFileRoute(oversizedHeaderReq, {
      params: Promise.resolve({ token }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(oversizedHeaderRes.status).toBe(413);
    expect(streamReadOnContentLength).toBe(false);
    expect(formDataSpyLen).not.toHaveBeenCalled();

    // 3. Chunked stream without Content-Length exceeding 11 MiB cancels early and returns 413 without reading remaining chunks
    let chunksPulled = 0;
    let streamCancelled = false;
    const chunkedOversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled <= 10) {
          controller.enqueue(new Uint8Array(4 * 1024 * 1024)); // 4 MiB per chunk -> exceeds 11 MiB on 3rd chunk
        } else {
          controller.close();
        }
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const chunkedOversizedReq = new NextRequest(
      `http://localhost:3000/api/public/q/${token}/files`,
      {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
          'x-forwarded-for': '198.51.172.10',
        },
        body: chunkedOversizedStream,
        duplex: 'half',
      },
    );
    const chunkedOversizedRes = await uploadPublicFileRoute(chunkedOversizedReq, {
      params: Promise.resolve({ token }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(chunkedOversizedRes.status).toBe(413);
    expect(chunksPulled).toBeLessThanOrEqual(4);
    expect(streamCancelled).toBe(true);

    // 4. Unknown token rejects with 404 BEFORE reading request stream
    let streamReadOnBadToken = false;
    const badTokenStream = new ReadableStream<Uint8Array>(
      {
        pull() {
          streamReadOnBadToken = true;
          return undefined;
        },
      },
      { highWaterMark: 0 },
    );
    const badTokenReq = new NextRequest(
      'http://localhost:3000/api/public/q/dummy-invalid-token/files',
      {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
          'x-forwarded-for': '198.51.173.10',
        },
        body: badTokenStream,
        duplex: 'half',
      },
    );
    const formDataSpyToken = vi.spyOn(badTokenReq, 'formData');
    const badTokenRes = await uploadPublicFileRoute(badTokenReq, {
      params: Promise.resolve({ token: 'dummy-invalid-token' }),
      client: dbClient,
      storageDir: tempStorageDir,
    });
    expect(badTokenRes.status).toBe(404);
    expect(streamReadOnBadToken).toBe(false);
    expect(formDataSpyToken).not.toHaveBeenCalled();
  });

  it('I1-S02, I1-V01 & I1-S03 (AC-4): parallel uploads cannot exceed maxFiles or 50 MiB quota, and upload/delete reject locked completed questionnaires', async () => {
    const { questionnaireId, token } = await setupSentQuestionnaire();

    // 1. Fire 4 parallel uploads against moodboard_photos (maxFiles: 2)
    const parallelCountResults = await Promise.all(
      [0, 1, 2, 3].map((idx) =>
        uploadPublicFileRoute(
          buildMultipartRequest(
            `http://localhost:3000/api/public/q/${token}/files`,
            'moodboard_photos',
            buildValidPdf(512),
            `parallel-${String(idx)}.pdf`,
            'application/pdf',
            `198.51.${String(180 + idx)}.10`,
          ),
          { params: Promise.resolve({ token }), client: dbClient, storageDir: tempStorageDir },
        ),
      ),
    );
    const succeededCount = parallelCountResults.filter((r) => r.status === 201).length;
    const rejectedCount = parallelCountResults.filter((r) => r.status === 400).length;
    expect(succeededCount).toBe(2);
    expect(rejectedCount).toBe(2);

    const moodboardRows = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, questionnaireId));
    expect(moodboardRows.filter((f) => f.fieldId === 'moodboard_photos')).toHaveLength(2);

    // 2. Seed 42 MiB across bulk_docs, then fire 3 parallel 9 MiB uploads against 50 MiB aggregate cap
    const seedPdf = buildValidPdf(8.4 * 1024 * 1024);
    for (let i = 0; i < 5; i++) {
      const res = await uploadPublicFileRoute(
        buildMultipartRequest(
          `http://localhost:3000/api/public/q/${token}/files`,
          'bulk_docs',
          seedPdf,
          `seed-${String(i)}.pdf`,
          'application/pdf',
          `198.51.${String(190 + i)}.10`,
        ),
        { params: Promise.resolve({ token }), client: dbClient, storageDir: tempStorageDir },
      );
      expect(res.status).toBe(201);
    }

    const parallelQuotaResults = await Promise.all(
      [0, 1, 2].map((idx) =>
        uploadPublicFileRoute(
          buildMultipartRequest(
            `http://localhost:3000/api/public/q/${token}/files`,
            'bulk_docs',
            buildValidPdf(7.5 * 1024 * 1024),
            `race-${String(idx)}.pdf`,
            'application/pdf',
            `198.51.${String(200 + idx)}.10`,
          ),
          { params: Promise.resolve({ token }), client: dbClient, storageDir: tempStorageDir },
        ),
      ),
    );
    expect(parallelQuotaResults.filter((r) => r.status === 201)).toHaveLength(1);
    expect(parallelQuotaResults.filter((r) => r.status === 413)).toHaveLength(2);

    const allFilesAfterRace = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, questionnaireId));
    const totalStoredBytes = allFilesAfterRace.reduce((acc, f) => acc + f.byteSize, 0);
    expect(totalStoredBytes).toBeLessThanOrEqual(50 * 1024 * 1024);

    // 3. Submit questionnaire, then verify DELETE is rejected with 409 ALREADY_COMPLETED and leaves file intact
    const uploadedId = allFilesAfterRace[0]?.id;
    if (!uploadedId) throw new Error('Expected uploaded file');

    const submitted = await submitQuestionnaireAction(
      {
        token,
        answers: { couple_names: 'Bärbel & Jürgen' },
        expectedRevision: 0,
      },
      dbClient,
    );
    expect(submitted.success).toBe(true);

    const postSubmitDeleteRes = await deletePublicFileRoute(
      new NextRequest(`http://localhost:3000/api/public/q/${token}/files/${uploadedId}`, {
        method: 'DELETE',
        headers: { 'x-forwarded-for': '198.51.210.10' },
      }),
      {
        params: Promise.resolve({ token, fileId: uploadedId }),
        client: dbClient,
        storageDir: tempStorageDir,
      },
    );
    expect(postSubmitDeleteRes.status).toBe(409);
    const delBody = (await postSubmitDeleteRes.json()) as { code: string };
    expect(delBody.code).toBe('ALREADY_COMPLETED');

    const [stillExists] = await dbClient
      .select()
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.id, uploadedId))
      .limit(1);
    expect(stillExists).toBeDefined();
  });
});
