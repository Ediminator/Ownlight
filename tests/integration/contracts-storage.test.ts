import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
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
import type { AuthContext } from '@/server/auth/guards';
import { UnauthenticatedError } from '@/server/auth/repo-auth';
import { ContractForbiddenError } from '@/server/contracts/repo';
import { logger } from '@/server/log';
import { user } from '@/server/db/schema/auth';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { contracts } from '@/server/db/schema/contracts';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { eraseClientDataAction } from '@/server/privacy/erasure/actions';
import {
  resetErasureProviders,
  resetErasureHoldProviders,
} from '@/server/privacy/erasure/registry';
import { computeCanonicalBodySha256, computePdfSha256 } from '@/server/contracts/ses-engine';
import { generateSignedContractPdf } from '@/server/contracts/pdf-generator';
import {
  saveContractPdf,
  readContractPdf,
  deleteContractPdf,
  TamperedDocumentError,
  InvalidStorageKeyError,
  ContractDocumentNotFoundError,
  ContractStorageValidationError,
  createLocalContractStorageDriver,
  createS3ContractStorageDriver,
} from '@/server/contracts/storage';
import type { ContractServiceAuthInput } from '@/server/contracts/service-auth';

describe('TASK-0067: Private Contract PDF Storage, Tamper Verification & Erasure Integration (AC-4, AC-5, AC-6, AC-8)', () => {
  let tmpStorageDir: string;
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  const originalStorageDir = process.env.STORAGE_LOCAL_DIR;

  const ownerUserId = '01930000-0000-7000-8000-000000000001';
  const ownerAuth: AuthContext = {
    user: {
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      image: null,
      role: 'owner',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    authType: 'session',
    scopes: ['*'],
  };

  const clientAuth: AuthContext = {
    ...ownerAuth,
    user: {
      ...ownerAuth.user,
      id: '01930000-0000-7000-8000-000000000002',
      role: 'client',
    },
  };

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-contracts-storage-'));
    process.env.STORAGE_LOCAL_DIR = tmpStorageDir;

    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetErasureProviders();
    resetErasureHoldProviders();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    (globalThis as unknown as { db: DbClient | undefined }).db = dbClient;
  });

  afterEach(async () => {
    delete (globalThis as unknown as { db: DbClient | undefined }).db;
    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetErasureProviders();
    resetErasureHoldProviders();
    vi.restoreAllMocks();

    if (originalStorageDir === undefined) {
      delete process.env.STORAGE_LOCAL_DIR;
    } else {
      process.env.STORAGE_LOCAL_DIR = originalStorageDir;
    }

    await testDb.destroy();
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  it('AC-4 & AC-5: saveContractPdf persists PDF under contracts/[year]/[contract_number]-[uuid].pdf and readContractPdf verifies SHA-256 seal', async () => {
    const samplePdf = Buffer.from('%PDF-1.7\n%Ownlight test contract binary\n%%EOF\n', 'utf8');
    const fixedDate = new Date('2026-11-06T12:00:00.000Z');

    const saved = await saveContractPdf('CTR-2026-0007', samplePdf, {
      auth: ownerAuth,
      now: fixedDate,
      storageDir: tmpStorageDir,
    });

    expect(saved.storageKey).toMatch(/^contracts\/2026\/CTR-2026-0007-[0-9a-f-]{36}\.pdf$/);
    expect(saved.byteSize).toBe(samplePdf.byteLength);
    expect(saved.sha256).toBe(computePdfSha256(samplePdf));

    // Verify physical persistence inside private directory
    const diskPath = path.resolve(tmpStorageDir, saved.storageKey);
    const diskBytes = await fs.readFile(diskPath);
    expect(diskBytes.equals(samplePdf)).toBe(true);

    // Read & verify checksum
    const readBack = await readContractPdf(saved.storageKey, saved.sha256, {
      auth: ownerAuth,
      storageDir: tmpStorageDir,
    });
    expect(readBack.equals(samplePdf)).toBe(true);
  });

  it('AC-6: detects storage tampering (bit-flip), throws TamperedDocumentError, blocks delivery, and logs security alert', async () => {
    const samplePdf = Buffer.from('%PDF-1.7\n%Original intact contract bytes\n%%EOF\n', 'utf8');
    const saved = await saveContractPdf('CTR-2026-0008', samplePdf, {
      auth: ownerAuth,
      storageDir: tmpStorageDir,
    });

    // Simulate storage tampering by flipping one byte in the stored file
    const diskPath = path.resolve(tmpStorageDir, saved.storageKey);
    const corrupted = Buffer.from(samplePdf);
    corrupted[20] = (corrupted[20] ?? 0) ^ 0xff;
    await fs.writeFile(diskPath, corrupted);

    const errorSpy = vi.spyOn(logger, 'error');

    let caught: unknown;
    try {
      await readContractPdf(saved.storageKey, saved.sha256, {
        auth: ownerAuth,
        storageDir: tmpStorageDir,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(TamperedDocumentError);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [logObj, logMsg] = errorSpy.mock.calls[0] as [Record<string, unknown>, string];
    expect(logObj.storageKey).toBe(saved.storageKey);
    expect(logObj.expectedSha256).toBe(saved.sha256);
    expect(typeof logObj.actualSha256).toBe('string');
    expect(logObj.actualSha256).not.toBe(saved.sha256);
    expect(logMsg).toContain('SECURITY ALERT');
  });

  it('AC-8 & Security: denies unauthenticated/unauthorized access and blocks path traversal or malformed PDFs', async () => {
    const samplePdf = Buffer.from('%PDF-1.7\n%Auth test\n%%EOF\n', 'utf8');
    const saved = await saveContractPdf('CTR-2026-0009', samplePdf, {
      auth: ownerAuth,
      storageDir: tmpStorageDir,
    });

    // Unauthenticated callers rejected
    await expect(saveContractPdf('CTR-2026-0010', samplePdf)).rejects.toThrow(UnauthenticatedError);
    await expect(readContractPdf(saved.storageKey, saved.sha256)).rejects.toThrow(
      UnauthenticatedError,
    );
    await expect(deleteContractPdf(saved.storageKey)).rejects.toThrow(UnauthenticatedError);

    // Non-owner clientAuth rejected
    await expect(saveContractPdf('CTR-2026-0010', samplePdf, { auth: clientAuth })).rejects.toThrow(
      UnauthenticatedError,
    );
    await expect(
      readContractPdf(saved.storageKey, saved.sha256, { auth: clientAuth }),
    ).rejects.toThrow(UnauthenticatedError);
    await expect(deleteContractPdf(saved.storageKey, { auth: clientAuth })).rejects.toThrow(
      UnauthenticatedError,
    );

    // Path traversal & malformed keys rejected
    const traversalKeys = [
      '',
      'a'.repeat(260) + '.pdf',
      'contracts/onlytwo.pdf',
      'contracts/2026/.hidden.pdf',
      'contracts/2026/bad$char.pdf',
      '../etc/passwd.pdf',
      'contracts/2026/../../secret.pdf',
      'contracts/2026/file.txt',
      '/contracts/2026/CTR-1.pdf',
      'contracts/2026/bad\0key.pdf',
      'contracts\\2026\\CTR-1.pdf',
    ];
    for (const badKey of traversalKeys) {
      await expect(
        readContractPdf(badKey, saved.sha256, { auth: ownerAuth, storageDir: tmpStorageDir }),
      ).rejects.toThrow(InvalidStorageKeyError);
      await expect(
        deleteContractPdf(badKey, { auth: ownerAuth, storageDir: tmpStorageDir }),
      ).rejects.toThrow(InvalidStorageKeyError);
    }

    // Invalid contract number / empty / non-PDF / invalid SHA-256 / direct AuthContext arg
    await expect(saveContractPdf('../bad', samplePdf, ownerAuth)).rejects.toThrow(
      ContractStorageValidationError,
    );
    await expect(
      saveContractPdf('CTR-2026-0011', Buffer.alloc(0), {
        auth: ownerAuth,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractStorageValidationError);
    await expect(
      saveContractPdf('CTR-2026-0011', Buffer.alloc(20 * 1024 * 1024 + 1), {
        auth: ownerAuth,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractStorageValidationError);
    await expect(
      saveContractPdf('CTR-2026-0011', Buffer.from('not a pdf'), {
        auth: ownerAuth,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractStorageValidationError);
    await expect(
      readContractPdf(saved.storageKey, 'not-a-sha256', {
        auth: ownerAuth,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractStorageValidationError);

    // Direct AuthContext argument works & idempotent delete on non-existent object succeeds
    const savedDirect = await saveContractPdf(
      'CTR-2026-0012',
      new Uint8Array(samplePdf),
      ownerAuth,
    );
    const readDirect = await readContractPdf(savedDirect.storageKey, savedDirect.sha256, ownerAuth);
    expect(readDirect.equals(samplePdf)).toBe(true);
    await deleteContractPdf(savedDirect.storageKey, ownerAuth);
    await expect(deleteContractPdf(savedDirect.storageKey, ownerAuth)).resolves.toBeUndefined();

    // Missing document throws ContractDocumentNotFoundError
    await expect(
      readContractPdf(
        'contracts/2026/CTR-2026-9999-00000000-0000-0000-0000-000000000000.pdf',
        saved.sha256,
        {
          auth: ownerAuth,
          storageDir: tmpStorageDir,
        },
      ),
    ).rejects.toThrow(ContractDocumentNotFoundError);
  });

  it('AC-1 to AC-8: end-to-end generation, private storage persistence, valid signing-token read, and GDPR erasure deletion', async () => {
    // Seed owner, client, project, and contracts in isolated PGlite DB
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      role: 'owner',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const sessionRes = await createSession(ownerUserId, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionRes.token);
    mockHeadersStore.set('host', 'localhost:3000');
    mockHeadersStore.set('origin', 'http://localhost:3000');

    const studio = {
      studio_name: 'Lichtwerk Fotografie',
      contract_signatory_name: 'Jane Doe',
      contract_signatory_title: 'Studio Owner',
      studio_address_line1: 'Torstraße 100',
      studio_postal_code: '10119',
      studio_city: 'Berlin',
      studio_country_code: 'DE',
      studio_email: 'hello@example.com',
      studio_phone: '+49 30 000000',
      currency: 'EUR',
    };

    await dbClient.insert(studioSettings).values({
      studio_name: studio.studio_name,
      currency: 'EUR',
      default_locale: 'de',
      timezone: 'Europe/Berlin',
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      updated_at: new Date('2026-01-01T00:00:00.000Z'),
    });

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const archivedStage = stages.find((s) => s.category === 'archived') ?? stages[0];
    if (!archivedStage) throw new Error('Archived pipeline stage missing');
    const stageId = archivedStage.id;

    const clientId = '01930000-0000-7000-8000-000000000101';
    const projectId = '01930000-0000-7000-8000-000000000102';
    const contractId = '01930000-0000-7000-8000-000000000103';

    await dbClient.insert(clients).values({
      id: clientId,
      kind: 'person',
      displayName: 'Klara Müller',
      preferredLocale: 'de',
    });
    await dbClient.insert(clientContacts).values({
      clientId,
      givenName: 'Klara',
      familyName: 'Müller',
      email: 'klara@example.com',
      emailNormalized: 'klara@example.com',
      isPrimary: true,
    });
    await dbClient.insert(projects).values({
      id: projectId,
      clientId,
      stageId,
      title: 'Klara Portrait Session',
      projectTypeKey: 'portrait',
    });

    const bodyText =
      '# Portrait-Vertrag\n\nVereinbarung über ein Portrait-Shooting in Berlin für 450,00 € inkl. MwSt.';
    const canonicalSha = computeCanonicalBodySha256(bodyText);
    const rawToken = 'signed-contract-secret-token-xyz-123456';
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    // Generate PDF via pure-JS generator
    const pdfBytes = await generateSignedContractPdf(
      {
        contractNumber: 'CTR-2026-0100',
        title: 'Portrait-Vertrag — Klara Müller',
        locale: 'de',
        renderedBody: bodyText,
        canonicalBodySha256: canonicalSha,
        clientSignedAt: new Date('2026-11-06T10:00:00.000Z'),
        clientSignerName: 'Klara Müller',
        clientSignerEmail: 'klara@example.com',
        clientSignatureType: 'typed',
        clientSignatureData: 'Klara Müller',
        clientIpAnonymized: '198.51.100.0/24',
        clientUserAgent: 'Mozilla/5.0',
        studioSignedAt: new Date('2026-11-06T10:00:00.000Z'),
        studioSignerName: 'Jane Doe',
        studioSignerTitle: 'Studio Owner',
        studioSignatureData: 'Jane Doe',
      },
      studio,
      { auth: ownerAuth, generatedAt: new Date('2026-11-06T10:00:00.000Z') },
    );

    // Persist PDF to private storage
    const stored = await saveContractPdf('CTR-2026-0100', pdfBytes, {
      auth: ownerAuth,
      storageDir: tmpStorageDir,
    });

    // Store unexecuted (voided) contract with pdfStorageKey to verify GDPR erasure cleanup
    await dbClient.insert(contracts).values({
      id: contractId,
      projectId,
      clientId,
      contractNumber: 'CTR-2026-0100',
      title: 'Portrait-Vertrag — Klara Müller',
      locale: 'de',
      status: 'signed',
      renderedBody: bodyText,
      mergeValuesSnapshot: {},
      canonicalBodySha256: canonicalSha,
      tokenHash,
      clientSignedAt: new Date('2026-11-06T10:00:00.000Z'),
      clientSignerName: 'Klara Müller',
      clientSignerEmail: 'klara@example.com',
      clientSignatureType: 'typed',
      pdfStorageKey: stored.storageKey,
      pdfSha256: stored.sha256,
      pdfByteSize: stored.byteSize,
      pdfGeneratedAt: new Date('2026-11-06T10:00:00.000Z'),
    });

    // Valid signing token session CAN read the PDF
    const tokenRead = await readContractPdf(stored.storageKey, stored.sha256, {
      auth: { tokenSession: { contractId, tokenHash, client: dbClient } },
      storageDir: tmpStorageDir,
    });
    expect(tokenRead.equals(pdfBytes)).toBe(true);
    const parsedPdf = await PDFDocument.load(tokenRead);
    expect(parsedPdf.getPageCount()).toBeGreaterThanOrEqual(2);

    // Malformed / revoked / mismatched signing token CANNOT read the PDF
    await expect(
      readContractPdf(stored.storageKey, stored.sha256, {
        auth: { tokenSession: { contractId, tokenHash: 'short', client: dbClient } },
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    const wrongHash = 'f'.repeat(64);
    await expect(
      readContractPdf(stored.storageKey, stored.sha256, {
        auth: { tokenSession: { contractId, tokenHash: wrongHash, client: dbClient } },
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    // Expired 'sent' signing token CANNOT read the PDF
    await dbClient
      .update(contracts)
      .set({ status: 'sent', validUntil: new Date('2020-01-01T00:00:00.000Z') })
      .where(eq(contracts.id, contractId));
    await expect(
      readContractPdf(stored.storageKey, stored.sha256, {
        auth: { tokenSession: { contractId, tokenHash, client: dbClient } },
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    // Draft / voided contract token CANNOT read the PDF
    await dbClient
      .update(contracts)
      .set({ status: 'draft', validUntil: null })
      .where(eq(contracts.id, contractId));
    await expect(
      readContractPdf(stored.storageKey, stored.sha256, {
        auth: { tokenSession: { contractId, tokenHash, client: dbClient } },
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    // Restore 'signed' status for statutory hold check below
    await dbClient.update(contracts).set({ status: 'signed' }).where(eq(contracts.id, contractId));

    // I1-S05: malformed { tokenSession: null } fails closed with ContractForbiddenError instead of TypeError
    await expect(
      readContractPdf(stored.storageKey, stored.sha256, {
        auth: { tokenSession: null } as unknown as ContractServiceAuthInput,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    // I1-S01 & I1-V01: Contract A's valid tokenSession cannot delete Contract A's PDF or access Contract B's PDF/number/id
    const tokenAuthA: ContractServiceAuthInput = {
      tokenSession: { contractId, tokenHash, client: dbClient },
    };
    await expect(
      deleteContractPdf(stored.storageKey, {
        auth: tokenAuthA as unknown as AuthContext,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);

    // Contract A's tokenSession CAN generate & save for its own contractNumber
    const ownPdf = await generateSignedContractPdf(
      {
        id: contractId,
        contractNumber: 'CTR-2026-0100',
        title: 'Own Token PDF',
        locale: 'de',
        renderedBody: bodyText,
      },
      studio,
      { auth: tokenAuthA },
    );
    const ownSaved = await saveContractPdf('CTR-2026-0100', ownPdf, {
      auth: tokenAuthA,
      storageDir: tmpStorageDir,
    });
    await deleteContractPdf(ownSaved.storageKey, { auth: ownerAuth, storageDir: tmpStorageDir });

    // Seed Contract B with its own stored PDF
    const contractBId = '01930000-0000-7000-8000-000000000104';
    const tokenHashB = createHash('sha256').update('contract-b-secret-token').digest('hex');
    const storedB = await saveContractPdf('CTR-2026-0101', pdfBytes, {
      auth: ownerAuth,
      storageDir: tmpStorageDir,
    });
    await dbClient.insert(contracts).values({
      id: contractBId,
      projectId,
      clientId,
      contractNumber: 'CTR-2026-0101',
      title: 'Contract B',
      locale: 'en',
      status: 'signed',
      renderedBody: bodyText,
      mergeValuesSnapshot: {},
      canonicalBodySha256: canonicalSha,
      tokenHash: tokenHashB,
      pdfStorageKey: storedB.storageKey,
      pdfSha256: storedB.sha256,
      pdfByteSize: storedB.byteSize,
      pdfGeneratedAt: new Date('2026-11-06T10:00:00.000Z'),
    });

    await expect(
      readContractPdf(storedB.storageKey, storedB.sha256, {
        auth: tokenAuthA,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);
    await expect(
      saveContractPdf('CTR-2026-0101', pdfBytes, {
        auth: tokenAuthA,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(ContractForbiddenError);
    await expect(
      generateSignedContractPdf(
        {
          id: contractBId,
          contractNumber: 'CTR-2026-0101',
          title: 'Cross-Tenant Contract B',
          locale: 'en',
          renderedBody: bodyText,
        },
        studio,
        { auth: tokenAuthA },
      ),
    ).rejects.toThrow(ContractForbiddenError);

    // Remove Contract B before testing Client A's statutory hold & erasure below
    await dbClient.delete(contracts).where(eq(contracts.id, contractBId));
    await deleteContractPdf(storedB.storageKey, { auth: ownerAuth, storageDir: tmpStorageDir });

    // While status === 'signed', GDPR erasure is blocked by statutory hold and PDF remains intact
    const diskPath = path.resolve(tmpStorageDir, stored.storageKey);
    await expect(fs.access(diskPath)).resolves.toBeUndefined();

    const blockedErasure = await eraseClientDataAction(
      { clientId, confirmation: 'Klara Müller' },
      dbClient,
    );
    expect(blockedErasure.success).toBe(false);
    await expect(fs.access(diskPath)).resolves.toBeUndefined();

    // Move contract to 'voided' (unexecuted / erasable) and verify GDPR erasure deletes stored PDF via wired contractsErasureProvider
    await dbClient
      .update(contracts)
      .set({ status: 'voided', clientSignedAt: null })
      .where(eq(contracts.id, contractId));

    const erasureResult = await eraseClientDataAction(
      { clientId, confirmation: 'Klara Müller' },
      dbClient,
    );
    expect(erasureResult.success).toBe(true);

    // File must be permanently removed from private storage!
    await expect(fs.access(diskPath)).rejects.toThrow();
  });

  it('AC-4, AC-5, AC-6: S3 storage driver signs AWS SigV4 requests and handles PUT/GET/DELETE/404 cleanly', async () => {
    const store = new Map<string, Buffer>();
    const fetchMock = vi.fn((input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);

      expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(headers.get('x-amz-date')).toMatch(/^\d{8}T\d{6}Z$/);
      expect(init?.redirect).toBe('error');

      if (method === 'PUT') {
        const body = init?.body as Uint8Array;
        store.set(url, Buffer.from(body));
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      if (method === 'GET') {
        const found = store.get(url);
        if (!found) {
          return Promise.resolve(new Response('Not Found', { status: 404 }));
        }
        return Promise.resolve(new Response(new Uint8Array(found), { status: 200 }));
      }
      if (method === 'DELETE') {
        const existed = store.delete(url);
        return Promise.resolve(new Response(null, { status: existed ? 204 : 404 }));
      }
      return Promise.resolve(new Response('Method Not Allowed', { status: 405 }));
    });

    const driver = createS3ContractStorageDriver({
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'test-access-key',
      secretKey: 'test-secret-key-with-sufficient-length',
      bucket: 'ownlight-uploads',
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const samplePdf = Buffer.from('%PDF-1.7\n%S3 driver test\n%%EOF\n', 'utf8');
    const saved = await saveContractPdf('CTR-2026-0200', samplePdf, {
      auth: ownerAuth,
      driver,
    });
    expect(store.size).toBe(1);

    const readBack = await readContractPdf(saved.storageKey, saved.sha256, {
      auth: ownerAuth,
      driver,
    });
    expect(readBack.equals(samplePdf)).toBe(true);

    await deleteContractPdf(saved.storageKey, { auth: ownerAuth, driver });
    expect(store.size).toBe(0);

    await expect(
      readContractPdf(saved.storageKey, saved.sha256, { auth: ownerAuth, driver }),
    ).rejects.toThrow(ContractDocumentNotFoundError);

    // Idempotent delete on missing S3 object (404)
    await expect(
      deleteContractPdf(saved.storageKey, { auth: ownerAuth, driver }),
    ).resolves.toBeUndefined();

    // S3 driver config validation errors
    expect(() =>
      createS3ContractStorageDriver({
        endpoint: 'not-a-url',
        region: 'us-east-1',
        accessKey: 'k',
        secretKey: 's',
        bucket: 'ownlight-uploads',
      }),
    ).toThrow(ContractStorageValidationError);
    expect(() =>
      createS3ContractStorageDriver({
        endpoint: 'ftp://127.0.0.1:9000',
        region: 'us-east-1',
        accessKey: 'k',
        secretKey: 's',
        bucket: 'ownlight-uploads',
      }),
    ).toThrow(ContractStorageValidationError);
    expect(() =>
      createS3ContractStorageDriver({
        endpoint: 'http://embedded-user@127.0.0.1:9000',
        region: 'us-east-1',
        accessKey: 'k',
        secretKey: 's',
        bucket: 'ownlight-uploads',
      }),
    ).toThrow(ContractStorageValidationError);
    expect(() =>
      createS3ContractStorageDriver({
        endpoint: 'http://127.0.0.1:9000',
        region: 'us-east-1',
        accessKey: 'k',
        secretKey: 's',
        bucket: 'INVALID_BUCKET',
      }),
    ).toThrow(ContractStorageValidationError);

    // S3 error responses (HTTP 500)
    const failingDriver = createS3ContractStorageDriver({
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'k',
      secretKey: 's',
      bucket: 'ownlight-uploads',
      fetchFn: () => Promise.resolve(new Response('Internal Error', { status: 500 })),
    });
    await expect(
      saveContractPdf('CTR-2026-0201', samplePdf, { auth: ownerAuth, driver: failingDriver }),
    ).rejects.toThrow('S3 PutObject failed');
    await expect(
      readContractPdf(saved.storageKey, saved.sha256, { auth: ownerAuth, driver: failingDriver }),
    ).rejects.toThrow('S3 GetObject failed');
    await expect(
      deleteContractPdf(saved.storageKey, { auth: ownerAuth, driver: failingDriver }),
    ).rejects.toThrow('S3 DeleteObject failed');

    // STORAGE_DRIVER=s3 env resolution branch
    const prevDriver = process.env.STORAGE_DRIVER;
    const prevEndpoint = process.env.STORAGE_ENDPOINT;
    try {
      process.env.STORAGE_DRIVER = 's3';
      process.env.STORAGE_ENDPOINT = '';
      await expect(saveContractPdf('CTR-2026-0202', samplePdf, ownerAuth)).rejects.toThrow(
        ContractStorageValidationError,
      );
    } finally {
      if (prevDriver === undefined) delete process.env.STORAGE_DRIVER;
      else process.env.STORAGE_DRIVER = prevDriver;
      if (prevEndpoint === undefined) delete process.env.STORAGE_ENDPOINT;
      else process.env.STORAGE_ENDPOINT = prevEndpoint;
    }

    // I1-S03: Local & S3 pre-read size cap enforcement (> MAX_PDF_BYTE_SIZE)
    const localDriver = createLocalContractStorageDriver(tmpStorageDir);
    const oversizedKey = 'contracts/2026/CTR-2026-9000-00000000-0000-0000-0000-000000000001.pdf';
    const oversizedPath = path.resolve(tmpStorageDir, oversizedKey);
    await fs.mkdir(path.dirname(oversizedPath), { recursive: true });
    await fs.writeFile(oversizedPath, Buffer.alloc(20 * 1024 * 1024 + 1));
    await expect(localDriver.getObject(oversizedKey)).rejects.toThrow(
      ContractStorageValidationError,
    );

    const headerOversizedS3 = createS3ContractStorageDriver({
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'k',
      secretKey: 's',
      bucket: 'ownlight-uploads',
      fetchFn: () =>
        Promise.resolve(
          new Response('too-big', {
            status: 200,
            headers: { 'content-length': String(20 * 1024 * 1024 + 10) },
          }),
        ),
    });
    await expect(headerOversizedS3.getObject(oversizedKey)).rejects.toThrow(
      ContractStorageValidationError,
    );

    const streamOversizedS3 = createS3ContractStorageDriver({
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'k',
      secretKey: 's',
      bucket: 'ownlight-uploads',
      fetchFn: () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(11 * 1024 * 1024));
            controller.enqueue(new Uint8Array(10 * 1024 * 1024));
            controller.close();
          },
        });
        return Promise.resolve(new Response(stream, { status: 200 }));
      },
    });
    await expect(streamOversizedS3.getObject(oversizedKey)).rejects.toThrow(
      ContractStorageValidationError,
    );
  });

  it('I2-CI01: local storage driver opens file descriptors atomically (rejecting symlinks via ELOOP/realpath, directories, ENOENT, and oversized files without TOCTOU)', async () => {
    const localDriver = createLocalContractStorageDriver(tmpStorageDir);
    const validKey = 'contracts/2026/CTR-2026-9001-00000000-0000-0000-0000-000000000002.pdf';
    const validPath = path.resolve(tmpStorageDir, validKey);
    await fs.mkdir(path.dirname(validPath), { recursive: true });
    await fs.writeFile(validPath, Buffer.from('%PDF-1.7\n%Atomic handle test\n%%EOF\n', 'utf8'));

    // 1. Directory target (EISDIR / !isFile) rejected cleanly
    const dirKey = 'contracts/2026/CTR-2026-9002-00000000-0000-0000-0000-000000000003.pdf';
    await fs.mkdir(path.resolve(tmpStorageDir, dirKey), { recursive: true });
    await expect(localDriver.getObject(dirKey)).rejects.toThrow(InvalidStorageKeyError);

    // 2. POSIX O_NOFOLLOW ELOOP error mapped to InvalidStorageKeyError on getObject & putObject
    const eloopErr = Object.assign(new Error('ELOOP: too many levels of symbolic links'), {
      code: 'ELOOP',
    });
    const openSpy = vi.spyOn(fs, 'open').mockRejectedValueOnce(eloopErr);
    await expect(localDriver.getObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
    openSpy.mockRejectedValueOnce(eloopErr);
    await expect(localDriver.putObject(validKey, Buffer.from('%PDF-1.7\n'))).rejects.toThrow(
      InvalidStorageKeyError,
    );
    openSpy.mockRestore();

    // 3. Symlink rejection: kernel O_NOFOLLOW on POSIX, realpath containment fallback on Windows
    const oNoFollow = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    if (!oNoFollow) {
      const realpathSpy = vi
        .spyOn(fs, 'realpath')
        .mockResolvedValueOnce(await fs.realpath(tmpStorageDir))
        .mockResolvedValueOnce(path.resolve(os.tmpdir(), 'outside-target.pdf'));
      await expect(localDriver.getObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
      realpathSpy.mockRestore();
    } else {
      const outsideTarget = path.join(tmpStorageDir, 'outside-target.pdf');
      await fs.writeFile(outsideTarget, Buffer.from('%PDF-1.7\n'));
      const symlinkKey = 'contracts/2026/CTR-2026-9004-00000000-0000-0000-0000-000000000005.pdf';
      await fs.symlink(outsideTarget, path.resolve(tmpStorageDir, symlinkKey));
      await expect(localDriver.getObject(symlinkKey)).rejects.toThrow(InvalidStorageKeyError);
    }

    // 4. ENOENT -> ContractDocumentNotFoundError and idempotent deleteObject
    const missingKey = 'contracts/2026/CTR-2026-9003-00000000-0000-0000-0000-000000000004.pdf';
    await expect(localDriver.getObject(missingKey)).rejects.toThrow(ContractDocumentNotFoundError);
    await expect(localDriver.deleteObject(missingKey)).resolves.toBeUndefined();
    await expect(localDriver.deleteObject(validKey)).resolves.toBeUndefined();
    await expect(localDriver.getObject(validKey)).rejects.toThrow(ContractDocumentNotFoundError);
  });
});
