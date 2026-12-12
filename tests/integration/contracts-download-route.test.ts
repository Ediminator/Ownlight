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
import { clients, clientContacts } from '@/server/db/schema/clients';
import { projects, pipelineStages, projectTasks } from '@/server/db/schema/projects';
import { contracts, contractTemplates } from '@/server/db/schema/contracts';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { createApiKey } from '@/server/auth/api-keys';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import {
  saveContractDraftAction,
  sendContractAction,
  revokeContractTokenAction,
  countersignContractAction,
  getContractSigningLinkAction,
} from '@/server/contracts/actions';
import { signContractByToken } from '@/server/contracts/service';
import { resetEphemeralTestOutboxKeyForTests } from '@/server/contracts/token';
import { syncProjectOnContractSigned } from '@/server/contracts/project-sync';
import { getProjectDetail } from '@/server/projects/service';
import { GET as getContractPdfRoute } from '@/app/api/contracts/[id]/pdf/route';

describe('TASK-0071: Authenticated Contract PDF Download Route, Signing Link Action & Stage Auto-Transition Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let ownerSessionToken: string;
  let clientPortalUserId: string;
  let clientSessionToken: string;
  let testClientId: string;
  let testProjectId: string;
  let testTemplateId: string;
  let inquiryStageId: string;
  let tempStorageDir: string;
  const origStorageDir = process.env.CONTRACTS_STORAGE_DIR;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetEphemeralTestOutboxKeyForTests();

    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-contracts-0071-'));
    process.env.CONTRACTS_STORAGE_DIR = tempStorageDir;

    await seedDefaultPipelineStages(dbClient);
    const [inquiryStage] = await dbClient
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.key, 'inquiry'))
      .limit(1);
    if (!inquiryStage) throw new Error('Inquiry stage not found');
    inquiryStageId = inquiryStage.id;

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Solstice Light Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      contract_signatory_name: 'Elena Vance',
      contract_signatory_title: 'Studio Owner',
      contract_countersignature_mode: 'pre_signed',
      studio_email: 'studio@example.org',
    });

    const [insertedOwner] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Elena Vance',
        email: 'owner@example.org',
        role: 'owner',
        emailVerified: true,
      })
      .returning();
    if (!insertedOwner) throw new Error('Failed to create owner user');
    ownerUser = insertedOwner;

    const ownerSession = await createSession(ownerUser.id, dbClient);
    ownerSessionToken = ownerSession.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const [insertedClientUser] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Client Portal User',
        email: 'client-user@example.com',
        role: 'client',
        emailVerified: true,
      })
      .returning();
    if (!insertedClientUser) throw new Error('Failed to create non-owner user');
    clientPortalUserId = insertedClientUser.id;
    const clientSession = await createSession(clientPortalUserId, dbClient);
    clientSessionToken = clientSession.token;

    const [insertedClient] = await dbClient
      .insert(clients)
      .values({
        id: generateUuidV7(),
        kind: 'person',
        displayName: 'Clara & Lukas Meyer',
        preferredLocale: 'en',
      })
      .returning();
    if (!insertedClient) throw new Error('Failed to create client');
    testClientId = insertedClient.id;

    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Clara',
      familyName: 'Meyer',
      email: 'clara.meyer@example.com',
      isPrimary: true,
    });

    const [insertedProject] = await dbClient
      .insert(projects)
      .values({
        id: generateUuidV7(),
        clientId: testClientId,
        stageId: inquiryStageId,
        title: 'Meyer Autumn Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 280000,
      })
      .returning();
    if (!insertedProject) throw new Error('Failed to create project');
    testProjectId = insertedProject.id;

    const [insertedTemplate] = await dbClient
      .insert(contractTemplates)
      .values({
        id: generateUuidV7(),
        name: 'Standard Wedding Contract',
        slug: 'standard-wedding-contract',
        projectTypeKey: 'wedding',
        contentEn: '# Wedding Contract\n\nClient: {{client.name}}\nProject: {{project.title}}',
        contentDe: '# Hochzeitsvertrag\n\nKund:in: {{client.name}}\nProjekt: {{project.title}}',
        isDefault: true,
        isActive: true,
      })
      .returning();
    if (!insertedTemplate) throw new Error('Failed to create template');
    testTemplateId = insertedTemplate.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origStorageDir === undefined) {
      delete process.env.CONTRACTS_STORAGE_DIR;
    } else {
      process.env.CONTRACTS_STORAGE_DIR = origStorageDir;
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  describe('AC-3 (R-A): GET /api/contracts/[id]/pdf', () => {
    it('AC-3 / I1-CI01: rejects unauthenticated requests with 401 and non-owner sessions or Bearer API keys (including wildcard admin keys) with 403', async () => {
      const draft = await saveContractDraftAction(
        { projectId: testProjectId, templateId: testTemplateId, title: 'Auth Check Contract' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      // 1. Unauthenticated (no cookie, no bearer)
      mockCookiesStore.clear();
      const unauthReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`);
      const unauthRes = await getContractPdfRoute(unauthReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('cache-control')).toBe('no-store, max-age=0');

      // 2. Authenticated as non-owner user -> 403
      mockCookiesStore.set(SESSION_COOKIE_NAME, clientSessionToken);
      const nonOwnerReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${clientSessionToken}` },
      });
      const nonOwnerRes = await getContractPdfRoute(nonOwnerReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(nonOwnerRes.status).toBe(403);

      // 3. API key lacking admin scope -> 403
      mockCookiesStore.clear();
      const limitedKey = await createApiKey({
        userId: ownerUser.id,
        name: 'Read Only Key',
        scopes: ['clients:read'],
        client: dbClient,
      });
      const limitedReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`, {
        headers: { authorization: `Bearer ${limitedKey.apiKey}` },
      });
      const limitedRes = await getContractPdfRoute(limitedReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(limitedRes.status).toBe(403);

      // 4. Wildcard admin API key -> 403 (I1-CI01 session-only enforcement per ADR-0006)
      const adminKey = await createApiKey({
        userId: ownerUser.id,
        name: 'Full Admin Key',
        scopes: ['*'],
        client: dbClient,
      });
      const adminKeyReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`, {
        headers: { authorization: `Bearer ${adminKey.apiKey}` },
      });
      const adminKeyRes = await getContractPdfRoute(adminKeyReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(adminKeyRes.status).toBe(403);
      const adminKeyBody = (await adminKeyRes.json()) as { code?: string };
      expect(adminKeyBody.code).toBe('FORBIDDEN');
    });

    it('AC-3: returns 400 for invalid UUID and 404 for missing or unsigned contracts', async () => {
      const badUuidReq = new NextRequest('http://localhost/api/contracts/not-a-uuid/pdf');
      const badUuidRes = await getContractPdfRoute(badUuidReq, {
        params: Promise.resolve({ id: 'not-a-uuid' }),
        client: dbClient,
      });
      expect(badUuidRes.status).toBe(400);

      const missingId = generateUuidV7();
      const missingReq = new NextRequest(`http://localhost/api/contracts/${missingId}/pdf`);
      const missingRes = await getContractPdfRoute(missingReq, {
        params: Promise.resolve({ id: missingId }),
        client: dbClient,
      });
      expect(missingRes.status).toBe(404);

      const draft = await saveContractDraftAction(
        { projectId: testProjectId, templateId: testTemplateId, title: 'Unsigned Contract' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const unsignedReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`);
      const unsignedRes = await getContractPdfRoute(unsignedReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(unsignedRes.status).toBe(404);
    });

    it('AC-3: verifies SHA-256 integrity, streams sealed PDF with inline filename=[contract_number].pdf, and rejects tampered files with 500', async () => {
      const draft = await saveContractDraftAction(
        { projectId: testProjectId, templateId: testTemplateId, title: 'Signed PDF Test' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      const signed = await signContractByToken(
        {
          token: sent.data.token,
          signerName: 'Clara Meyer',
          signerEmail: 'clara.meyer@example.com',
          signatureType: 'typed',
          signatureData: 'Clara Meyer',
          consentConfirmed: true,
        },
        { clientIp: '192.0.2.50', userAgent: 'Vitest/1.0' },
        dbClient,
      );
      expect(signed.success).toBe(true);

      // 1. Valid owner download via session cookie
      const okReq = new NextRequest(`http://localhost/api/contracts/${draft.data.id}/pdf`);
      const okRes = await getContractPdfRoute(okReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-type')).toBe('application/pdf');
      expect(okRes.headers.get('content-disposition')).toBe(
        `inline; filename="${sent.data.contractNumber}.pdf"`,
      );
      expect(okRes.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(okRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

      const pdfBytes = Buffer.from(await okRes.arrayBuffer());
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // 2. Tamper PDF on disk -> readContractPdf throws TamperedDocumentError -> 500
      const [row] = await dbClient
        .select({ pdfStorageKey: contracts.pdfStorageKey })
        .from(contracts)
        .where(eq(contracts.id, draft.data.id))
        .limit(1);
      if (!row?.pdfStorageKey) throw new Error('Missing pdfStorageKey');
      const fullPath = path.join(tempStorageDir, row.pdfStorageKey);
      await fs.writeFile(fullPath, Buffer.from('%PDF-1.4\nTAMPERED_BYTES'));

      const tamperedRes = await getContractPdfRoute(okReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(tamperedRes.status).toBe(500);

      // 3. Delete PDF file on disk -> 404
      await fs.rm(fullPath, { force: true });
      const deletedRes = await getContractPdfRoute(okReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(deletedRes.status).toBe(404);

      // 4. Unexpected storage read error (e.g. non-file directory at target path) -> 500
      await fs.mkdir(fullPath, { recursive: true });
      const unexpectedErrRes = await getContractPdfRoute(okReq, {
        params: Promise.resolve({ id: draft.data.id }),
        client: dbClient,
      });
      expect(unexpectedErrRes.status).toBe(500);
    });
  });

  describe('AC-2: getContractSigningLinkAction & getProjectDetail Contracts Assembly', () => {
    it('AC-2: resolves decrypted signing link for sent contracts without storing plaintext tokens and denies revoked/draft/unauthorized access', async () => {
      const draft = await saveContractDraftAction(
        { projectId: testProjectId, templateId: testTemplateId, title: 'Link Resolution Test' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      // Draft cannot return a signing link
      const draftLinkRes = await getContractSigningLinkAction(
        { contractId: draft.data.id },
        dbClient,
      );
      expect(draftLinkRes.success).toBe(false);
      if (!draftLinkRes.success) expect(draftLinkRes.code).toBe('INVALID_STATUS');

      // Send contract
      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      // Owner resolves signing link
      const linkRes = await getContractSigningLinkAction({ contractId: draft.data.id }, dbClient);
      expect(linkRes.success).toBe(true);
      if (linkRes.success) {
        expect(linkRes.data.token).toBe(sent.data.token);
        expect(linkRes.data.tokenUrl).toBe(`/c/${sent.data.token}`);
      }

      // getProjectDetail includes contracts array with resolved publicUrl
      const detail = await getProjectDetail(testProjectId, dbClient);
      expect(detail?.contracts?.length).toBe(1);
      expect(detail?.contracts?.[0]?.contractNumber).toBe(sent.data.contractNumber);
      expect(detail?.contracts?.[0]?.publicUrl).toBe(`/c/${sent.data.token}`);
      expect(detail?.contracts?.[0]?.pdfAvailable).toBe(false);

      // Revoke link -> action returns REVOKED and getProjectDetail hides publicUrl
      await revokeContractTokenAction({ contractId: draft.data.id }, dbClient);
      const revokedLinkRes = await getContractSigningLinkAction(
        { contractId: draft.data.id },
        dbClient,
      );
      expect(revokedLinkRes.success).toBe(false);
      if (!revokedLinkRes.success) expect(revokedLinkRes.code).toBe('REVOKED');

      const detailAfterRevoke = await getProjectDetail(testProjectId, dbClient);
      expect(detailAfterRevoke?.contracts?.[0]?.tokenRevokedAt).toBeInstanceOf(Date);
      expect(detailAfterRevoke?.contracts?.[0]?.publicUrl).toBeNull();

      // Unauthenticated request fails
      mockCookiesStore.clear();
      const unauthRes = await getContractSigningLinkAction({ contractId: draft.data.id }, dbClient);
      expect(unauthRes.success).toBe(false);
      if (!unauthRes.success) expect(unauthRes.code).toBe('UNAUTHENTICATED');
    });
  });

  describe('AC-4 (R-A): Stage Auto-Transition from Inquiry to Booked on Contract Execution', () => {
    it('AC-4: pre_signed client signing advances inquiry project to booked and marks contract checklist task completed', async () => {
      const taskId = generateUuidV7();
      await dbClient.insert(projectTasks).values({
        id: taskId,
        projectId: testProjectId,
        stageId: inquiryStageId,
        title: 'Countersign contract',
        isCompleted: false,
        order: 1,
      });

      const draft = await saveContractDraftAction(
        { projectId: testProjectId, templateId: testTemplateId, title: 'Auto Transition Contract' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      const signed = await signContractByToken(
        {
          token: sent.data.token,
          signerName: 'Clara Meyer',
          signerEmail: 'clara.meyer@example.com',
          signatureType: 'typed',
          signatureData: 'Clara Meyer',
          consentConfirmed: true,
        },
        { clientIp: '192.0.2.50', userAgent: 'Vitest/1.0' },
        dbClient,
      );
      expect(signed.success).toBe(true);
      if (signed.success) {
        expect(signed.data.status).toBe('signed');
      }

      const [updatedProject] = await dbClient
        .select({ stageKey: pipelineStages.key })
        .from(projects)
        .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
        .where(eq(projects.id, testProjectId))
        .limit(1);
      expect(updatedProject?.stageKey).toBe('booked');

      const [completedTask] = await dbClient
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, taskId))
        .limit(1);
      expect(completedTask?.isCompleted).toBe(true);
      expect(completedTask?.completedAt).toBeInstanceOf(Date);

      // getProjectDetail reflects pdfAvailable: true
      const detail = await getProjectDetail(testProjectId, dbClient);
      expect(detail?.contracts?.[0]?.status).toBe('signed');
      expect(detail?.contracts?.[0]?.pdfAvailable).toBe(true);
    });

    it('AC-4: explicit countersignature also advances inquiry project to booked and completes Contract Signed task', async () => {
      await dbClient.update(studioSettings).set({ contract_countersignature_mode: 'explicit' });

      const taskId = generateUuidV7();
      await dbClient.insert(projectTasks).values({
        id: taskId,
        projectId: testProjectId,
        stageId: inquiryStageId,
        title: 'Contract Signed',
        isCompleted: false,
        order: 1,
      });

      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Explicit Countersign Contract',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      // Client signs -> signed_by_client (still inquiry)
      const clientSigned = await signContractByToken(
        {
          token: sent.data.token,
          signerName: 'Clara Meyer',
          signerEmail: 'clara.meyer@example.com',
          signatureType: 'typed',
          signatureData: 'Clara Meyer',
          consentConfirmed: true,
        },
        { clientIp: '192.0.2.50', userAgent: 'Vitest/1.0' },
        dbClient,
      );
      expect(clientSigned.success).toBe(true);
      if (clientSigned.success) {
        expect(clientSigned.data.status).toBe('signed_by_client');
      }

      // Studio countersigns -> signed & inquiry->booked
      const countersigned = await countersignContractAction(
        { contractId: draft.data.id },
        dbClient,
      );
      expect(countersigned.success).toBe(true);
      if (countersigned.success) {
        expect(countersigned.data.status).toBe('signed');
        expect(countersigned.data.projectStageAdvanced).toBe(true);
      }

      const [updatedProject] = await dbClient
        .select({ stageKey: pipelineStages.key })
        .from(projects)
        .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
        .where(eq(projects.id, testProjectId))
        .limit(1);
      expect(updatedProject?.stageKey).toBe('booked');

      const [completedTask] = await dbClient
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, taskId))
        .limit(1);
      expect(completedTask?.isCompleted).toBe(true);

      // Idempotent call
      const idempotent = await syncProjectOnContractSigned(testProjectId, dbClient);
      expect(idempotent.advanced).toBe(false);

      // Missing project safely returns no-op
      const missingSync = await syncProjectOnContractSigned(generateUuidV7(), dbClient);
      expect(missingSync).toEqual({
        advanced: false,
        fromStageKey: null,
        toStageKey: null,
        completedTaskCount: 0,
      });
    });
  });
});
