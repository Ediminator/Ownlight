import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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
import { getProjectDetail, createProject } from '@/server/projects/service';
import { getInitialPipelineStage } from '@/server/projects/stages';
import { user } from '@/server/db/schema/auth';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { portalLinks, portalMessages } from '@/server/db/schema/portal';
import type { DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { eq } from 'drizzle-orm';
import {
  getOrCreatePortalLinkAction,
  rotatePortalLinkAction,
  revokePortalLinkAction,
  updatePortalLinkSettingsAction,
  sendOwnerPortalMessageAction,
  markPortalMessagesReadByOwnerAction,
} from '@/server/portal/actions';

describe('TASK-0112: getProjectDetail() Portal Integration', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUserId: string;
  let testClientId: string;
  let testProjectId: string;

  beforeEach(async () => {
    vi.stubEnv(
      'ENCRYPTION_KEY',
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    );
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    ownerUserId = generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      role: 'owner',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const session = await createSession(ownerUserId, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, session.token);

    await getInitialPipelineStage(dbClient);

    testClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: testClientId,
      displayName: 'Clara & Lukas',
      kind: 'person',
      preferredLocale: 'en',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastActivityAt: new Date(),
    });

    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Clara',
      familyName: 'Meyer',
      email: 'clara@example.org',
      emailNormalized: 'clara@example.org',
      isPrimary: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const projectRes = await createProject(
      {
        clientId: testClientId,
        title: 'Clara & Lukas Wedding',
        projectTypeKey: 'wedding',
      },
      ownerUserId,
      dbClient,
    );
    if (!projectRes.success) throw new Error('Failed to create test project');
    testProjectId = projectRes.data.projectId;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await testDb.destroy();
  });

  it('AC-1, AC-2: getProjectDetail returns null portalLink initially, decrypted URL when active, and strictly null portalUrl when revoked/disabled/expired', async () => {
    const initialDetail = await getProjectDetail(testProjectId, dbClient);
    expect(initialDetail).not.toBeNull();
    expect(initialDetail?.portalLink).toBeNull();
    expect(initialDetail?.portalMessages).toEqual([]);
    expect(initialDetail?.unreadPortalMessagesCount).toBe(0);

    // Create active link
    const created = await getOrCreatePortalLinkAction(testProjectId, dbClient);
    expect(created.success).toBe(true);
    if (!created.success) return;

    const activeDetail = await getProjectDetail(testProjectId, dbClient);
    expect(activeDetail?.portalLink).not.toBeNull();
    expect(activeDetail?.portalLink?.status).toBe('active');
    expect(activeDetail?.portalLink?.portalUrl).toBe(created.data.portalUrl);
    expect(activeDetail?.portalLink?.portalUrl).toMatch(/^\/portal\/[A-Za-z0-9_-]+$/);

    // Rotate link -> URL updates
    const rotated = await rotatePortalLinkAction(testProjectId, dbClient);
    expect(rotated.success).toBe(true);
    if (!rotated.success) return;
    expect(rotated.data.portalUrl).not.toBe(created.data.portalUrl);

    const rotatedDetail = await getProjectDetail(testProjectId, dbClient);
    expect(rotatedDetail?.portalLink?.status).toBe('active');
    expect(rotatedDetail?.portalLink?.portalUrl).toBe(rotated.data.portalUrl);

    // Expired link -> portalUrl strictly null
    await updatePortalLinkSettingsAction(
      testProjectId,
      { expiresAt: new Date(Date.now() - 60_000) },
      dbClient,
    );
    const expiredDetail = await getProjectDetail(testProjectId, dbClient);
    expect(expiredDetail?.portalLink?.status).toBe('expired');
    expect(expiredDetail?.portalLink?.portalUrl).toBeNull();

    // Re-enable future expiry -> active again
    await updatePortalLinkSettingsAction(
      testProjectId,
      { expiresAt: new Date(Date.now() + 86_400_000) },
      dbClient,
    );
    const restoredDetail = await getProjectDetail(testProjectId, dbClient);
    expect(restoredDetail?.portalLink?.status).toBe('active');
    expect(restoredDetail?.portalLink?.portalUrl).toBe(rotated.data.portalUrl);

    // Disabled link (without revokedAt) -> portalUrl strictly null
    await dbClient
      .update(portalLinks)
      .set({ isEnabled: false })
      .where(eq(portalLinks.projectId, testProjectId));
    const disabledDetail = await getProjectDetail(testProjectId, dbClient);
    expect(disabledDetail?.portalLink?.status).toBe('disabled');
    expect(disabledDetail?.portalLink?.portalUrl).toBeNull();

    // Revoked link -> portalUrl strictly null
    const revoked = await revokePortalLinkAction(testProjectId, dbClient);
    expect(revoked.success).toBe(true);
    const revokedDetail = await getProjectDetail(testProjectId, dbClient);
    expect(revokedDetail?.portalLink?.status).toBe('revoked');
    expect(revokedDetail?.portalLink?.portalUrl).toBeNull();
  });

  it('AC-3: getProjectDetail returns chronological portalMessages and accurate unreadPortalMessagesCount', async () => {
    const t1 = new Date(Date.now() - 120_000);
    const t2 = new Date(Date.now() - 60_000);

    await dbClient.insert(portalMessages).values([
      {
        id: generateUuidV7(),
        projectId: testProjectId,
        clientId: testClientId,
        authorRole: 'client',
        contactId: null,
        body: 'First client message',
        readByOwnerAt: null,
        readByClientAt: t1,
        createdAt: t1,
      },
      {
        id: generateUuidV7(),
        projectId: testProjectId,
        clientId: testClientId,
        authorRole: 'client',
        contactId: null,
        body: 'Second client message',
        readByOwnerAt: null,
        readByClientAt: t2,
        createdAt: t2,
      },
    ]);

    const replyRes = await sendOwnerPortalMessageAction(
      testProjectId,
      'Owner reply message',
      dbClient,
    );
    expect(replyRes.success).toBe(true);

    const beforeRead = await getProjectDetail(testProjectId, dbClient);
    expect(beforeRead?.unreadPortalMessagesCount).toBe(2);
    expect(beforeRead?.portalMessages?.map((m) => m.body)).toEqual([
      'First client message',
      'Second client message',
      'Owner reply message',
    ]);

    const markRes = await markPortalMessagesReadByOwnerAction(testProjectId, dbClient);
    expect(markRes.success).toBe(true);

    const afterRead = await getProjectDetail(testProjectId, dbClient);
    expect(afterRead?.unreadPortalMessagesCount).toBe(0);
  });
});
