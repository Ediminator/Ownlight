import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
import { clients, clientContacts } from '@/server/db/schema/clients';
import { projects, pipelineStages, projectTasks } from '@/server/db/schema/projects';
import { proposals, proposalLineItems } from '@/server/db/schema/proposals';
import { contracts, contractTemplates } from '@/server/db/schema/contracts';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import {
  saveContractDraftAction,
  sendContractAction,
  revokeContractTokenAction,
} from '@/server/contracts/actions';
import { signContractByToken } from '@/server/contracts/service';
import { logger } from '@/server/log';
import { resetEphemeralTestOutboxKeyForTests } from '@/server/contracts/token';
import { readContractPdf } from '@/server/contracts/storage';
import { GET as downloadSignedContractPdf } from '@/app/c/[token]/pdf/route';
import { GET as downloadLocalizedSignedContractPdf } from '@/app/[locale]/c/[token]/pdf/route';

/**
 * Generates a valid 10x10 PNG data URI for drawn signature tests.
 */
function createValidDrawnPngDataUri(): string {
  // Minimal valid PNG with IHDR (10x10)
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(10, 16);
  buf.writeUInt32BE(10, 20);
  buf[24] = 8;
  buf[25] = 6;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

describe('TASK-0070: Client Signing Action & Sealed PDF Endpoint Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let sessionToken: string;
  let testClientId: string;
  let testProjectId: string;
  let testTemplateId: string;
  let inquiryStageId: string;
  let bookedStageId: string;
  let studioSettingsId: string;
  let contractChecklistTaskId: string;
  let tempStorageDir: string;
  const origStorageDir = process.env.CONTRACTS_STORAGE_DIR;
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetEphemeralTestOutboxKeyForTests();

    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-contracts-0070-'));
    process.env.CONTRACTS_STORAGE_DIR = tempStorageDir;
    process.env.NEXT_PUBLIC_APP_URL = 'https://studio.example.org';

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const inquiryStage = stages.find((s) => s.key === 'inquiry');
    const bookedStage = stages.find((s) => s.category === 'booked');
    if (!inquiryStage || !bookedStage) {
      throw new Error('Default pipeline stages missing');
    }
    inquiryStageId = inquiryStage.id;
    bookedStageId = bookedStage.id;

    studioSettingsId = generateUuidV7();
    await dbClient.insert(studioSettings).values({
      id: studioSettingsId,
      studio_name: 'Solstice Light Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      contract_signatory_name: 'Elena Rostova',
      contract_signatory_title: 'Lead Photographer & Owner',
      contract_countersignature_mode: 'pre_signed',
      studio_address_line1: 'Torstraße 100',
      studio_postal_code: '10119',
      studio_city: 'Berlin',
      studio_country_code: 'DE',
      studio_email: 'studio@example.org',
      studio_phone: '+49 30 000000',
    });

    ownerUser = {
      id: generateUuidV7(),
      name: 'Elena Rostova',
      email: 'owner@example.org',
      role: 'owner',
    };
    await dbClient.insert(user).values(ownerUser);

    const session = await createSession(ownerUser.id, dbClient);
    sessionToken = session.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionToken);

    testClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: testClientId,
      kind: 'person',
      displayName: 'Emma Watson',
      preferredLocale: 'en',
    });

    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Emma',
      familyName: 'Watson',
      email: 'emma@example.com',
      emailNormalized: 'emma@example.com',
      isPrimary: true,
    });

    testProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: testProjectId,
      clientId: testClientId,
      stageId: inquiryStageId,
      title: 'Emma & Liam Wedding',
      projectTypeKey: 'wedding',
      currency: 'EUR',
      priceMinor: 250000,
    });

    contractChecklistTaskId = generateUuidV7();
    await dbClient.insert(projectTasks).values({
      id: contractChecklistTaskId,
      projectId: testProjectId,
      title: 'Contract Signed',
      isCompleted: false,
    });

    const acceptedProposalId = generateUuidV7();
    await dbClient.insert(proposals).values({
      id: acceptedProposalId,
      projectId: testProjectId,
      clientId: testClientId,
      title: 'Wedding Photography Proposal',
      status: 'accepted',
      version: 1,
      currency: 'EUR',
      subtotalMinor: 210084,
      taxMinor: 39916,
      totalMinor: 250000,
      pricesIncludeTax: true,
      isKleinunternehmer: false,
      acceptedAt: new Date(),
      tokenHash: '1111111111111111111111111111111111111111111111111111111111111111',
    });

    await dbClient.insert(proposalLineItems).values([
      {
        id: generateUuidV7(),
        proposalId: acceptedProposalId,
        itemType: 'base_package',
        name: 'Full Day Wedding Coverage',
        description: '8 hours coverage, online gallery',
        unitPriceMinor: 250000,
        quantity: 1,
        minQuantity: 1,
        maxQuantity: 1,
        taxRateBasisPoints: 1900,
        isOptional: false,
        isSelected: true,
        position: 0,
      },
    ]);

    testTemplateId = generateUuidV7();
    await dbClient.insert(contractTemplates).values({
      id: testTemplateId,
      name: 'Standard Wedding Contract',
      slug: 'standard-wedding-contract',
      projectTypeKey: 'wedding',
      contentEn: 'Agreement between {{studio.name}} and {{client.name}} for {{package.name}}.',
      contentDe: 'Vertrag zwischen {{studio.name}} und {{client.name}} für {{package.name}}.',
      isDefault: true,
      isActive: true,
    });
  });

  afterEach(async () => {
    await testDb.destroy();
    process.env.CONTRACTS_STORAGE_DIR = origStorageDir;
    process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    await fs.rm(tempStorageDir, { recursive: true, force: true });
  });

  async function createAndSendContract(): Promise<{ contractId: string; rawToken: string }> {
    const draftRes = await saveContractDraftAction(
      {
        projectId: testProjectId,
        clientId: testClientId,
        templateId: testTemplateId,
        title: 'Wedding Photography Agreement — Emma Watson',
        locale: 'en',
        clauses: 'Agreement between {{studio.name}} and {{client.name}} for {{package.name}}.',
      },
      dbClient,
    );
    if (!draftRes.success) throw new Error(draftRes.error);

    const sendRes = await sendContractAction(
      {
        contractId: draftRes.data.id,
        validityDays: 14,
      },
      dbClient,
    );
    if (!sendRes.success) throw new Error(sendRes.error);

    // Clear owner session cookie to simulate unauthenticated public client
    mockCookiesStore.clear();

    return {
      contractId: sendRes.data.contractId,
      rawToken: sendRes.data.token,
    };
  }

  function invokeSignByToken(payload: unknown, overrideIp?: string) {
    const clientIp = overrideIp ?? mockHeadersStore.get('x-forwarded-for') ?? 'unknown';
    const userAgent = mockHeadersStore.get('user-agent') ?? null;
    return signContractByToken(payload, { clientIp, userAgent }, dbClient);
  }

  describe('AC-3: signContractByToken in pre_signed countersignature mode', () => {
    it('AC-3: immediately executes contract, seals PDF with SHA-256, advances project to booked, marks checklist task, queues emails, and records audit/timeline without PII in audit', async () => {
      const { contractId, rawToken } = await createAndSendContract();

      mockHeadersStore.set('x-forwarded-for', '192.0.2.123');
      mockHeadersStore.set('user-agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)');

      const signRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma.signed@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });

      expect(signRes.success).toBe(true);
      if (!signRes.success) throw new Error(signRes.error);

      expect(signRes.data.contractId).toBe(contractId);
      expect(signRes.data.status).toBe('signed');
      expect(signRes.data.pdfAvailable).toBe(true);
      expect(signRes.data.studioSignedAt).not.toBeNull();

      // Verify DB contract record
      const [updatedContract] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, contractId));

      expect(updatedContract?.status).toBe('signed');
      expect(updatedContract?.clientSignerName).toBe('Emma Watson');
      expect(updatedContract?.clientSignerEmail).toBe('emma.signed@example.com');
      expect(updatedContract?.clientSignatureType).toBe('typed');
      expect(updatedContract?.clientIpAnonymized).toBe('192.0.2.0/24');
      expect(updatedContract?.clientUserAgent).toContain('Mozilla/5.0');
      expect(updatedContract?.studioSignerName).toBe('Elena Rostova');
      expect(updatedContract?.studioSignedAt).not.toBeNull();
      expect(updatedContract?.pdfStorageKey).toBeTruthy();
      expect(updatedContract?.pdfSha256).toMatch(/^[0-9a-f]{64}$/);

      // Verify PDF exists in private storage and passes SHA-256 checksum
      if (!updatedContract?.pdfStorageKey || !updatedContract.pdfSha256) {
        throw new Error('Missing PDF metadata');
      }
      const pdfBytes = await readContractPdf(
        updatedContract.pdfStorageKey,
        updatedContract.pdfSha256,
        {
          auth: {
            tokenSession: {
              contractId,
              tokenHash: updatedContract.tokenHash,
              client: dbClient,
            },
          },
          client: dbClient,
        },
        dbClient,
      );
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Verify project stage advanced from inquiry -> booked & checklist task completed
      const [updatedProject] = await dbClient
        .select()
        .from(projects)
        .where(eq(projects.id, testProjectId));
      expect(updatedProject?.stageId).toBe(bookedStageId);

      const [updatedTask] = await dbClient
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, contractChecklistTaskId));
      expect(updatedTask?.isCompleted).toBe(true);

      // Verify confirmation emails enqueued (client + owner + initial contract_sent = 3)
      const outboxRows = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, contractId));
      expect(outboxRows.some((r) => r.kind === 'contract_signed_client')).toBe(true);
      expect(outboxRows.some((r) => r.kind === 'contract_signed_owner')).toBe(true);

      // Verify timeline events
      const timelineRows = await dbClient
        .select()
        .from(clientTimelineEvents)
        .where(eq(clientTimelineEvents.clientId, testClientId));
      expect(timelineRows.some((t) => t.type === 'contract.signed_by_client')).toBe(true);
      expect(timelineRows.some((t) => t.type === 'contract.countersigned')).toBe(true);

      // Verify audit events contain ZERO PII (no signer name, email, or signature payload)
      const auditRows = await dbClient
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.targetId, contractId));
      const signedAudit = auditRows.find((a) => a.action === 'contract.signed_by_client');
      expect(signedAudit).toBeDefined();
      expect(JSON.stringify(signedAudit?.metadata)).not.toContain('Emma Watson');
      expect(JSON.stringify(signedAudit?.metadata)).not.toContain('emma.signed@example.com');
      expect(auditRows.some((a) => a.action === 'contract.countersigned')).toBe(true);
    });

    it('AC-3: anonymizes IPv6 addresses to /48 subnet and rejects replay attempts after signing', async () => {
      const { rawToken } = await createAndSendContract();

      mockHeadersStore.set('x-forwarded-for', '2001:db8:85a3:1234:5678:8a2e:370:7334');

      const firstSign = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(firstSign.success).toBe(true);

      const [contractRow] = await dbClient.select().from(contracts);
      expect(contractRow?.clientIpAnonymized).toBe('2001:db8:85a3::/48');

      // Replay attempt with same token must be rejected
      const replaySign = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(replaySign.success).toBe(false);
      if (!replaySign.success) {
        expect(replaySign.code).toBe('ALREADY_SIGNED');
      }
    });
  });

  describe('AC-4: signContractByToken in explicit countersignature mode', () => {
    it('AC-4: transitions to signed_by_client, records client signature metadata, and queues owner countersign alert without generating final PDF yet', async () => {
      await dbClient
        .update(studioSettings)
        .set({ contract_countersignature_mode: 'explicit' })
        .where(eq(studioSettings.id, studioSettingsId));

      const { contractId, rawToken } = await createAndSendContract();
      mockHeadersStore.set('x-forwarded-for', '203.0.113.45');

      const signRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });

      expect(signRes.success).toBe(true);
      if (!signRes.success) throw new Error(signRes.error);

      expect(signRes.data.status).toBe('signed_by_client');
      expect(signRes.data.pdfAvailable).toBe(false);
      expect(signRes.data.studioSignedAt).toBeNull();

      const [updated] = await dbClient.select().from(contracts).where(eq(contracts.id, contractId));

      expect(updated?.status).toBe('signed_by_client');
      expect(updated?.studioSignedAt).toBeNull();
      expect(updated?.pdfStorageKey).toBeNull();
      expect(updated?.clientIpAnonymized).toBe('203.0.113.0/24');

      // Project should NOT advance to booked until studio countersigns
      const [proj] = await dbClient.select().from(projects).where(eq(projects.id, testProjectId));
      expect(proj?.stageId).toBe(inquiryStageId);

      // Owner alert email queued, client signed PDF email NOT queued yet
      const outboxRows = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, contractId));
      expect(outboxRows.some((r) => r.kind === 'contract_signed_owner')).toBe(true);
      expect(outboxRows.some((r) => r.kind === 'contract_signed_client')).toBe(false);
    });
  });

  describe('AC-5: Expired, revoked, and non-existent token rejections', () => {
    it('AC-5: rejects expired, revoked, and non-existent tokens in signContractByToken', async () => {
      const { contractId, rawToken } = await createAndSendContract();

      // 1. Non-existent token
      const missingFixture = 'non-existent-fixture-0000000000000000';
      const missingRes = await invokeSignByToken({
        token: missingFixture,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(missingRes.success).toBe(false);
      if (!missingRes.success) expect(missingRes.code).toBe('NOT_FOUND');

      // 2. Expired token
      const past = new Date(Date.now() - 60_000);
      await dbClient
        .update(contracts)
        .set({ validUntil: past })
        .where(eq(contracts.id, contractId));

      const expiredRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(expiredRes.success).toBe(false);
      if (!expiredRes.success) expect(expiredRes.code).toBe('EXPIRED');

      // Restore validUntil, then revoke token as owner
      await dbClient
        .update(contracts)
        .set({ validUntil: new Date(Date.now() + 86_400_000) })
        .where(eq(contracts.id, contractId));

      mockCookiesStore.set(SESSION_COOKIE_NAME, sessionToken);
      const revokeRes = await revokeContractTokenAction({ contractId }, dbClient);
      expect(revokeRes.success).toBe(true);
      mockCookiesStore.clear();

      // Old token fails
      const oldTokenRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(oldTokenRes.success).toBe(false);

      // Even rotated token fails while tokenRevokedAt is set
      if (revokeRes.success) {
        const revokedNewTokenRes = await invokeSignByToken({
          token: revokeRes.data.newToken,
          signerName: 'Emma Watson',
          signerEmail: 'emma@example.com',
          signatureType: 'typed',
          signatureData: 'Emma Watson',
          consentConfirmed: true,
        });
        expect(revokedNewTokenRes.success).toBe(false);
        if (!revokedNewTokenRes.success) expect(revokedNewTokenRes.code).toBe('REVOKED');
      }
    });

    it('AC-2 / Security: rejects drawn PNG signature payload if invalid PNG magic bytes or XSS attempted', async () => {
      const { rawToken } = await createAndSendContract();
      const validPng = createValidDrawnPngDataUri();
      expect(validPng.startsWith('data:image/png;base64,')).toBe(true);

      const xssRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'drawn',
        signatureData: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+',
        consentConfirmed: true,
      });
      expect(xssRes.success).toBe(false);
      if (!xssRes.success) expect(xssRes.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('AC-6 & AC-7: Sealed PDF download endpoint (/c/[token]/pdf) & Rate Limiting', () => {
    it('AC-7: streams sealed PDF with application/pdf and security headers after SHA-256 verification, and rejects tampered storage bytes', async () => {
      const { contractId, rawToken } = await createAndSendContract();

      // Before signing -> 404
      const preSignReq = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
        headers: { 'x-forwarded-for': '198.51.100.10' },
      });
      const preSignRes = await downloadSignedContractPdf(preSignReq, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(preSignRes.status).toBe(404);

      // Sign contract in pre_signed mode (typed signature; PDF generated deterministically)
      const signRes = await invokeSignByToken(
        {
          token: rawToken,
          signerName: 'Emma Watson',
          signerEmail: 'emma@example.com',
          signatureType: 'typed',
          signatureData: 'Emma Watson',
          consentConfirmed: true,
        },
        '198.51.100.10',
      );
      expect(signRes.success).toBe(true);

      // Access /c/[token]/pdf
      const pdfReq = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
        headers: { 'x-forwarded-for': '198.51.100.11' },
      });
      const pdfRes = await downloadSignedContractPdf(pdfReq, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });

      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
      expect(pdfRes.headers.get('content-disposition')).toContain('.pdf');
      expect(pdfRes.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(pdfRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(pdfRes.headers.get('set-cookie')).toBeNull();

      const bodyBuf = Buffer.from(await pdfRes.arrayBuffer());
      expect(bodyBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Tamper with stored PDF file on disk and verify integrity check fails closed
      const [contractRow] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, contractId));
      if (!contractRow?.pdfStorageKey) throw new Error('Missing storage key');

      const storedPath = path.join(tempStorageDir, contractRow.pdfStorageKey);
      await fs.writeFile(storedPath, Buffer.from('%PDF-1.4 tampered content'));

      const tamperedReq = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
        headers: { 'x-forwarded-for': '198.51.100.12' },
      });
      const tamperedRes = await downloadSignedContractPdf(tamperedReq, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(tamperedRes.status).toBe(500);

      // Localized /en/c/[token]/pdf re-export behaves identically (tampered -> 500)
      const localizedTamperedRes = await downloadLocalizedSignedContractPdf(tamperedReq, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(localizedTamperedRes.status).toBe(500);

      // Missing file on disk -> 404 ContractDocumentNotFoundError
      await fs.rm(storedPath, { force: true });
      const missingFileRes = await downloadSignedContractPdf(tamperedReq, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(missingFileRes.status).toBe(404);

      // Empty/oversized token -> 404
      const emptyTokenRes = await downloadSignedContractPdf(tamperedReq, {
        params: Promise.resolve({ token: '' }),
        client: dbClient,
      });
      expect(emptyTokenRes.status).toBe(404);

      // Broken DB client -> fail-closed 503 Service Unavailable
      const brokenClient = {
        insert: () => {
          throw new Error('DB down');
        },
      } as unknown as DbClient;
      const unavailableRes = await downloadSignedContractPdf(tamperedReq, {
        params: Promise.resolve({ token: rawToken }),
        client: brokenClient,
      });
      expect(unavailableRes.status).toBe(503);
    });

    it('AC-6: allows 30 requests/minute per IP subnet on /c/[token]/pdf and returns HTTP 429 on 31st request', async () => {
      const { rawToken } = await createAndSendContract();

      const signRes = await invokeSignByToken(
        {
          token: rawToken,
          signerName: 'Emma Watson',
          signerEmail: 'emma@example.com',
          signatureType: 'typed',
          signatureData: 'Emma Watson',
          consentConfirmed: true,
        },
        '192.0.2.55',
      );
      expect(signRes.success).toBe(true);

      // Use isolated IP for rate limit test
      for (let i = 1; i <= 30; i++) {
        const req = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
          headers: { 'x-forwarded-for': '198.51.100.77' },
        });
        const res = await downloadSignedContractPdf(req, {
          params: Promise.resolve({ token: rawToken }),
          client: dbClient,
        });
        expect(res.status).toBe(200);
      }

      // 31st request from same /24 subnet gets HTTP 429
      const req31 = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
        headers: { 'x-forwarded-for': '198.51.100.200' },
      });
      const res31 = await downloadSignedContractPdf(req31, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(res31.status).toBe(429);
      expect(await res31.text()).toBe('Too Many Requests');

      // Different IP subnet still succeeds
      const reqOther = new NextRequest(`http://localhost:3000/c/${rawToken}/pdf`, {
        headers: { 'x-forwarded-for': '203.0.113.99' },
      });
      const resOther = await downloadSignedContractPdf(reqOther, {
        params: Promise.resolve({ token: rawToken }),
        client: dbClient,
      });
      expect(resOther.status).toBe(200);
    });

    it('I1-S02 / I1-S03 / I1-V02 / I1-S04: records unknown IP safely, rejects signContractByToken with RATE_LIMITED after 30 attempts, and logs warning + returns SERVICE_UNAVAILABLE on rate-limiter DB error', async () => {
      const { contractId, rawToken } = await createAndSendContract();

      // I1-S02: when proxy IP is unresolvable, records 'unknown' instead of '127.0.0.1'
      const unknownSignRes = await invokeSignByToken({
        token: rawToken,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(unknownSignRes.success).toBe(true);
      const [row] = await dbClient.select().from(contracts).where(eq(contracts.id, contractId));
      expect(row?.clientIpAnonymized).toBe('unknown');

      // I1-S03 / I1-V02: Exhaust 30 attempts on dedicated /24 subnet, then 31st call returns RATE_LIMITED
      for (let i = 1; i <= 30; i++) {
        const res = await signContractByToken(
          {
            token: 'missing-token-rate-limit-check-0000',
            signerName: 'Emma Watson',
            signerEmail: 'emma@example.com',
            signatureType: 'typed',
            signatureData: 'Emma Watson',
            consentConfirmed: true,
          },
          { clientIp: '198.51.100.88', userAgent: null },
          dbClient,
        );
        expect(res.success).toBe(false);
        if (!res.success) expect(res.code).toBe('NOT_FOUND');
      }

      const throttledRes = await signContractByToken(
        {
          token: rawToken,
          signerName: 'Emma Watson',
          signerEmail: 'emma@example.com',
          signatureType: 'typed',
          signatureData: 'Emma Watson',
          consentConfirmed: true,
        },
        { clientIp: '198.51.100.89', userAgent: null },
        dbClient,
      );
      expect(throttledRes.success).toBe(false);
      if (!throttledRes.success) expect(throttledRes.code).toBe('RATE_LIMITED');

      // I1-S04: Broken DB client fails closed with SERVICE_UNAVAILABLE and logs structured warning
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const brokenClient = {
        insert: () => {
          throw new Error('DB down');
        },
      } as unknown as DbClient;

      const unavailableRes = await signContractByToken(
        {
          token: rawToken,
          signerName: 'Emma Watson',
          signerEmail: 'emma@example.com',
          signatureType: 'typed',
          signatureData: 'Emma Watson',
          consentConfirmed: true,
        },
        { clientIp: '203.0.113.55', userAgent: null },
        brokenClient,
      );
      expect(unavailableRes.success).toBe(false);
      if (!unavailableRes.success) expect(unavailableRes.code).toBe('SERVICE_UNAVAILABLE');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'CONTRACT_RATE_LIMIT_UNAVAILABLE' }),
        expect.any(String),
      );
      warnSpy.mockRestore();
    });
  });
});
