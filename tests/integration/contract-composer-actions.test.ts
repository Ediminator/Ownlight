import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { proposals, proposalLineItems } from '@/server/db/schema/proposals';
import { packages, packageIncludedItems } from '@/server/db/schema/packages';
import { contractTemplates, contracts } from '@/server/db/schema/contracts';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { resetEphemeralTestOutboxKeyForTests } from '@/server/contracts/token';
import {
  getAcceptedProposalForContractAction,
  saveContractDraftAction,
  sendContractAction,
  countersignContractAction,
} from '@/server/contracts/actions';

describe('TASK-0069: Contract Composer Server Actions Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUserId: string;
  let testClientId: string;
  let testProjectId: string;
  let testTemplateId: string;
  let testProposalId: string;
  let tempStorageDir: string;
  const origStorageDir = process.env.CONTRACTS_STORAGE_DIR;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetEphemeralTestOutboxKeyForTests();

    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-contracts-0069-'));
    process.env.CONTRACTS_STORAGE_DIR = tempStorageDir;

    await seedDefaultPipelineStages(dbClient);
    const [inquiryStage] = await dbClient
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.key, 'inquiry'))
      .limit(1);
    if (!inquiryStage) throw new Error('Inquiry stage missing');

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Lumière Photography',
      default_locale: 'en',
      timezone: 'UTC',
      currency: 'EUR',
      mfa_required: false,
      contract_signatory_name: 'Elena Rostova',
      contract_signatory_title: 'Studio Owner',
      contract_countersignature_mode: 'explicit',
      studio_email: 'studio@example.com',
    });

    ownerUserId = generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Elena Rostova',
      email: 'owner@example.com',
      role: 'owner',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const sessionRecord = await createSession(ownerUserId, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionRecord.token);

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
      isPrimary: true,
    });

    testProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: testProjectId,
      clientId: testClientId,
      stageId: inquiryStage.id,
      title: 'Emma & Liam Wedding',
      projectTypeKey: 'wedding',
      currency: 'EUR',
      priceMinor: 305000,
    });

    testTemplateId = generateUuidV7();
    await dbClient.insert(contractTemplates).values({
      id: testTemplateId,
      name: 'Wedding Photography Agreement',
      slug: 'wedding-photography-agreement',
      projectTypeKey: 'wedding',
      contentEn:
        'Agreement for {{client.name}} — Package: {{package.name}}, Total: {{package.total}}',
      contentDe: 'Vertrag für {{client.name}} — Paket: {{package.name}}, Gesamt: {{package.total}}',
      isDefault: true,
      isActive: true,
    });

    const pkgId = generateUuidV7();
    await dbClient.insert(packages).values({
      id: pkgId,
      name: 'Intimate Wedding Story',
      slug: 'intimate-wedding-story',
      projectTypeKey: 'wedding',
      basePriceMinor: 280000,
      currency: 'EUR',
      taxRateBasisPoints: 1900,
      isActive: true,
    });
    await dbClient.insert(packageIncludedItems).values({
      id: generateUuidV7(),
      packageId: pkgId,
      title: '8 Hours Continuous Coverage',
      quantity: 1,
      position: 0,
    });

    testProposalId = generateUuidV7();
    await dbClient.insert(proposals).values({
      id: testProposalId,
      projectId: testProjectId,
      clientId: testClientId,
      title: 'Wedding Proposal',
      status: 'accepted',
      version: 1,
      currency: 'EUR',
      subtotalMinor: 256303,
      taxMinor: 48697,
      totalMinor: 305000,
      pricesIncludeTax: true,
      isKleinunternehmer: false,
      tokenHash: '0'.repeat(64),
      acceptedAt: new Date('2026-05-01T10:00:00Z'),
      acceptedByName: 'Emma Watson',
      acceptedByEmail: 'emma@example.com',
    });
    await dbClient.insert(proposalLineItems).values([
      {
        id: generateUuidV7(),
        proposalId: testProposalId,
        packageId: pkgId,
        itemType: 'base_package',
        name: 'Intimate Wedding Story',
        unitPriceMinor: 280000,
        quantity: 1,
        taxRateBasisPoints: 1900,
        isOptional: false,
        isSelected: true,
        position: 0,
      },
      {
        id: generateUuidV7(),
        proposalId: testProposalId,
        itemType: 'addon',
        name: 'Extra Photography Hour',
        unitPriceMinor: 25000,
        quantity: 1,
        taxRateBasisPoints: 1900,
        isOptional: true,
        isSelected: true,
        position: 1,
      },
    ]);
  });

  afterEach(async () => {
    process.env.CONTRACTS_STORAGE_DIR = origStorageDir;
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  it('AC-1: getAcceptedProposalForContractAction returns accepted proposal summary for authenticated owner', async () => {
    const res = await getAcceptedProposalForContractAction({ projectId: testProjectId }, dbClient);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data?.proposalId).toBe(testProposalId);
      expect(res.data?.packageName).toBe('Intimate Wedding Story');
      expect(res.data?.includedItems).toEqual(['8 Hours Continuous Coverage']);
      expect(res.data?.selectedAddons).toHaveLength(1);
      expect(res.data?.totalMinor).toBe(305000);
    }
  });

  it('AC-4, AC-5, AC-6: full draft -> send -> client-signed -> studio countersign lifecycle', async () => {
    // 1. Save draft
    const draftRes = await saveContractDraftAction(
      {
        projectId: testProjectId,
        clientId: testClientId,
        templateId: testTemplateId,
        proposalId: testProposalId,
        title: 'Emma & Liam Wedding Contract',
        locale: 'en',
        renderedBody:
          'Agreement for {{client.name}} — Package: {{package.name}}, Notes: {{project.notes}}, Total: {{package.total}}',
        mergeValuesSnapshot: {
          'project.notes': 'Custom sunset shoot note',
        },
      },
      dbClient,
    );
    expect(draftRes.success).toBe(true);
    if (!draftRes.success) return;
    expect(draftRes.data.status).toBe('draft');

    // 2. Send contract
    const sendRes = await sendContractAction(
      {
        contractId: draftRes.data.id,
        validityDays: 14,
        mergeData: { 'project.notes': 'Custom sunset shoot note' },
      },
      dbClient,
    );
    expect(sendRes.success).toBe(true);
    if (!sendRes.success) return;
    expect(sendRes.data.contractNumber).toMatch(/^CTR-\d{4}-\d{4}$/);

    // Simulate client signing in explicit mode
    await dbClient
      .update(contracts)
      .set({
        status: 'signed_by_client',
        clientSignedAt: new Date('2026-06-02T12:00:00Z'),
        clientSignerName: 'Emma Watson',
        clientSignerEmail: 'emma@example.com',
        clientSignatureType: 'typed',
        clientSignatureData: 'Emma Watson',
      })
      .where(eq(contracts.id, draftRes.data.id));

    // 3. Countersign
    const csRes = await countersignContractAction(
      {
        contractId: draftRes.data.id,
        studioSignerName: 'Elena Rostova',
        studioSignerTitle: 'Studio Owner',
      },
      dbClient,
    );
    expect(csRes.success).toBe(true);
    if (csRes.success) {
      expect(csRes.data.status).toBe('signed');
      expect(csRes.data.pdfSha256).toHaveLength(64);
    }
  });

  it('AC-7 (Security): rejects unauthenticated calls to getAcceptedProposalForContractAction and saveContractDraftAction', async () => {
    mockCookiesStore.clear();

    const bridgeRes = await getAcceptedProposalForContractAction(
      { projectId: testProjectId },
      dbClient,
    );
    expect(bridgeRes.success).toBe(false);
    if (!bridgeRes.success) {
      expect(bridgeRes.code).toBe('UNAUTHENTICATED');
    }

    const draftRes = await saveContractDraftAction(
      {
        projectId: testProjectId,
        title: 'Unauthorized Contract',
        locale: 'en',
        renderedBody: 'Unauthorized body',
      },
      dbClient,
    );
    expect(draftRes.success).toBe(false);
    if (!draftRes.success) {
      expect(draftRes.code).toBe('UNAUTHENTICATED');
    }
  });
});
