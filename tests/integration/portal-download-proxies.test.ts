import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { and, eq } from 'drizzle-orm';

const mockHeadersMap = new Map<string, string>();
const mockCookiesMap = new Map<string, string>();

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
      set: (name: string, value: string) => {
        mockCookiesMap.set(name, value);
      },
      delete: (name: string) => {
        mockCookiesMap.delete(name);
      },
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { contracts } from '@/server/db/schema/contracts';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { portalLinks, portalSessions, unsubscribeTokens } from '@/server/db/schema/portal';
import { consentRecords } from '@/server/db/schema/consents';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { generateUuidV7 } from '@/lib/id';
import { hashPortalToken } from '@/server/portal/token';
import { PORTAL_STANDARD_COOKIE_NAME } from '@/server/portal/service-auth';
import { buildContractPdfStorageKey } from '@/server/contracts/storage';
import { getUnsubscribeConfirmationInfo } from '@/server/portal/unsubscribe';
import { confirmUnsubscribeAction } from '@/server/portal/unsubscribe-actions';
import {
  MAX_PORTAL_MULTIPART_REQUEST_BYTES,
  verifyPortalCookieMutationOrigin,
} from '@/server/portal/proxy-handlers';
import { GET as getTokenContractPdf } from '@/app/api/public/portal/[token]/contracts/[contractId]/pdf/route';
import { GET as getSessionContractPdf } from '@/app/api/portal/session/contracts/[contractId]/pdf/route';
import { POST as postTokenQuestionnaireFile } from '@/app/api/public/portal/[token]/questionnaires/[questionnaireId]/files/route';
import {
  GET as getTokenQuestionnaireFile,
  DELETE as deleteTokenQuestionnaireFile,
} from '@/app/api/public/portal/[token]/questionnaires/[questionnaireId]/files/[fileId]/route';
import { POST as postSessionQuestionnaireFile } from '@/app/api/portal/session/questionnaires/[questionnaireId]/files/route';
import {
  GET as getSessionQuestionnaireFile,
  DELETE as deleteSessionQuestionnaireFile,
} from '@/app/api/portal/session/questionnaires/[questionnaireId]/files/[fileId]/route';

function sha256Hex(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex');
}

const PNG_1X1_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const PORTAL_TOKEN_A = 'portal-tok-project-a-0001';
const PORTAL_TOKEN_B = 'portal-tok-project-b-0002';
const SESSION_TOKEN_A = 'portal-sess-project-a-0001';
const UNSUBSCRIBE_TOKEN = 'unsubscribe-tok-contact-a-0001';

interface SeededFixture {
  clientAId: string;
  contactAId: string;
  projectAId: string;
  portalLinkAId: string;
  signedContractAId: string;
  draftContractAId: string;
  questionnaireA1Id: string;
  questionnaireA2Id: string;
  clientBId: string;
  projectBId: string;
  portalLinkBId: string;
  signedContractBId: string;
  questionnaireBId: string;
}

async function seedFixture(dbClient: DbClient, storageDir: string): Promise<SeededFixture> {
  const now = new Date();
  await seedDefaultPipelineStages(dbClient);
  const [stage] = await dbClient.select().from(pipelineStages).limit(1);
  if (!stage) throw new Error('Expected pipeline stage');

  await dbClient.insert(studioSettings).values({
    id: generateUuidV7(),
    studio_name: 'Lichtwerk Studio',
    studio_email: 'studio@example.org',
    default_locale: 'en',
    timezone: 'Europe/Berlin',
    currency: 'EUR',
  });

  const clientAId = generateUuidV7();
  const contactAId = generateUuidV7();
  const projectAId = generateUuidV7();
  const portalLinkAId = generateUuidV7();
  const signedContractAId = generateUuidV7();
  const draftContractAId = generateUuidV7();
  const questionnaireA1Id = generateUuidV7();
  const questionnaireA2Id = generateUuidV7();

  const clientBId = generateUuidV7();
  const contactBId = generateUuidV7();
  const projectBId = generateUuidV7();
  const portalLinkBId = generateUuidV7();
  const signedContractBId = generateUuidV7();
  const questionnaireBId = generateUuidV7();

  await dbClient.insert(clients).values([
    {
      id: clientAId,
      kind: 'person',
      displayName: 'Clara Berger',
      preferredLocale: 'en',
    },
    {
      id: clientBId,
      kind: 'person',
      displayName: 'Lukas Weber',
      preferredLocale: 'de',
    },
  ]);

  await dbClient.insert(clientContacts).values([
    {
      id: contactAId,
      clientId: clientAId,
      givenName: 'Clara',
      familyName: 'Berger',
      email: 'clara@example.org',
      emailNormalized: 'clara@example.org',
      isPrimary: true,
    },
    {
      id: contactBId,
      clientId: clientBId,
      givenName: 'Lukas',
      familyName: 'Weber',
      email: 'lukas@example.org',
      emailNormalized: 'lukas@example.org',
      isPrimary: true,
    },
  ]);

  await dbClient.insert(projects).values([
    {
      id: projectAId,
      clientId: clientAId,
      stageId: stage.id,
      title: 'Project A Wedding',
      projectTypeKey: 'wedding',
      currency: 'EUR',
    },
    {
      id: projectBId,
      clientId: clientBId,
      stageId: stage.id,
      title: 'Project B Portrait',
      projectTypeKey: 'portrait',
      currency: 'EUR',
    },
  ]);

  await dbClient.insert(portalLinks).values([
    {
      id: portalLinkAId,
      projectId: projectAId,
      clientId: clientAId,
      isEnabled: true,
      magicLinkEnabled: true,
      tokenHash: hashPortalToken(PORTAL_TOKEN_A),
      expiresAt: new Date('2099-01-01T00:00:00Z'),
    },
    {
      id: portalLinkBId,
      projectId: projectBId,
      clientId: clientBId,
      isEnabled: true,
      magicLinkEnabled: true,
      tokenHash: hashPortalToken(PORTAL_TOKEN_B),
      expiresAt: new Date('2099-01-01T00:00:00Z'),
    },
  ]);

  await dbClient.insert(portalSessions).values({
    id: generateUuidV7(),
    portalLinkId: portalLinkAId,
    projectId: projectAId,
    clientId: clientAId,
    contactId: contactAId,
    sessionTokenHash: hashPortalToken(SESSION_TOKEN_A),
    expiresAt: new Date('2099-01-01T00:00:00Z'),
    maxExpiresAt: new Date('2099-01-01T00:00:00Z'),
  });

  // Persist sealed PDFs on disk for signed contracts A and B
  const pdfA = Buffer.from('%PDF-1.4\n%Contract A Signed PDF\n%%EOF\n', 'utf8');
  const keyA = buildContractPdfStorageKey('CTR-A-001', now, signedContractAId);
  const absKeyA = path.join(storageDir, keyA);
  await fsp.mkdir(path.dirname(absKeyA), { recursive: true });
  await fsp.writeFile(absKeyA, pdfA);

  const pdfB = Buffer.from('%PDF-1.4\n%Contract B Signed PDF\n%%EOF\n', 'utf8');
  const keyB = buildContractPdfStorageKey('CTR-B-001', now, signedContractBId);
  const absKeyB = path.join(storageDir, keyB);
  await fsp.mkdir(path.dirname(absKeyB), { recursive: true });
  await fsp.writeFile(absKeyB, pdfB);

  await dbClient.insert(contracts).values([
    {
      id: signedContractAId,
      projectId: projectAId,
      clientId: clientAId,
      contractNumber: 'CTR-A-001',
      title: 'Contract A',
      locale: 'en',
      status: 'signed',
      renderedBody: 'Contract A clauses',
      mergeValuesSnapshot: {},
      canonicalBodySha256: sha256Hex('Contract A clauses'),
      tokenHash: sha256Hex('standalone-ctr-a'),
      clientSignedAt: now,
      clientSignerName: 'Clara Berger',
      clientSignerEmail: 'clara@example.org',
      clientSignatureType: 'typed',
      studioSignedAt: now,
      studioSignerName: 'Elena Studio',
      studioSignerTitle: 'Owner',
      pdfStorageKey: keyA,
      pdfSha256: sha256Hex(pdfA),
      pdfByteSize: pdfA.byteLength,
      pdfGeneratedAt: now,
    },
    {
      id: draftContractAId,
      projectId: projectAId,
      clientId: clientAId,
      contractNumber: 'CTR-A-002',
      title: 'Contract A Sent Unsigned',
      locale: 'en',
      status: 'sent',
      renderedBody: 'Unsigned contract clauses',
      mergeValuesSnapshot: {},
      canonicalBodySha256: sha256Hex('Unsigned contract clauses'),
      tokenHash: sha256Hex('standalone-ctr-a2'),
    },
    {
      id: signedContractBId,
      projectId: projectBId,
      clientId: clientBId,
      contractNumber: 'CTR-B-001',
      title: 'Contract B',
      locale: 'de',
      status: 'signed',
      renderedBody: 'Contract B clauses',
      mergeValuesSnapshot: {},
      canonicalBodySha256: sha256Hex('Contract B clauses'),
      tokenHash: sha256Hex('standalone-ctr-b'),
      clientSignedAt: now,
      clientSignerName: 'Lukas Weber',
      clientSignerEmail: 'lukas@example.org',
      clientSignatureType: 'typed',
      studioSignedAt: now,
      studioSignerName: 'Elena Studio',
      studioSignerTitle: 'Owner',
      pdfStorageKey: keyB,
      pdfSha256: sha256Hex(pdfB),
      pdfByteSize: pdfB.byteLength,
      pdfGeneratedAt: now,
    },
  ]);

  const qSchema = {
    version: 1 as const,
    fields: [
      {
        id: 'ref_image',
        type: 'file_upload' as const,
        label_en: 'Reference Image',
        label_de: 'Referenzbild',
        required: false,
        allowedMimeTypes: ['image/png', 'image/jpeg'] as ('image/png' | 'image/jpeg')[],
        maxFiles: 3,
        maxFileSizeMb: 5,
      },
    ],
  };

  await dbClient.insert(questionnaires).values([
    {
      id: questionnaireA1Id,
      projectId: projectAId,
      clientId: clientAId,
      title: 'Questionnaire A1',
      locale: 'en',
      status: 'sent',
      schemaSnapshot: qSchema,
      schemaSha256: sha256Hex(JSON.stringify(qSchema)),
      tokenHash: sha256Hex('standalone-q-a1'),
    },
    {
      id: questionnaireA2Id,
      projectId: projectAId,
      clientId: clientAId,
      title: 'Questionnaire A2',
      locale: 'en',
      status: 'sent',
      schemaSnapshot: qSchema,
      schemaSha256: sha256Hex(JSON.stringify(qSchema)),
      tokenHash: sha256Hex('standalone-q-a2'),
    },
    {
      id: questionnaireBId,
      projectId: projectBId,
      clientId: clientBId,
      title: 'Questionnaire B',
      locale: 'de',
      status: 'sent',
      schemaSnapshot: qSchema,
      schemaSha256: sha256Hex(JSON.stringify(qSchema)),
      tokenHash: sha256Hex('standalone-q-b'),
    },
  ]);

  await dbClient.insert(questionnaireResponses).values([
    {
      id: generateUuidV7(),
      questionnaireId: questionnaireA1Id,
      draftAnswers: {},
      draftRevision: 0,
    },
    {
      id: generateUuidV7(),
      questionnaireId: questionnaireA2Id,
      draftAnswers: {},
      draftRevision: 0,
    },
    {
      id: generateUuidV7(),
      questionnaireId: questionnaireBId,
      draftAnswers: {},
      draftRevision: 0,
    },
  ]);

  await dbClient.insert(unsubscribeTokens).values({
    id: generateUuidV7(),
    contactId: contactAId,
    clientId: clientAId,
    tokenHash: hashPortalToken(UNSUBSCRIBE_TOKEN),
  });

  await dbClient.insert(consentRecords).values({
    id: generateUuidV7(),
    contactId: contactAId,
    purpose: 'marketing',
    status: 'granted',
    effectiveOn: '2026-01-01',
    method: 'email',
    recordedByActorType: 'owner',
    createdAt: now,
  });

  return {
    clientAId,
    contactAId,
    projectAId,
    portalLinkAId,
    signedContractAId,
    draftContractAId,
    questionnaireA1Id,
    questionnaireA2Id,
    clientBId,
    projectBId,
    portalLinkBId,
    signedContractBId,
    questionnaireBId,
  };
}

function buildUploadRequest(
  url: string,
  fieldId: string,
  fileBytes: Buffer,
  filename: string,
  headersObj: Record<string, string> = {},
): NextRequest {
  const formData = new FormData();
  formData.append('fieldId', fieldId);
  formData.append('file', new File([new Uint8Array(fileBytes)], filename, { type: 'image/png' }));
  return new NextRequest(url, {
    method: 'POST',
    body: formData,
    headers: {
      'x-forwarded-for': '192.0.2.50',
      ...headersObj,
    },
  });
}

describe('TASK-0114: Portal Download/Upload Proxy Routes & /u/[token] Integration', () => {
  let dbInstance: TestDatabaseInstance;
  let dbClient: DbClient;
  let storageDir: string;
  let fixture: SeededFixture;

  beforeEach(async () => {
    mockHeadersMap.clear();
    mockCookiesMap.clear();
    dbInstance = await createIsolatedTestDatabase();
    dbClient = dbInstance.db as unknown as DbClient;
    storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ownlight-portal-proxies-'));
    fixture = await seedFixture(dbClient, storageDir);
  });

  afterEach(async () => {
    await dbInstance.destroy();
    await fsp.rm(storageDir, { recursive: true, force: true });
  });

  it('AC-1: streams signed contract PDFs via both token and cookie session with strict security headers and rejects unsigned contracts', async () => {
    const tokenReq = new NextRequest(
      `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractAId}/pdf`,
      { headers: { 'x-forwarded-for': '192.0.2.10' } },
    );
    const tokenRes = await getTokenContractPdf(tokenReq, {
      params: Promise.resolve({
        token: PORTAL_TOKEN_A,
        contractId: fixture.signedContractAId,
      }),
      client: dbClient,
      storageDir,
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get('content-type')).toBe('application/pdf');
    expect(tokenRes.headers.get('content-disposition')).toContain('attachment');
    expect(tokenRes.headers.get('content-disposition')).toContain('CTR-A-001-signed.pdf');
    expect(tokenRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(tokenRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(tokenRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(tokenRes.headers.get('referrer-policy')).toBe('no-referrer');
    const tokenBuf = Buffer.from(await tokenRes.arrayBuffer());
    expect(tokenBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const sessionReq = new NextRequest(
      `http://localhost:3000/api/portal/session/contracts/${fixture.signedContractAId}/pdf`,
      {
        headers: {
          'x-forwarded-for': '192.0.2.11',
          cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
        },
      },
    );
    const sessionRes = await getSessionContractPdf(sessionReq, {
      params: Promise.resolve({ contractId: fixture.signedContractAId }),
      client: dbClient,
      storageDir,
    });
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.headers.get('content-disposition')).toContain('attachment');
    expect(sessionRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(sessionRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    const unsignedRes = await getTokenContractPdf(tokenReq, {
      params: Promise.resolve({
        token: PORTAL_TOKEN_A,
        contractId: fixture.draftContractAId,
      }),
      client: dbClient,
      storageDir,
    });
    expect(unsignedRes.status).toBe(404);
  });

  it('AC-1 & AC-3: handles questionnaire file upload, download, and delete across token & cookie session, enforcing CSRF Origin check and cross-project/cross-questionnaire IDOR denial', async () => {
    // 1. Token upload -> download -> delete
    const uploadReq = buildUploadRequest(
      `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
      'ref_image',
      PNG_1X1_BYTES,
      'moodboard.png',
    );
    const uploadRes = await postTokenQuestionnaireFile(uploadReq, {
      params: Promise.resolve({
        token: PORTAL_TOKEN_A,
        questionnaireId: fixture.questionnaireA1Id,
      }),
      client: dbClient,
      storageDir,
    });
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(uploadRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(uploadRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    const uploaded = (await uploadRes.json()) as { id: string; exifStripped: boolean };
    expect(uploaded.id).toMatch(/^[0-9a-f-]{36}$/i);

    // Cross-questionnaire IDOR within same project (A1 file requested via A2) -> 404
    const crossQRes = await getTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA2Id}/files/${uploaded.id}`,
        { headers: { 'x-forwarded-for': '192.0.2.50' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA2Id,
          fileId: uploaded.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(crossQRes.status).toBe(404);

    // Cross-project IDOR: Project B token requesting Project A file -> 403
    const crossProjectFileRes = await getTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_B}/questionnaires/${fixture.questionnaireA1Id}/files/${uploaded.id}`,
        { headers: { 'x-forwarded-for': '192.0.2.51' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_B,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: uploaded.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(crossProjectFileRes.status).toBe(403);

    // Valid token download
    const downloadRes = await getTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files/${uploaded.id}`,
        { headers: { 'x-forwarded-for': '192.0.2.50' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: uploaded.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-disposition')).toContain('attachment');
    expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(downloadRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(downloadRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(downloadRes.headers.get('referrer-policy')).toBe('no-referrer');

    // Cookie-session CSRF fail-closed checks (missing Origin/Referer -> 403, evil Origin -> 403)
    const missingOriginUpload = buildUploadRequest(
      `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files`,
      'ref_image',
      PNG_1X1_BYTES,
      'csrf.png',
      {
        cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
      },
    );
    const missingOriginRes = await postSessionQuestionnaireFile(missingOriginUpload, {
      params: Promise.resolve({ questionnaireId: fixture.questionnaireA1Id }),
      client: dbClient,
      storageDir,
    });
    expect(missingOriginRes.status).toBe(403);

    const evilOriginUpload = buildUploadRequest(
      `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files`,
      'ref_image',
      PNG_1X1_BYTES,
      'csrf.png',
      {
        cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
        origin: 'https://evil.example',
      },
    );
    const evilOriginRes = await postSessionQuestionnaireFile(evilOriginUpload, {
      params: Promise.resolve({ questionnaireId: fixture.questionnaireA1Id }),
      client: dbClient,
      storageDir,
    });
    expect(evilOriginRes.status).toBe(403);

    // Same-origin cookie-session upload & download & delete
    const validSessionUpload = buildUploadRequest(
      `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files`,
      'ref_image',
      PNG_1X1_BYTES,
      'session-upload.png',
      {
        cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
        origin: 'http://localhost:3000',
      },
    );
    const sessionUploadRes = await postSessionQuestionnaireFile(validSessionUpload, {
      params: Promise.resolve({ questionnaireId: fixture.questionnaireA1Id }),
      client: dbClient,
      storageDir,
    });
    expect(sessionUploadRes.status).toBe(201);
    const sessionFile = (await sessionUploadRes.json()) as { id: string };

    const sessionGetRes = await getSessionQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files/${sessionFile.id}`,
        {
          headers: {
            'x-forwarded-for': '192.0.2.52',
            cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
          },
        },
      ),
      {
        params: Promise.resolve({
          questionnaireId: fixture.questionnaireA1Id,
          fileId: sessionFile.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(sessionGetRes.status).toBe(200);

    // Evil-origin DELETE via cookie session fails closed (403)
    const evilDeleteRes = await deleteSessionQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files/${sessionFile.id}`,
        {
          method: 'DELETE',
          headers: {
            'x-forwarded-for': '192.0.2.52',
            cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
            origin: 'https://evil.example',
          },
        },
      ),
      {
        params: Promise.resolve({
          questionnaireId: fixture.questionnaireA1Id,
          fileId: sessionFile.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(evilDeleteRes.status).toBe(403);

    // Valid same-origin DELETE via cookie session succeeds
    const validSessionDeleteRes = await deleteSessionQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireA1Id}/files/${sessionFile.id}`,
        {
          method: 'DELETE',
          headers: {
            'x-forwarded-for': '192.0.2.52',
            cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
            origin: 'http://localhost:3000',
          },
        },
      ),
      {
        params: Promise.resolve({
          questionnaireId: fixture.questionnaireA1Id,
          fileId: sessionFile.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(validSessionDeleteRes.status).toBe(200);

    // Token DELETE cleans up first file
    const tokenDeleteRes = await deleteTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files/${uploaded.id}`,
        {
          method: 'DELETE',
          headers: { 'x-forwarded-for': '192.0.2.50' },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: uploaded.id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(tokenDeleteRes.status).toBe(200);

    const remainingRows = await dbClient
      .select({ id: questionnaireFiles.id })
      .from(questionnaireFiles)
      .where(eq(questionnaireFiles.questionnaireId, fixture.questionnaireA1Id));
    expect(remainingRows).toHaveLength(0);
  });

  it('AC-3: rejects cross-project contract PDF IDOR, invalid UUIDs, missing/invalid auth, and enforces pre-DB rate limit', async () => {
    // Project A token requesting Project B contract PDF -> 403
    const crossContractTokenRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractBId}/pdf`,
        { headers: { 'x-forwarded-for': '198.51.100.10' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: fixture.signedContractBId,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(crossContractTokenRes.status).toBe(403);

    // Project A cookie session requesting Project B contract PDF -> 403
    const crossContractSessionRes = await getSessionContractPdf(
      new NextRequest(
        `http://localhost:3000/api/portal/session/contracts/${fixture.signedContractBId}/pdf`,
        {
          headers: {
            'x-forwarded-for': '198.51.100.11',
            cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
          },
        },
      ),
      {
        params: Promise.resolve({ contractId: fixture.signedContractBId }),
        client: dbClient,
        storageDir,
      },
    );
    expect(crossContractSessionRes.status).toBe(403);

    // Project A cookie session uploading to Project B questionnaire -> 403
    const crossUploadSessionRes = await postSessionQuestionnaireFile(
      buildUploadRequest(
        `http://localhost:3000/api/portal/session/questionnaires/${fixture.questionnaireBId}/files`,
        'ref_image',
        PNG_1X1_BYTES,
        'idor.png',
        {
          cookie: `${PORTAL_STANDARD_COOKIE_NAME}=${SESSION_TOKEN_A}`,
          origin: 'http://localhost:3000',
        },
      ),
      {
        params: Promise.resolve({ questionnaireId: fixture.questionnaireBId }),
        client: dbClient,
        storageDir,
      },
    );
    expect(crossUploadSessionRes.status).toBe(403);

    // Invalid UUID -> 400
    const badUuidRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/not-a-uuid/pdf`,
        { headers: { 'x-forwarded-for': '198.51.100.12' } },
      ),
      {
        params: Promise.resolve({ token: PORTAL_TOKEN_A, contractId: 'not-a-uuid' }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badUuidRes.status).toBe(400);

    // Missing session cookie -> 401
    const unauthSessionRes = await getSessionContractPdf(
      new NextRequest(
        `http://localhost:3000/api/portal/session/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '198.51.100.13' } },
      ),
      {
        params: Promise.resolve({ contractId: fixture.signedContractAId }),
        client: dbClient,
        storageDir,
      },
    );
    expect(unauthSessionRes.status).toBe(401);

    // Pre-DB upload rate limit (10/min): 11th request from same IP fails with 429
    for (let i = 0; i < 10; i += 1) {
      const res = await postTokenQuestionnaireFile(
        buildUploadRequest(
          `http://localhost:3000/api/public/portal/invalid-tok/questionnaires/${fixture.questionnaireA1Id}/files`,
          'ref_image',
          PNG_1X1_BYTES,
          'rate.png',
          { 'x-forwarded-for': '203.0.113.77' },
        ),
        {
          params: Promise.resolve({
            token: 'invalid-tok',
            questionnaireId: fixture.questionnaireA1Id,
          }),
          client: dbClient,
          storageDir,
        },
      );
      expect(res.status).toBe(401);
    }
    const throttledRes = await postTokenQuestionnaireFile(
      buildUploadRequest(
        `http://localhost:3000/api/public/portal/invalid-tok/questionnaires/${fixture.questionnaireA1Id}/files`,
        'ref_image',
        PNG_1X1_BYTES,
        'rate.png',
        { 'x-forwarded-for': '203.0.113.77' },
      ),
      {
        params: Promise.resolve({
          token: 'invalid-tok',
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(throttledRes.status).toBe(429);
  });

  it('AC-3: handles validation errors, expired tokens, tampered/missing PDFs, CSRF origin edge cases, and 503 fail-closed rate limiter', async () => {
    // 1. Expired portal link -> 410
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: new Date('2020-01-01T00:00:00Z') })
      .where(eq(portalLinks.id, fixture.portalLinkAId));

    const expiredRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.10' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: fixture.signedContractAId,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(expiredRes.status).toBe(410);

    // Restore expiry for remaining assertions
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: new Date('2099-01-01T00:00:00Z') })
      .where(eq(portalLinks.id, fixture.portalLinkAId));

    // 2. Non-existent contract UUID -> 404
    const missingContractRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${generateUuidV7()}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.11' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: generateUuidV7(),
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(missingContractRes.status).toBe(404);

    // 3. Tampered PDF bytes on disk -> 500; missing PDF on disk -> 404
    const [ctrRow] = await dbClient
      .select({ pdfStorageKey: contracts.pdfStorageKey })
      .from(contracts)
      .where(eq(contracts.id, fixture.signedContractAId))
      .limit(1);
    if (!ctrRow?.pdfStorageKey) {
      throw new Error('Expected signedContractAId pdfStorageKey');
    }
    const pdfAbs = path.join(storageDir, ctrRow.pdfStorageKey);
    await fsp.writeFile(pdfAbs, Buffer.from('%PDF-1.4\n%TAMPERED\n%%EOF\n'));
    const tamperedRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.12' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: fixture.signedContractAId,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(tamperedRes.status).toBe(500);

    await fsp.unlink(pdfAbs);
    const missingFileRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.13' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: fixture.signedContractAId,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(missingFileRes.status).toBe(404);

    // 4. Questionnaire upload/get/delete validation edge cases
    const nonMultipartRes = await postTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        {
          method: 'POST',
          body: JSON.stringify({}),
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.14',
          },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(nonMultipartRes.status).toBe(400);

    const badQIdUploadRes = await postTokenQuestionnaireFile(
      buildUploadRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/bad-uuid/files`,
        'ref_image',
        PNG_1X1_BYTES,
        'a.png',
        { 'x-forwarded-for': '203.0.113.15' },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: 'bad-uuid',
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badQIdUploadRes.status).toBe(400);

    const oversizedHeaderRes = await postTokenQuestionnaireFile(
      buildUploadRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        'ref_image',
        PNG_1X1_BYTES,
        'a.png',
        {
          'x-forwarded-for': '203.0.113.16',
          'content-length': String(MAX_PORTAL_MULTIPART_REQUEST_BYTES + 1),
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(oversizedHeaderRes.status).toBe(413);

    const missingFieldForm = new FormData();
    missingFieldForm.append(
      'file',
      new File([new Uint8Array(PNG_1X1_BYTES)], 'a.png', { type: 'image/png' }),
    );
    const missingFieldRes = await postTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        {
          method: 'POST',
          body: missingFieldForm,
          headers: { 'x-forwarded-for': '203.0.113.17' },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(missingFieldRes.status).toBe(400);

    const missingFileForm = new FormData();
    missingFileForm.append('fieldId', 'ref_image');
    const missingUploadPartRes = await postTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        {
          method: 'POST',
          body: missingFileForm,
          headers: { 'x-forwarded-for': '203.0.113.18' },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(missingUploadPartRes.status).toBe(400);

    const badGetUuidRes = await getTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files/not-uuid`,
        { headers: { 'x-forwarded-for': '203.0.113.19' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: 'not-uuid',
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badGetUuidRes.status).toBe(400);

    const badDeleteUuidRes = await deleteTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files/not-uuid`,
        { method: 'DELETE', headers: { 'x-forwarded-for': '203.0.113.20' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: 'not-uuid',
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badDeleteUuidRes.status).toBe(400);

    // 5. CSRF Origin / Referer edge cases
    expect(
      verifyPortalCookieMutationOrigin(
        new NextRequest('http://localhost:3000/api/portal/session/x', {
          method: 'POST',
          headers: { 'sec-fetch-site': 'cross-site', origin: 'http://localhost:3000' },
        }),
      ),
    ).toBe(false);
    expect(
      verifyPortalCookieMutationOrigin(
        new NextRequest('http://localhost:3000/api/portal/session/x', {
          method: 'POST',
          headers: { origin: 'null' },
        }),
      ),
    ).toBe(false);
    expect(
      verifyPortalCookieMutationOrigin(
        new NextRequest('http://localhost:3000/api/portal/session/x', {
          method: 'POST',
          headers: { referer: 'http://localhost:3000/en/portal/session' },
        }),
      ),
    ).toBe(true);
    expect(
      verifyPortalCookieMutationOrigin(
        new NextRequest('http://localhost:3000/api/portal/session/x', {
          method: 'POST',
          headers: { referer: 'https://evil.example/phish' },
        }),
      ),
    ).toBe(false);
    expect(
      verifyPortalCookieMutationOrigin(
        new NextRequest('https://studio.example/api/portal/session/x', {
          method: 'POST',
          headers: {
            'x-forwarded-host': 'studio.example',
            'x-forwarded-proto': 'https',
            origin: 'https://studio.example',
          },
        }),
      ),
    ).toBe(true);

    // 6. Fail-closed 503 when rate limiter DB throws
    const brokenDb = {
      execute: () => Promise.reject(new Error('DB down')),
      insert: () => {
        throw new Error('DB down');
      },
      select: () => {
        throw new Error('DB down');
      },
    } as unknown as DbClient;
    const rateErrRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.21' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          contractId: fixture.signedContractAId,
        }),
        client: brokenDb,
        storageDir,
      },
    );
    expect(rateErrRes.status).toBe(503);

    // 7. Invalid token whitespace (401), bad fieldId (400), missing file (404), malformed multipart (400), oversized stream without content-length (413)
    const emptyTokRes = await getTokenContractPdf(
      new NextRequest(
        `http://localhost:3000/api/public/portal/%20/contracts/${fixture.signedContractAId}/pdf`,
        { headers: { 'x-forwarded-for': '203.0.113.22' } },
      ),
      {
        params: Promise.resolve({
          token: '   ',
          contractId: fixture.signedContractAId,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(emptyTokRes.status).toBe(401);

    const badFieldUploadRes = await postTokenQuestionnaireFile(
      buildUploadRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        'nonexistent_field',
        PNG_1X1_BYTES,
        'a.png',
        { 'x-forwarded-for': '203.0.113.23' },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badFieldUploadRes.status).toBe(400);

    const badMultipartBoundaryRes = await postTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        {
          method: 'POST',
          body: 'not-valid-multipart',
          headers: {
            'content-type': 'multipart/form-data; boundary=missing',
            'x-forwarded-for': '203.0.113.24',
          },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(badMultipartBoundaryRes.status).toBe(400);

    const oversizedStreamRes = await postTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files`,
        {
          method: 'POST',
          body: new Uint8Array(MAX_PORTAL_MULTIPART_REQUEST_BYTES + 1024),
          headers: {
            'content-type': 'multipart/form-data; boundary=---test',
            'x-forwarded-for': '203.0.113.25',
          },
        },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(oversizedStreamRes.status).toBe(413);

    const missingDeleteRes = await deleteTokenQuestionnaireFile(
      new NextRequest(
        `http://localhost:3000/api/public/portal/${PORTAL_TOKEN_A}/questionnaires/${fixture.questionnaireA1Id}/files/${generateUuidV7()}`,
        { method: 'DELETE', headers: { 'x-forwarded-for': '203.0.113.26' } },
      ),
      {
        params: Promise.resolve({
          token: PORTAL_TOKEN_A,
          questionnaireId: fixture.questionnaireA1Id,
          fileId: generateUuidV7(),
        }),
        client: dbClient,
        storageDir,
      },
    );
    expect(missingDeleteRes.status).toBe(404);
  });

  it('AC-4: GET /u/[token] inspection mutates zero consent records while POST confirmation idempotently records withdrawn with method unsubscribe_link', async () => {
    const info = await getUnsubscribeConfirmationInfo(UNSUBSCRIBE_TOKEN, dbClient);
    expect(info.valid).toBe(true);
    expect(info.alreadyWithdrawn).toBe(false);
    expect(info.studioName).toBe('Lichtwerk Studio');

    const beforeRows = await dbClient
      .select()
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.contactId, fixture.contactAId),
          eq(consentRecords.status, 'withdrawn'),
        ),
      );
    expect(beforeRows).toHaveLength(0);

    mockHeadersMap.set('x-forwarded-for', '198.51.100.88');
    const firstConfirm = await confirmUnsubscribeAction({ token: UNSUBSCRIBE_TOKEN }, dbClient);
    expect(firstConfirm.success).toBe(true);
    if (firstConfirm.success) {
      expect(firstConfirm.data.alreadyWithdrawn).toBe(false);
    }

    const afterRows = await dbClient
      .select()
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.contactId, fixture.contactAId),
          eq(consentRecords.status, 'withdrawn'),
        ),
      );
    expect(afterRows).toHaveLength(1);
    expect(afterRows[0]?.method).toBe('unsubscribe_link');

    // Idempotent second confirmation does not duplicate rows
    const secondConfirm = await confirmUnsubscribeAction({ token: UNSUBSCRIBE_TOKEN }, dbClient);
    expect(secondConfirm.success).toBe(true);
    if (secondConfirm.success) {
      expect(secondConfirm.data.alreadyWithdrawn).toBe(true);
    }
    const afterSecondRows = await dbClient
      .select()
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.contactId, fixture.contactAId),
          eq(consentRecords.status, 'withdrawn'),
        ),
      );
    expect(afterSecondRows).toHaveLength(1);
  });
});
