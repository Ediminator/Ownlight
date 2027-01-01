import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';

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
        mockCookiesMap.set(name, value);
      },
      delete: (name: string) => {
        mockDeleteCookieCalls.push(name);
        mockCookiesMap.delete(name);
      },
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user, session } from '@/server/db/schema/auth';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects, shoots, shootLocations } from '@/server/db/schema/projects';
import { appointments } from '@/server/db/schema/calendar';
import { proposals, proposalLineItems } from '@/server/db/schema/proposals';
import { contracts } from '@/server/db/schema/contracts';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalSessions,
  portalMessages,
} from '@/server/db/schema/portal';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import {
  PORTAL_STANDARD_COOKIE_NAME,
  PortalExpiredError,
  PortalForbiddenError,
  PortalUnauthorizedError,
  resolvePortalSessionByToken,
  resolvePortalSessionByCookie,
} from '@/server/portal/service-auth';
import {
  hashPortalToken,
  PORTAL_MAGIC_LINK_PURPOSE,
  decryptPortalToken,
} from '@/server/portal/token';
import { inspectPortalMagicLink } from '@/server/portal/service';
import {
  getOrCreatePortalLinkAction,
  getProjectPortalOverviewAction,
  rotatePortalLinkAction,
  revokePortalLinkAction,
  updatePortalLinkSettingsAction,
  sendPortalInviteAction,
  sendOwnerPortalMessageAction,
  markPortalMessagesReadByOwnerAction,
} from '@/server/portal/actions';
import {
  requestPortalMagicLinkAction,
  exchangePortalMagicLinkAction,
  signOutPortalSessionAction,
  sendClientPortalMessageAction,
  markPortalMessagesReadByClientAction,
  acceptProposalFromPortalAction,
  signContractFromPortalAction,
  saveQuestionnaireDraftFromPortalAction,
  submitQuestionnaireFromPortalAction,
} from '@/server/portal/public-actions';
import { getPortalWorkspaceData } from '@/server/portal/workspace';
import {
  registerPortalExtensionProvider,
  resetPortalExtensionRegistry,
} from '@/server/portal/section-registry';
import { acceptProposalAction } from '@/server/proposals/public-actions';
import { signContractAction } from '@/server/contracts/actions';
import { readContractPdfByPortalSession } from '@/server/contracts/service';
import {
  saveQuestionnaireDraftAction,
  submitQuestionnaireAction,
} from '@/server/questionnaires/public-actions';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';

const MISSING_UUID = '0195b6c0-0000-7000-8000-000000009999';

function createValidDrawnPngDataUri(): string {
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

describe('TASK-0109 Integration: Portal Domain Services, Public Actions & E5/E6/E7 Adapters (AC-1..AC-4)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let tmpStorageDir: string;
  const origEncryptionKey = process.env.ENCRYPTION_KEY;
  const origContractsStorageDir = process.env.CONTRACTS_STORAGE_DIR;
  const origTrustProxy = process.env.TRUSTED_PROXY_COUNT;

  let studioSettingsId: string;
  let ownerUserId: string;
  let ownerSessionToken: string;
  let inquiryStageId: string;

  let clientAId: string;
  let contactAId: string;
  let projectAId: string;

  let clientBId: string;
  let contactBId: string;
  let projectBId: string;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    tmpStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ownlight-portal-svc-'));
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.CONTRACTS_STORAGE_DIR = tmpStorageDir;
    process.env.TRUSTED_PROXY_COUNT = '1';

    mockHeadersMap.clear();
    mockCookiesMap.clear();
    mockSetCookieCalls.length = 0;
    mockDeleteCookieCalls.length = 0;
    resetPortalExtensionRegistry();

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const inquiry = stages.find((s) => s.category === 'inquiry');
    if (!inquiry) throw new Error('Missing inquiry stage');
    inquiryStageId = inquiry.id;

    studioSettingsId = generateUuidV7();
    await dbClient.insert(studioSettings).values({
      id: studioSettingsId,
      studio_name: 'Nordlicht Atelier',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      contract_countersignature_mode: 'pre_signed',
      contract_signatory_name: 'Studio Owner',
      portal_brand_accent_hex: '#1D4ED8',
      portal_welcome_en: 'Welcome to your shoot hub.',
      portal_welcome_de: 'Willkommen in Ihrem Portal.',
      portal_magic_link_enabled_default: true,
      portal_default_expiry_days: 30,
    });

    ownerUserId = generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      role: 'owner',
    });

    ownerSessionToken = 'owner-test-session-token-task-0109';
    await dbClient.insert(session).values({
      id: generateUuidV7(),
      userId: ownerUserId,
      token: ownerSessionToken,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Client A + Project A
    clientAId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: clientAId,
      kind: 'person',
      displayName: 'Clara & Jonas',
      preferredLocale: 'en',
    });
    contactAId = generateUuidV7();
    await dbClient.insert(clientContacts).values({
      id: contactAId,
      clientId: clientAId,
      givenName: 'Clara',
      familyName: 'Meyer',
      email: 'clara@example.com',
      emailNormalized: 'clara@example.com',
      isPrimary: true,
    });
    projectAId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: projectAId,
      clientId: clientAId,
      stageId: inquiryStageId,
      title: 'Clara & Jonas Wedding',
      projectTypeKey: 'wedding',
      currency: 'EUR',
      notes: 'SECRET_OWNER_PROJECT_NOTE_A',
    });

    // Client B + Project B
    clientBId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: clientBId,
      kind: 'person',
      displayName: 'Lukas & Mia',
      preferredLocale: 'de',
    });
    contactBId = generateUuidV7();
    await dbClient.insert(clientContacts).values({
      id: contactBId,
      clientId: clientBId,
      givenName: 'Lukas',
      familyName: 'Schmidt',
      email: 'lukas@example.com',
      emailNormalized: 'lukas@example.com',
      isPrimary: true,
    });
    projectBId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: projectBId,
      clientId: clientBId,
      stageId: inquiryStageId,
      title: 'Lukas & Mia Portrait',
      projectTypeKey: 'portrait',
      currency: 'EUR',
      notes: 'SECRET_OWNER_PROJECT_NOTE_B',
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetPortalExtensionRegistry();
    if (origEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = origEncryptionKey;
    if (origContractsStorageDir === undefined) delete process.env.CONTRACTS_STORAGE_DIR;
    else process.env.CONTRACTS_STORAGE_DIR = origContractsStorageDir;
    if (origTrustProxy === undefined) delete process.env.TRUSTED_PROXY_COUNT;
    else process.env.TRUSTED_PROXY_COUNT = origTrustProxy;
    await fsp.rm(tmpStorageDir, { recursive: true, force: true });
    await testDb.destroy();
  });

  function signInAsOwner(): void {
    mockCookiesMap.set(SESSION_COOKIE_NAME, ownerSessionToken);
  }

  function signOutOwner(): void {
    mockCookiesMap.delete(SESSION_COOKIE_NAME);
  }

  it('AC-1: enforces owner auth and supports link create, overview, settings, invite, rotate, revoke, and owner messaging', async () => {
    signOutOwner();
    const unauthResults = await Promise.all([
      getOrCreatePortalLinkAction(projectAId, dbClient),
      getProjectPortalOverviewAction(projectAId, dbClient),
      rotatePortalLinkAction(projectAId, dbClient),
      revokePortalLinkAction(projectAId, dbClient),
      updatePortalLinkSettingsAction(projectAId, { magicLinkEnabled: false }, dbClient),
      sendPortalInviteAction(projectAId, dbClient),
      sendOwnerPortalMessageAction(projectAId, 'Hello', dbClient),
      markPortalMessagesReadByOwnerAction(projectAId, dbClient),
    ]);
    for (const r of unauthResults) {
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.code).toBe('UNAUTHENTICATED');
      }
    }

    // Non-owner authenticated session fails with FORBIDDEN
    const nonOwnerId = generateUuidV7();
    const nonOwnerToken = 'non-owner-session-token';
    await dbClient.insert(user).values({
      id: nonOwnerId,
      name: 'Guest User',
      email: 'guest@example.org',
      role: 'user',
    });
    await dbClient.insert(session).values({
      id: generateUuidV7(),
      userId: nonOwnerId,
      token: nonOwnerToken,
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockCookiesMap.set(SESSION_COOKIE_NAME, nonOwnerToken);
    const forbiddenResults = await Promise.all([
      getOrCreatePortalLinkAction(projectAId, dbClient),
      getProjectPortalOverviewAction(projectAId, dbClient),
      rotatePortalLinkAction(projectAId, dbClient),
      revokePortalLinkAction(projectAId, dbClient),
      updatePortalLinkSettingsAction(projectAId, { isEnabled: false }, dbClient),
      sendPortalInviteAction(projectAId, dbClient),
      sendOwnerPortalMessageAction(projectAId, 'Hi', dbClient),
      markPortalMessagesReadByOwnerAction(projectAId, dbClient),
    ]);
    for (const r of forbiddenResults) {
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.code).toBe('FORBIDDEN');
      }
    }

    signInAsOwner();

    // Validation & NOT_FOUND branches
    const missingOverview = await getProjectPortalOverviewAction(MISSING_UUID, dbClient);
    expect(missingOverview.success).toBe(false);
    if (!missingOverview.success) expect(missingOverview.code).toBe('NOT_FOUND');

    const missingRotate = await rotatePortalLinkAction(MISSING_UUID, dbClient);
    expect(missingRotate.success).toBe(false);
    if (!missingRotate.success) expect(missingRotate.code).toBe('NOT_FOUND');

    const missingRevoke = await revokePortalLinkAction(MISSING_UUID, dbClient);
    expect(missingRevoke.success).toBe(false);
    if (!missingRevoke.success) expect(missingRevoke.code).toBe('NOT_FOUND');

    const missingSettings = await updatePortalLinkSettingsAction(
      MISSING_UUID,
      { magicLinkEnabled: false },
      dbClient,
    );
    expect(missingSettings.success).toBe(false);
    if (!missingSettings.success) expect(missingSettings.code).toBe('NOT_FOUND');

    const badSettings = await updatePortalLinkSettingsAction(
      projectAId,
      { unknownKey: true },
      dbClient,
    );
    expect(badSettings.success).toBe(false);
    if (!badSettings.success) expect(badSettings.code).toBe('VALIDATION_FAILED');

    const missingMsg = await sendOwnerPortalMessageAction(MISSING_UUID, 'Hello', dbClient);
    expect(missingMsg.success).toBe(false);
    if (!missingMsg.success) expect(missingMsg.code).toBe('NOT_FOUND');

    const emptyMsg = await sendOwnerPortalMessageAction(projectAId, '   \x00  ', dbClient);
    expect(emptyMsg.success).toBe(false);
    if (!emptyMsg.success) expect(emptyMsg.code).toBe('VALIDATION_FAILED');

    const missingRead = await markPortalMessagesReadByOwnerAction(MISSING_UUID, dbClient);
    expect(missingRead.success).toBe(false);
    if (!missingRead.success) expect(missingRead.code).toBe('NOT_FOUND');

    // Create portal link for Project A
    const created = await getOrCreatePortalLinkAction(projectAId, dbClient);
    expect(created.success).toBe(true);
    if (!created.success) throw new Error('Expected success');
    const firstRawToken = created.data.rawToken;
    expect(firstRawToken).toBeTruthy();
    if (!firstRawToken) throw new Error('Expected non-null rawToken');
    expect(created.data.portalUrl).toBe(`/portal/${firstRawToken}`);
    expect(created.data.isEnabled).toBe(true);
    expect(created.data.magicLinkEnabled).toBe(true);
    expect(created.data.expiresAt).toBeInstanceOf(Date);

    // Idempotent get returns same active token
    const fetchedAgain = await getOrCreatePortalLinkAction(projectAId, dbClient);
    expect(fetchedAgain.success).toBe(true);
    if (!fetchedAgain.success) throw new Error('Expected success');
    expect(fetchedAgain.data.rawToken).toBe(firstRawToken);

    // Update settings (toggle magicLinkEnabled & clear expiresAt)
    const updatedSettings = await updatePortalLinkSettingsAction(
      projectAId,
      { magicLinkEnabled: false, expiresAt: null },
      dbClient,
    );
    expect(updatedSettings.success).toBe(true);
    if (!updatedSettings.success) throw new Error('Expected success');
    expect(updatedSettings.data.magicLinkEnabled).toBe(false);
    expect(updatedSettings.data.expiresAt).toBeNull();

    await updatePortalLinkSettingsAction(projectAId, { magicLinkEnabled: true }, dbClient);

    // Send portal invite -> enqueues portal_invite outbox row with zero PII
    const inviteRes = await sendPortalInviteAction(projectAId, dbClient);
    expect(inviteRes.success).toBe(true);
    const outboxAfterInvite = await dbClient.select().from(emailOutbox);
    const inviteOutbox = outboxAfterInvite.find((o) => o.kind === 'portal_invite');
    expect(inviteOutbox).toBeDefined();
    expect(inviteOutbox?.portalLinkId).toBe(created.data.id);
    expect(inviteOutbox?.recipient).toBeNull();
    expect(JSON.stringify(inviteOutbox?.payload)).not.toContain('clara@example.com');
    expect(JSON.stringify(inviteOutbox?.payload)).not.toContain(firstRawToken);

    const timelineAfterInvite = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(eq(clientTimelineEvents.clientId, clientAId));
    expect(timelineAfterInvite.some((t) => t.type === 'portal.access_sent')).toBe(true);

    // Send owner message -> plain text, zero body in outbox & audit
    const ownerMsgRes = await sendOwnerPortalMessageAction(
      projectAId,
      'Hi Clara\x00,\nLooking forward to your wedding!',
      dbClient,
    );
    expect(ownerMsgRes.success).toBe(true);
    if (!ownerMsgRes.success) throw new Error('Expected message success');
    expect(ownerMsgRes.data.body).toBe('Hi Clara,\nLooking forward to your wedding!');
    expect(ownerMsgRes.data.authorRole).toBe('owner');

    const msgOutboxRows = await dbClient.select().from(emailOutbox);
    const clientNotify = msgOutboxRows.find((o) => o.kind === 'portal_message_client');
    expect(clientNotify).toBeDefined();
    expect(clientNotify?.recipient).toBeNull();
    expect(JSON.stringify(clientNotify?.payload)).not.toContain('Looking forward');
    expect(JSON.stringify(clientNotify?.payload)).not.toContain('clara@example.com');

    const msgAuditRows = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'portal.message_sent'));
    expect(msgAuditRows.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(msgAuditRows[0]?.metadata)).not.toContain('Looking forward');

    // Seed an active portal_session and verify rotate revokes it
    const oldSessionRaw = 'old-portal-session-token-123';
    await dbClient.insert(portalSessions).values({
      id: generateUuidV7(),
      portalLinkId: created.data.id,
      projectId: projectAId,
      clientId: clientAId,
      contactId: contactAId,
      sessionTokenHash: hashPortalToken(oldSessionRaw),
      expiresAt: new Date(Date.now() + 86400_000),
      maxExpiresAt: new Date(Date.now() + 86400_000 * 10),
    });

    const rotated = await rotatePortalLinkAction(projectAId, dbClient);
    expect(rotated.success).toBe(true);
    if (!rotated.success) throw new Error('Expected rotate success');
    const rotatedToken = rotated.data.rawToken;
    expect(rotatedToken).toBeTruthy();
    if (!rotatedToken) throw new Error('Expected rotated token');
    expect(rotatedToken).not.toBe(firstRawToken);

    await expect(resolvePortalSessionByToken(firstRawToken, dbClient)).rejects.toThrow();
    await expect(
      resolvePortalSessionByCookie({ rawToken: oldSessionRaw }, dbClient),
    ).rejects.toThrow();

    const resolvedRotated = await resolvePortalSessionByToken(rotatedToken, dbClient);
    expect(resolvedRotated.projectId).toBe(projectAId);

    // Overview returns link, messages, and unread count
    const overview = await getProjectPortalOverviewAction(projectAId, dbClient);
    expect(overview.success).toBe(true);
    if (!overview.success) throw new Error('Expected overview success');
    expect(overview.data.link?.rawToken).toBe(rotatedToken);
    expect(overview.data.messages).toHaveLength(1);
    expect(overview.data.unreadClientMessagesCount).toBe(0);

    // Revoke portal link -> sets isEnabled=false, clears tokenEncrypted=null, revokes sessions
    const sessionBeforeRevoke = 'active-session-before-revoke';
    await dbClient.insert(portalSessions).values({
      id: generateUuidV7(),
      portalLinkId: created.data.id,
      projectId: projectAId,
      clientId: clientAId,
      contactId: contactAId,
      sessionTokenHash: hashPortalToken(sessionBeforeRevoke),
      expiresAt: new Date(Date.now() + 86400_000),
      maxExpiresAt: new Date(Date.now() + 86400_000 * 10),
    });

    const revoked = await revokePortalLinkAction(projectAId, dbClient);
    expect(revoked.success).toBe(true);
    const [linkRow] = await dbClient
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.projectId, projectAId));
    expect(linkRow?.isEnabled).toBe(false);
    expect(linkRow?.revokedAt).toBeInstanceOf(Date);
    expect(linkRow?.tokenEncrypted).toBeNull();

    await expect(resolvePortalSessionByToken(rotatedToken, dbClient)).rejects.toThrow();
    await expect(
      resolvePortalSessionByCookie({ rawToken: sessionBeforeRevoke }, dbClient),
    ).rejects.toThrow();

    // Invite on revoked link fails with INVALID_STATUS
    const inviteRevoked = await sendPortalInviteAction(projectAId, dbClient);
    expect(inviteRevoked.success).toBe(false);
    if (!inviteRevoked.success) expect(inviteRevoked.code).toBe('INVALID_STATUS');

    // Invite on client without contact email fails with VALIDATION_FAILED
    const noEmailClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: noEmailClientId,
      kind: 'person',
      displayName: 'No Email Client',
      preferredLocale: 'en',
    });
    const noEmailProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: noEmailProjectId,
      clientId: noEmailClientId,
      stageId: inquiryStageId,
      title: 'No Email Project',
      projectTypeKey: 'general',
      currency: 'EUR',
    });
    const noEmailInvite = await sendPortalInviteAction(noEmailProjectId, dbClient);
    expect(noEmailInvite.success).toBe(false);
    if (!noEmailInvite.success) expect(noEmailInvite.code).toBe('VALIDATION_FAILED');
  });

  it('AC-2: magic-link request prevents enumeration, exchanges single-use token atomically, rejects replay, and supports sign-out', async () => {
    signInAsOwner();
    const linkA = await getOrCreatePortalLinkAction(projectAId, dbClient);
    const linkB = await getOrCreatePortalLinkAction(projectBId, dbClient);
    if (!linkA.success || !linkB.success) throw new Error('Expected portal links');

    await updatePortalLinkSettingsAction(projectBId, { magicLinkEnabled: false }, dbClient);
    signOutOwner();

    // Invalid email & honeypot guard
    const invalidEmailRes = await requestPortalMagicLinkAction({ email: 'not-an-email' }, dbClient);
    expect(invalidEmailRes.success).toBe(false);
    if (!invalidEmailRes.success) expect(invalidEmailRes.code).toBe('VALIDATION_FAILED');

    const botMagicRes = await requestPortalMagicLinkAction(
      { email: 'clara@example.com', honeypot: 'http://bot.invalid' },
      dbClient,
    );
    expect(botMagicRes).toEqual({ success: true, data: { requested: true } });
    expect(await dbClient.select().from(portalMagicLinkTokens)).toHaveLength(0);

    // Known active email vs unknown email vs magic-link-disabled email return IDENTICAL response
    mockHeadersMap.set('x-forwarded-for', '198.51.100.10');
    const resUnknown = await requestPortalMagicLinkAction(
      { email: 'nobody@example.com' },
      dbClient,
    );
    mockHeadersMap.set('x-forwarded-for', '198.51.100.11');
    const resDisabled = await requestPortalMagicLinkAction(
      { email: 'lukas@example.com' },
      dbClient,
    );
    mockHeadersMap.set('x-forwarded-for', '198.51.100.12');
    const resKnown = await requestPortalMagicLinkAction(
      { email: 'CLARA@EXAMPLE.COM', portalLinkId: linkA.data.id },
      dbClient,
    );

    expect(resUnknown).toEqual({ success: true, data: { requested: true } });
    expect(resDisabled).toEqual({ success: true, data: { requested: true } });
    expect(resKnown).toEqual({ success: true, data: { requested: true } });

    const magicTokens = await dbClient.select().from(portalMagicLinkTokens);
    expect(magicTokens).toHaveLength(1);
    const mintedRow = magicTokens[0];
    if (!mintedRow?.tokenEncrypted) throw new Error('Expected minted magic-link token');
    expect(mintedRow.portalLinkId).toBe(linkA.data.id);
    expect(mintedRow.consumedAt).toBeNull();

    const outboxRows = await dbClient.select().from(emailOutbox);
    const magicOutbox = outboxRows.filter((o) => o.kind === 'portal_magic_link');
    expect(magicOutbox).toHaveLength(1);
    expect(magicOutbox[0]?.recipient).toBeNull();
    expect(JSON.stringify(magicOutbox[0]?.payload)).not.toContain('clara@example.com');

    // Invalid / unknown / expired magic-link exchange edge cases
    const badFormatExchange = await exchangePortalMagicLinkAction('', dbClient);
    expect(badFormatExchange.success).toBe(false);
    const unknownExchange = await exchangePortalMagicLinkAction(
      'nonexistent-magic-token',
      dbClient,
    );
    expect(unknownExchange.success).toBe(false);
    if (!unknownExchange.success) expect(unknownExchange.code).toBe('INVALID_OR_EXPIRED');

    const expiredRawMagic = 'expired-magic-token-001';
    await dbClient.insert(portalMagicLinkTokens).values({
      id: generateUuidV7(),
      portalLinkId: linkA.data.id,
      clientId: clientAId,
      contactId: contactAId,
      tokenHash: hashPortalToken(expiredRawMagic),
      tokenEncrypted: null,
      expiresAt: new Date(Date.now() - 60_000),
      consumedAt: null,
    });
    const expiredExchange = await exchangePortalMagicLinkAction(
      { token: expiredRawMagic },
      dbClient,
    );
    expect(expiredExchange.success).toBe(false);
    if (!expiredExchange.success) expect(expiredExchange.code).toBe('EXPIRED');

    const rawMagicToken = await decryptPortalToken(
      mintedRow.tokenEncrypted,
      PORTAL_MAGIC_LINK_PURPOSE,
    );

    // Read-only inspectPortalMagicLink does NOT consume token on GET (TASK-0113 AC-3)
    expect((await inspectPortalMagicLink('nonexistent-magic-token', dbClient)).status).toBe(
      'invalid',
    );
    expect((await inspectPortalMagicLink(expiredRawMagic, dbClient)).status).toBe('expired');
    const preExchangeInspect = await inspectPortalMagicLink(rawMagicToken, dbClient);
    expect(preExchangeInspect.status).toBe('valid');
    const [unconsumedAfterInspect] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, mintedRow.id));
    expect(unconsumedAfterInspect?.consumedAt).toBeNull();
    expect(unconsumedAfterInspect?.tokenEncrypted).not.toBeNull();

    const exchangeRes = await exchangePortalMagicLinkAction(rawMagicToken, dbClient);
    expect(exchangeRes.success).toBe(true);
    if (!exchangeRes.success) throw new Error('Expected exchange success');
    expect(exchangeRes.data.redirectTo).toBe('/portal/session');
    expect(exchangeRes.data.projectId).toBe(projectAId);

    const [consumedRow] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, mintedRow.id));
    expect(consumedRow?.consumedAt).toBeInstanceOf(Date);
    expect(consumedRow?.tokenEncrypted).toBeNull();

    const setCookie = mockSetCookieCalls.find((c) => c.name === PORTAL_STANDARD_COOKIE_NAME);
    expect(setCookie).toBeDefined();
    expect(setCookie?.options.httpOnly).toBe(true);
    expect(setCookie?.options.sameSite).toBe('lax');

    // Replaying the same magic-link token fails closed
    expect((await inspectPortalMagicLink(rawMagicToken, dbClient)).status).toBe('consumed');
    const replayRes = await exchangePortalMagicLinkAction(rawMagicToken, dbClient);
    expect(replayRes.success).toBe(false);
    if (!replayRes.success) expect(replayRes.code).toBe('TOKEN_CONSUMED');

    const resolvedCookieSession = await resolvePortalSessionByCookie(undefined, dbClient);
    expect(resolvedCookieSession.projectId).toBe(projectAId);
    expect(resolvedCookieSession.accessMode).toBe('session');

    // Sign out revokes session row and clears cookie
    const signOutRes = await signOutPortalSessionAction(dbClient);
    expect(signOutRes.success).toBe(true);
    expect(mockDeleteCookieCalls).toContain(PORTAL_STANDARD_COOKIE_NAME);
    if (setCookie) {
      await expect(
        resolvePortalSessionByCookie({ rawToken: setCookie.value }, dbClient),
      ).rejects.toThrow();
    }

    // Sign out when already unauthenticated is a safe no-op
    const signOutNoop = await signOutPortalSessionAction(dbClient);
    expect(signOutNoop).toEqual({ success: true, data: { signedOut: true } });

    // Rate-limit enforcement on magic link request (3/15m per email)
    mockHeadersMap.set('x-forwarded-for', '198.51.100.40');
    await requestPortalMagicLinkAction({ email: 'clara@example.com' }, dbClient);
    mockHeadersMap.set('x-forwarded-for', '198.51.100.41');
    await requestPortalMagicLinkAction({ email: 'clara@example.com' }, dbClient);
    mockHeadersMap.set('x-forwarded-for', '198.51.100.42');
    const rateLimitedEmail = await requestPortalMagicLinkAction(
      { email: 'clara@example.com' },
      dbClient,
    );
    expect(rateLimitedEmail.success).toBe(false);
    if (!rateLimitedEmail.success) {
      expect(rateLimitedEmail.code).toBe('RATE_LIMITED');
    }
  });

  it('AC-3: client messaging works via token and session cookie, rejects honeypot, >4000 chars, revoked token, and >10/10m burst', async () => {
    signInAsOwner();
    const linkA = await getOrCreatePortalLinkAction(projectAId, dbClient);
    const linkB = await getOrCreatePortalLinkAction(projectBId, dbClient);
    if (!linkA.success || !linkB.success) throw new Error('Expected portal links');
    const portalTokenA = linkA.data.rawToken;
    if (!portalTokenA) throw new Error('Expected portalTokenA');

    await sendOwnerPortalMessageAction(projectAId, 'Owner note on A', dbClient);
    await sendOwnerPortalMessageAction(projectBId, 'Owner note on B', dbClient);
    signOutOwner();

    mockHeadersMap.set('x-forwarded-for', '203.0.113.15');

    const msg1 = await sendClientPortalMessageAction(
      {
        portalToken: portalTokenA,
        body: 'Hello\x00 Studio!\nCan we meet at 15:00?',
        honeypot: '',
      },
      dbClient,
    );
    expect(msg1.success).toBe(true);
    if (!msg1.success) throw new Error('Expected message success');
    expect(msg1.data.body).toBe('Hello Studio!\nCan we meet at 15:00?');
    expect(msg1.data.authorRole).toBe('client');

    const outboxOwnerRows = (await dbClient.select().from(emailOutbox)).filter(
      (o) => o.kind === 'portal_message_owner',
    );
    expect(outboxOwnerRows).toHaveLength(1);
    expect(outboxOwnerRows[0]?.recipient).toBeNull();
    expect(JSON.stringify(outboxOwnerRows[0]?.payload)).not.toContain('Can we meet at 15:00?');

    const readRes = await markPortalMessagesReadByClientAction(
      { portalToken: portalTokenA },
      dbClient,
    );
    expect(readRes.success).toBe(true);
    const msgsA = await dbClient
      .select()
      .from(portalMessages)
      .where(eq(portalMessages.projectId, projectAId));
    const msgsB = await dbClient
      .select()
      .from(portalMessages)
      .where(eq(portalMessages.projectId, projectBId));
    expect(msgsA.find((m) => m.authorRole === 'owner')?.readByClientAt).toBeInstanceOf(Date);
    expect(msgsB.find((m) => m.authorRole === 'owner')?.readByClientAt).toBeNull();

    // Unauthenticated & invalid mark-read checks
    const unauthRead = await markPortalMessagesReadByClientAction({}, dbClient);
    expect(unauthRead.success).toBe(false);
    const badInputRead = await markPortalMessagesReadByClientAction({ extra: 1 }, dbClient);
    expect(badInputRead.success).toBe(false);

    // Owner marks client messages read on Project A
    signInAsOwner();
    const ownerReadRes = await markPortalMessagesReadByOwnerAction(projectAId, dbClient);
    expect(ownerReadRes.success).toBe(true);
    signOutOwner();

    const countBeforeBot = msgsA.length;
    const botRes = await sendClientPortalMessageAction(
      {
        portalToken: portalTokenA,
        body: 'Buy cheap SEO links!',
        honeypot: 'http://spam.invalid',
      },
      dbClient,
    );
    expect(botRes.success).toBe(false);
    const msgsAfterBot = await dbClient
      .select()
      .from(portalMessages)
      .where(eq(portalMessages.projectId, projectAId));
    expect(msgsAfterBot).toHaveLength(countBeforeBot);

    const tooLongRes = await sendClientPortalMessageAction(
      {
        portalToken: portalTokenA,
        body: 'x'.repeat(4001),
      },
      dbClient,
    );
    expect(tooLongRes.success).toBe(false);

    for (let i = 0; i < 9; i += 1) {
      const ok = await sendClientPortalMessageAction(
        { portalToken: portalTokenA, body: `Burst message ${String(i)}` },
        dbClient,
      );
      expect(ok.success).toBe(true);
    }
    const burstRejected = await sendClientPortalMessageAction(
      { portalToken: portalTokenA, body: 'Message #11 should fail' },
      dbClient,
    );
    expect(burstRejected.success).toBe(false);
    if (!burstRejected.success) {
      expect(burstRejected.code).toBe('RATE_LIMITED');
    }

    // Distinct RFC 5737 /24 subnet for cookie session message test
    mockHeadersMap.set('x-forwarded-for', '198.51.100.55');
    const sessionRawB = 'cookie-session-for-project-b';
    await dbClient.insert(portalSessions).values({
      id: generateUuidV7(),
      portalLinkId: linkB.data.id,
      projectId: projectBId,
      clientId: clientBId,
      contactId: contactBId,
      sessionTokenHash: hashPortalToken(sessionRawB),
      expiresAt: new Date(Date.now() + 86400_000),
      maxExpiresAt: new Date(Date.now() + 86400_000 * 10),
    });
    mockCookiesMap.set(PORTAL_STANDARD_COOKIE_NAME, sessionRawB);
    const cookieMsg = await sendClientPortalMessageAction(
      { body: 'Sent via magic-link session cookie!' },
      dbClient,
    );
    expect(cookieMsg.success).toBe(true);

    signInAsOwner();
    await revokePortalLinkAction(projectAId, dbClient);
    signOutOwner();
    mockHeadersMap.set('x-forwarded-for', '203.0.113.99');
    mockCookiesMap.delete(PORTAL_STANDARD_COOKIE_NAME);
    const revokedMsgRes = await sendClientPortalMessageAction(
      { portalToken: portalTokenA, body: 'After revocation' },
      dbClient,
    );
    expect(revokedMsgRes.success).toBe(false);
  });

  it('AC-4: enforces cross-project IDOR denial across workspace, proposals, contracts, and questionnaires while keeping /p, /c, /q working', async () => {
    const shootAId = generateUuidV7();
    await dbClient.insert(shoots).values({
      id: shootAId,
      projectId: projectAId,
      title: 'Ceremony Shoot',
      startsAt: new Date('2027-06-15T12:00:00Z'),
      endsAt: new Date('2027-06-15T18:00:00Z'),
      timezone: 'Europe/Berlin',
      notes: 'SECRET_SHOOT_NOTE_A',
    });
    await dbClient.insert(shootLocations).values({
      id: generateUuidV7(),
      shootId: shootAId,
      name: 'Schloss Nymphenburg',
      city: 'Munich',
      countryCode: 'DE',
      notes: 'SECRET_LOCATION_NOTE_A',
    });
    await dbClient.insert(appointments).values({
      id: generateUuidV7(),
      clientId: clientAId,
      projectId: projectAId,
      title: 'Pre-Wedding Call',
      status: 'scheduled',
      startsAt: new Date('2027-05-01T14:00:00Z'),
      endsAt: new Date('2027-05-01T14:30:00Z'),
      timezone: 'Europe/Berlin',
      attendeeName: 'Clara Meyer',
      attendeeEmail: 'clara@example.com',
      attendeeNotes: 'SECRET_ATTENDEE_NOTE_A',
    });

    const propAToken = 'prop-a-raw-token-123';
    const propAId = generateUuidV7();
    await dbClient.insert(proposals).values({
      id: propAId,
      projectId: projectAId,
      clientId: clientAId,
      title: 'Wedding Collection',
      status: 'sent',
      currency: 'EUR',
      subtotalMinor: 200_000,
      taxMinor: 38_000,
      totalMinor: 238_000,
      tokenHash: createHash('sha256').update(propAToken).digest('hex'),
      internalNotes: 'SECRET_PROPOSAL_NOTE_A',
    });
    const propAItemId = generateUuidV7();
    await dbClient.insert(proposalLineItems).values({
      id: propAItemId,
      proposalId: propAId,
      itemType: 'base_package',
      name: 'Full Day Coverage',
      unitPriceMinor: 200_000,
      quantity: 1,
      taxRateBasisPoints: 1900,
      isOptional: false,
      isSelected: true,
    });

    const propBToken = 'prop-b-raw-token-123';
    const propBId = generateUuidV7();
    await dbClient.insert(proposals).values({
      id: propBId,
      projectId: projectBId,
      clientId: clientBId,
      title: 'Portrait Collection B',
      status: 'sent',
      currency: 'EUR',
      subtotalMinor: 50_000,
      taxMinor: 9_500,
      totalMinor: 59_500,
      tokenHash: createHash('sha256').update(propBToken).digest('hex'),
      internalNotes: 'SECRET_PROPOSAL_NOTE_B',
    });

    const contractAToken = 'contract-a-raw-token-123';
    const contractAId = generateUuidV7();
    await dbClient.insert(contracts).values({
      id: contractAId,
      projectId: projectAId,
      clientId: clientAId,
      contractNumber: 'CTR-2027-0001',
      title: 'Wedding Photography Agreement',
      locale: 'en',
      status: 'sent',
      renderedBody: 'Agreement body for Project A.',
      mergeValuesSnapshot: {},
      canonicalBodySha256: createHash('sha256')
        .update('Agreement body for Project A.')
        .digest('hex'),
      tokenHash: createHash('sha256').update(contractAToken).digest('hex'),
      internalNotes: 'SECRET_CONTRACT_NOTE_A',
    });

    const contractBToken = 'contract-b-raw-token-123';
    const contractBId = generateUuidV7();
    await dbClient.insert(contracts).values({
      id: contractBId,
      projectId: projectBId,
      clientId: clientBId,
      contractNumber: 'CTR-2027-0002',
      title: 'Portrait Agreement B',
      locale: 'de',
      status: 'sent',
      renderedBody: 'Vertrag B.',
      mergeValuesSnapshot: {},
      canonicalBodySha256: createHash('sha256').update('Vertrag B.').digest('hex'),
      tokenHash: createHash('sha256').update(contractBToken).digest('hex'),
      internalNotes: 'SECRET_CONTRACT_NOTE_B',
    });

    const qSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'venue_name',
          type: 'short_text',
          label_en: 'Venue Name',
          label_de: 'Veranstaltungsort',
          required: true,
          maxLength: 200,
        },
      ],
    };
    const qSchemaSha = createHash('sha256').update(JSON.stringify(qSchema)).digest('hex');

    const qAToken = 'quest-a-raw-token-123';
    const qAId = generateUuidV7();
    await dbClient.insert(questionnaires).values({
      id: qAId,
      projectId: projectAId,
      clientId: clientAId,
      title: 'Wedding Day Timeline',
      locale: 'en',
      status: 'sent',
      schemaSnapshot: qSchema,
      schemaSha256: qSchemaSha,
      tokenHash: createHash('sha256').update(qAToken).digest('hex'),
      tokenEncrypted: 'ENCRYPTED_Q_TOKEN_A',
      internalNotes: 'SECRET_QUESTIONNAIRE_NOTE_A',
    });
    await dbClient.insert(questionnaireResponses).values({
      id: generateUuidV7(),
      questionnaireId: qAId,
      draftAnswers: {},
      draftRevision: 0,
    });
    await dbClient.insert(questionnaireFiles).values({
      id: generateUuidV7(),
      questionnaireId: qAId,
      clientId: clientAId,
      fieldId: 'moodboard',
      originalFilename: 'venue.jpg',
      mimeType: 'image/jpeg',
      byteSize: 1234,
      sha256: 'a'.repeat(64),
      storageKey: 'questionnaires/secret-key-a.jpg',
      exifStripped: true,
    });

    const qBToken = 'quest-b-raw-token-123';
    const qBId = generateUuidV7();
    await dbClient.insert(questionnaires).values({
      id: qBId,
      projectId: projectBId,
      clientId: clientBId,
      title: 'Portrait Prep B',
      locale: 'de',
      status: 'sent',
      schemaSnapshot: qSchema,
      schemaSha256: qSchemaSha,
      tokenHash: createHash('sha256').update(qBToken).digest('hex'),
      tokenEncrypted: 'ENCRYPTED_Q_TOKEN_B',
      internalNotes: 'SECRET_QUESTIONNAIRE_NOTE_B',
    });
    await dbClient.insert(questionnaireResponses).values({
      id: generateUuidV7(),
      questionnaireId: qBId,
      draftAnswers: {},
      draftRevision: 0,
    });

    signInAsOwner();
    const linkA = await getOrCreatePortalLinkAction(projectAId, dbClient);
    const linkB = await getOrCreatePortalLinkAction(projectBId, dbClient);
    if (!linkA.success || !linkB.success) throw new Error('Expected portal links');
    const portalTokenA = linkA.data.rawToken;
    const portalTokenB = linkB.data.rawToken;
    if (!portalTokenA || !portalTokenB) throw new Error('Expected portal tokens');
    signOutOwner();

    registerPortalExtensionProvider({
      id: 'gallery',
      getSummary: () =>
        Promise.resolve({
          id: 'gallery',
          hasContent: true,
          badgeCount: 2,
          labelKey: 'portal.sections.gallery',
        }),
    });

    const sessionA = await resolvePortalSessionByToken(portalTokenA, dbClient);
    const workspaceA = await getPortalWorkspaceData(sessionA, 'en', dbClient);

    expect(workspaceA.project.id).toBe(projectAId);
    expect(workspaceA.branding.studioName).toBe('Nordlicht Atelier');
    expect(workspaceA.branding.accentHex).toBe('#1D4ED8');
    expect(workspaceA.keyDates.shoots).toHaveLength(1);
    expect(workspaceA.keyDates.shoots[0]?.timezone).toBe('Europe/Berlin');
    expect(workspaceA.keyDates.appointments).toHaveLength(1);
    expect(workspaceA.proposals).toHaveLength(1);
    expect(workspaceA.contracts).toHaveLength(1);
    expect(workspaceA.questionnaires).toHaveLength(1);
    expect(workspaceA.questionnaires[0]?.files).toHaveLength(1);
    expect(workspaceA.extensions).toHaveLength(1);
    expect(workspaceA.extensions[0]?.id).toBe('gallery');

    const serializedWorkspace = JSON.stringify(workspaceA);
    expect(serializedWorkspace).not.toContain('SECRET_');
    expect(serializedWorkspace).not.toContain('ENCRYPTED_Q_TOKEN');
    expect(serializedWorkspace).not.toContain('secret-key-a.jpg');
    expect(serializedWorkspace).not.toContain(propAToken);
    expect(serializedWorkspace).not.toContain(contractAToken);
    expect(serializedWorkspace).not.toContain(qAToken);
    expect(serializedWorkspace).not.toContain(portalTokenA);
    expect(serializedWorkspace).not.toContain(projectBId);

    // Workspace error & expiry branches
    await expect(
      getPortalWorkspaceData(
        {
          portalLinkId: linkA.data.id,
          projectId: projectBId,
          clientId: clientAId,
          contactId: null,
          accessMode: 'token',
        },
        'en',
        dbClient,
      ),
    ).rejects.toThrow(PortalForbiddenError);

    await expect(
      getPortalWorkspaceData(
        {
          portalLinkId: 'not-a-uuid',
          projectId: projectAId,
          clientId: clientAId,
          contactId: null,
          accessMode: 'token',
        },
        'en',
        dbClient,
      ),
    ).rejects.toThrow(PortalForbiddenError);

    await expect(
      getPortalWorkspaceData(
        {
          portalLinkId: MISSING_UUID,
          projectId: projectAId,
          clientId: clientAId,
          contactId: null,
          accessMode: 'token',
        },
        'en',
        dbClient,
      ),
    ).rejects.toThrow(PortalUnauthorizedError);

    // Temporarily expire link B and verify PortalExpiredError on workspace
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(portalLinks.id, linkB.data.id));
    await expect(
      getPortalWorkspaceData(
        {
          portalLinkId: linkB.data.id,
          projectId: projectBId,
          clientId: clientBId,
          contactId: null,
          accessMode: 'token',
        },
        'de',
        dbClient,
      ),
    ).rejects.toThrow(PortalExpiredError);
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: null })
      .where(eq(portalLinks.id, linkB.data.id));

    mockHeadersMap.set('x-forwarded-for', '198.51.100.77');

    // Cross-project IDOR on Project B proposal, contract, questionnaire using Project A's portalToken
    const idorProposal = await acceptProposalFromPortalAction(
      {
        portalToken: portalTokenA,
        proposalId: propBId,
        acceptedByName: 'Attacker',
        acceptedByEmail: 'attacker@example.com',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(idorProposal.success).toBe(false);
    if (!idorProposal.success) {
      expect(['FORBIDDEN', 'NOT_FOUND']).toContain(idorProposal.code);
    }

    const idorContract = await signContractFromPortalAction(
      {
        portalToken: portalTokenA,
        contractId: contractBId,
        signerName: 'Attacker',
        signerEmail: 'attacker@example.com',
        signatureType: 'typed',
        signatureData: 'Attacker',
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(idorContract.success).toBe(false);
    if (!idorContract.success) {
      expect(['FORBIDDEN', 'NOT_FOUND']).toContain(idorContract.code);
    }

    const idorQDraft = await saveQuestionnaireDraftFromPortalAction(
      {
        portalToken: portalTokenA,
        questionnaireId: qBId,
        expectedRevision: 0,
        answers: { venue_name: 'Hacked' },
      },
      dbClient,
    );
    expect(idorQDraft.success).toBe(false);
    if (!idorQDraft.success) {
      expect(['FORBIDDEN', 'NOT_FOUND']).toContain(idorQDraft.code);
    }

    const idorQSubmit = await submitQuestionnaireFromPortalAction(
      {
        portalToken: portalTokenA,
        questionnaireId: qBId,
        expectedRevision: 0,
        answers: { venue_name: 'Hacked' },
      },
      dbClient,
    );
    expect(idorQSubmit.success).toBe(false);
    if (!idorQSubmit.success) {
      expect(['FORBIDDEN', 'NOT_FOUND']).toContain(idorQSubmit.code);
    }

    // Validation & unauthenticated portal action error branches
    const badPortalProposal = await acceptProposalFromPortalAction({}, dbClient);
    expect(badPortalProposal.success).toBe(false);
    if (!badPortalProposal.success) expect(badPortalProposal.code).toBe('VALIDATION_FAILED');

    const unauthPortalProposal = await acceptProposalFromPortalAction(
      {
        proposalId: propAId,
        acceptedByName: 'Clara Meyer',
        acceptedByEmail: 'clara@example.com',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(unauthPortalProposal.success).toBe(false);
    if (!unauthPortalProposal.success)
      expect(unauthPortalProposal.code).toBe('PORTAL_UNAUTHORIZED');

    const badPortalContract = await signContractFromPortalAction({}, dbClient);
    expect(badPortalContract.success).toBe(false);
    if (!badPortalContract.success) expect(badPortalContract.code).toBe('VALIDATION_FAILED');

    const badPortalQDraft = await saveQuestionnaireDraftFromPortalAction({}, dbClient);
    expect(badPortalQDraft.success).toBe(false);
    if (!badPortalQDraft.success) expect(badPortalQDraft.code).toBe('VALIDATION_FAILED');

    const badPortalQSubmit = await submitQuestionnaireFromPortalAction({}, dbClient);
    expect(badPortalQSubmit.success).toBe(false);
    if (!badPortalQSubmit.success) expect(badPortalQSubmit.code).toBe('VALIDATION_FAILED');

    // Same-project portal actions succeed for Project A
    const portalPropAccept = await acceptProposalFromPortalAction(
      {
        portalToken: portalTokenA,
        proposalId: propAId,
        acceptedByName: 'Clara Meyer',
        acceptedByEmail: 'clara@example.com',
        selectedOptions: [{ id: propAItemId, quantity: 1 }],
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(portalPropAccept.success).toBe(true);

    // Re-accepting fails with ALREADY_ACCEPTED
    const reAccept = await acceptProposalFromPortalAction(
      {
        portalToken: portalTokenA,
        proposalId: propAId,
        acceptedByName: 'Clara Meyer',
        acceptedByEmail: 'clara@example.com',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(reAccept.success).toBe(false);
    if (!reAccept.success) expect(reAccept.code).toBe('ALREADY_ACCEPTED');

    const portalContractSign = await signContractFromPortalAction(
      {
        portalToken: portalTokenA,
        contractId: contractAId,
        signerName: 'Clara Meyer',
        signerEmail: 'clara@example.com',
        signatureType: 'drawn',
        signatureData: createValidDrawnPngDataUri(),
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(portalContractSign.success).toBe(true);
    if (portalContractSign.success) {
      expect(portalContractSign.data.status).toBe('signed');
      expect(portalContractSign.data.pdfAvailable).toBe(true);
    }

    // Read sealed contract PDF via portalSession (Project A succeeds, Project B IDOR rejected)
    const pdfA = await readContractPdfByPortalSession(
      { projectId: projectAId, clientId: clientAId },
      contractAId,
      dbClient,
    );
    expect(pdfA.contractNumber).toBe('CTR-2027-0001');
    expect(pdfA.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    await expect(
      readContractPdfByPortalSession(
        { projectId: projectBId, clientId: clientBId },
        contractAId,
        dbClient,
      ),
    ).rejects.toThrow();

    const portalQDraft = await saveQuestionnaireDraftFromPortalAction(
      {
        portalToken: portalTokenA,
        questionnaireId: qAId,
        expectedRevision: 0,
        answers: { venue_name: 'Schloss Nymphenburg' },
      },
      dbClient,
    );
    expect(portalQDraft.success).toBe(true);

    const portalQSubmit = await submitQuestionnaireFromPortalAction(
      {
        portalToken: portalTokenA,
        questionnaireId: qAId,
        expectedRevision: 1,
        answers: { venue_name: 'Schloss Nymphenburg' },
      },
      dbClient,
    );
    expect(portalQSubmit.success).toBe(true);
    if (portalQSubmit.success) {
      expect(portalQSubmit.data.status).toBe('completed');
    }

    // Standalone /p/[token], /c/[token], /q/[token] remain fully functional for Project B
    mockHeadersMap.set('x-forwarded-for', '198.51.100.88');

    const standaloneProposal = await acceptProposalAction(
      {
        token: propBToken,
        acceptedByName: 'Lukas Schmidt',
        acceptedByEmail: 'lukas@example.com',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(standaloneProposal.success).toBe(true);

    const standaloneContract = await signContractAction(
      {
        token: contractBToken,
        signerName: 'Lukas Schmidt',
        signerEmail: 'lukas@example.com',
        signatureType: 'typed',
        signatureData: 'Lukas Schmidt',
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(standaloneContract.success).toBe(true);

    const standaloneQDraft = await saveQuestionnaireDraftAction(
      {
        token: qBToken,
        expectedRevision: 0,
        answers: { venue_name: 'Studio Munich' },
      },
      dbClient,
    );
    expect(standaloneQDraft.success).toBe(true);

    const standaloneQSubmit = await submitQuestionnaireAction(
      {
        token: qBToken,
        expectedRevision: 1,
        answers: { venue_name: 'Studio Munich' },
      },
      dbClient,
    );
    expect(standaloneQSubmit.success).toBe(true);
  });

  it('AC-1..AC-4: covers explicit countersignature, empty workspace, revoked magic-link exchange, and adapter edge branches', async () => {
    signInAsOwner();
    // Overview before portal link creation returns null link and empty extensions
    const preOverview = await getProjectPortalOverviewAction(projectAId, dbClient);
    expect(preOverview.success).toBe(true);
    if (preOverview.success) {
      expect(preOverview.data.link).toBeNull();
      expect(preOverview.data.extensions).toEqual([]);
    }

    // Send invite before link exists creates link automatically
    const autoInvite = await sendPortalInviteAction(projectAId, dbClient);
    expect(autoInvite.success).toBe(true);
    const overviewAfterInvite = await getProjectPortalOverviewAction(projectAId, dbClient);
    expect(overviewAfterInvite.success).toBe(true);
    if (!overviewAfterInvite.success || !overviewAfterInvite.data.link?.rawToken) {
      throw new Error('Expected portal link after auto-invite');
    }
    const linkIdA = overviewAfterInvite.data.link.id;
    const tokenA = overviewAfterInvite.data.link.rawToken;
    signOutOwner();

    // Workspace with accessMode: 'session', omitted locale, and zero shoots/proposals/contracts/questionnaires
    const sessionWorkspace = await getPortalWorkspaceData(
      {
        portalLinkId: linkIdA,
        projectId: projectAId,
        clientId: clientAId,
        contactId: contactAId,
        accessMode: 'session',
      },
      undefined,
      dbClient,
    );
    expect(sessionWorkspace.accessMode).toBe('session');
    expect(sessionWorkspace.proposals).toEqual([]);
    expect(sessionWorkspace.contracts).toEqual([]);
    expect(sessionWorkspace.questionnaires).toEqual([]);

    // Explicit countersignature mode contract signing via portalSession
    await dbClient
      .update(studioSettings)
      .set({ contract_countersignature_mode: 'explicit' })
      .where(eq(studioSettings.id, studioSettingsId));

    const explicitContractId = generateUuidV7();
    await dbClient.insert(contracts).values({
      id: explicitContractId,
      projectId: projectAId,
      clientId: clientAId,
      contractNumber: 'CTR-2027-0099',
      title: 'Explicit Countersign Contract',
      locale: 'en',
      status: 'sent',
      renderedBody: 'Explicit body.',
      mergeValuesSnapshot: {},
      canonicalBodySha256: createHash('sha256').update('Explicit body.').digest('hex'),
      tokenHash: createHash('sha256').update('explicit-raw-token-99').digest('hex'),
    });

    mockHeadersMap.set('x-forwarded-for', '198.51.100.120');
    const explicitSign = await signContractFromPortalAction(
      {
        portalToken: tokenA,
        contractId: explicitContractId,
        signerName: 'Clara Meyer',
        signerEmail: 'clara@example.com',
        signatureType: 'typed',
        signatureData: 'Clara Meyer',
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(explicitSign.success).toBe(true);
    if (explicitSign.success) {
      expect(explicitSign.data.status).toBe('signed_by_client');
      expect(explicitSign.data.pdfAvailable).toBe(false);
    }

    // Re-signing already signed contract fails with ALREADY_SIGNED
    const reSign = await signContractFromPortalAction(
      {
        portalToken: tokenA,
        contractId: explicitContractId,
        signerName: 'Clara Meyer',
        signerEmail: 'clara@example.com',
        signatureType: 'typed',
        signatureData: 'Clara Meyer',
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(reSign.success).toBe(false);
    if (!reSign.success) expect(reSign.code).toBe('ALREADY_SIGNED');

    // Website honeypot field on requestPortalMagicLinkAction and sendClientPortalMessageAction
    const magicWebsiteBot = await requestPortalMagicLinkAction(
      { email: 'clara@example.com', website: 'http://spam.example' },
      dbClient,
    );
    expect(magicWebsiteBot).toEqual({ success: true, data: { requested: true } });

    const msgWebsiteBot = await sendClientPortalMessageAction(
      { portalToken: tokenA, body: 'Hello', website: 'http://spam.example' },
      dbClient,
    );
    expect(msgWebsiteBot.success).toBe(false);

    // Mint a magic token, revoke parent link, verify exchange fails with REVOKED & workspace throws PortalUnauthorizedError
    const magicTokenRaw = 'magic-before-revoke-99';
    await dbClient.insert(portalMagicLinkTokens).values({
      id: generateUuidV7(),
      portalLinkId: linkIdA,
      clientId: clientAId,
      contactId: contactAId,
      tokenHash: hashPortalToken(magicTokenRaw),
      tokenEncrypted: null,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    });

    signInAsOwner();
    await revokePortalLinkAction(projectAId, dbClient);
    signOutOwner();

    const exchangeRevoked = await exchangePortalMagicLinkAction(magicTokenRaw, dbClient);
    expect(exchangeRevoked.success).toBe(false);
    if (!exchangeRevoked.success) expect(exchangeRevoked.code).toBe('REVOKED');

    await expect(
      getPortalWorkspaceData(
        {
          portalLinkId: linkIdA,
          projectId: projectAId,
          clientId: clientAId,
          contactId: null,
          accessMode: 'token',
        },
        'en',
        dbClient,
      ),
    ).rejects.toThrow(PortalUnauthorizedError);

    // 1. Custom assetBasePath & null portal_default_expiry_days on new project link
    await dbClient
      .update(studioSettings)
      .set({ portal_default_expiry_days: null })
      .where(eq(studioSettings.id, studioSettingsId));
    const projectCId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: projectCId,
      clientId: clientAId,
      stageId: inquiryStageId,
      title: 'Project C No Expiry',
      projectTypeKey: 'general',
      currency: 'EUR',
    });
    signInAsOwner();
    const linkC = await getOrCreatePortalLinkAction(projectCId, dbClient);
    expect(linkC.success).toBe(true);
    if (!linkC.success || !linkC.data.rawToken) throw new Error('Expected link C');
    expect(linkC.data.expiresAt).toBeNull();
    const disabledSettings = await updatePortalLinkSettingsAction(
      projectCId,
      { isEnabled: false },
      dbClient,
    );
    expect(disabledSettings.success).toBe(true);
    await updatePortalLinkSettingsAction(projectCId, { isEnabled: true }, dbClient);
    signOutOwner();

    const sessionC = await resolvePortalSessionByToken(linkC.data.rawToken, dbClient);
    const workspaceC = await getPortalWorkspaceData(sessionC, 'en', dbClient, {
      assetBasePath: `/api/public/portal/${linkC.data.rawToken}`,
    });
    expect(workspaceC.project.id).toBe(projectCId);

    // 2. Unauthenticated public adapter calls fail with PORTAL_UNAUTHORIZED
    const unauthSign = await signContractFromPortalAction(
      {
        contractId: explicitContractId,
        signerName: 'Clara Meyer',
        signerEmail: 'clara@example.com',
        signatureType: 'typed',
        signatureData: 'Clara Meyer',
        consentConfirmed: true,
      },
      dbClient,
    );
    expect(unauthSign.success).toBe(false);
    if (!unauthSign.success) expect(unauthSign.code).toBe('PORTAL_UNAUTHORIZED');

    const unauthDraft = await saveQuestionnaireDraftFromPortalAction(
      {
        questionnaireId: MISSING_UUID,
        expectedRevision: 0,
        answers: {},
      },
      dbClient,
    );
    expect(unauthDraft.success).toBe(false);
    if (!unauthDraft.success) expect(unauthDraft.code).toBe('PORTAL_UNAUTHORIZED');

    const unauthSubmit = await submitQuestionnaireFromPortalAction(
      {
        questionnaireId: MISSING_UUID,
        expectedRevision: 0,
        answers: {},
      },
      dbClient,
    );
    expect(unauthSubmit.success).toBe(false);
    if (!unauthSubmit.success) expect(unauthSubmit.code).toBe('PORTAL_UNAUTHORIZED');

    // 3. Expired parent link rejects magic-link exchange
    const magicOnC = 'magic-on-expired-link-c';
    await dbClient.insert(portalMagicLinkTokens).values({
      id: generateUuidV7(),
      portalLinkId: linkC.data.id,
      clientId: clientAId,
      contactId: contactAId,
      tokenHash: hashPortalToken(magicOnC),
      tokenEncrypted: null,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    });
    await dbClient
      .update(portalLinks)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(portalLinks.id, linkC.data.id));
    const exchangeExpiredLink = await exchangePortalMagicLinkAction(magicOnC, dbClient);
    expect(exchangeExpiredLink.success).toBe(false);
    if (!exchangeExpiredLink.success) expect(exchangeExpiredLink.code).toBe('REVOKED');

    // 4. Unexpected DB failure paths fail closed with generic INTERNAL_ERROR / SERVICE_UNAVAILABLE
    mockHeadersMap.set('user-agent', 'OwnlightTestAgent/1.0');
    const brokenDb = {
      select: () => {
        throw new Error('simulated db outage');
      },
      insert: () => {
        throw new Error('simulated db outage');
      },
      update: () => {
        throw new Error('simulated db outage');
      },
      transaction: () => {
        throw new Error('simulated db outage');
      },
    } as unknown as DbClient;

    signInAsOwner();
    const missingGetOrCreate = await getOrCreatePortalLinkAction(MISSING_UUID, dbClient);
    expect(missingGetOrCreate.success).toBe(false);
    if (!missingGetOrCreate.success) expect(missingGetOrCreate.code).toBe('NOT_FOUND');

    const invalidIdInvite = await sendPortalInviteAction('not-a-uuid', dbClient);
    expect(invalidIdInvite.success).toBe(false);
    if (!invalidIdInvite.success) expect(invalidIdInvite.code).toBe('VALIDATION_FAILED');

    // Corrupted tokenEncrypted falls back safely to rawToken: null in owner view
    await dbClient
      .update(portalLinks)
      .set({
        tokenEncrypted: 'corrupted-ciphertext',
        expiresAt: null,
        isEnabled: true,
        revokedAt: null,
      })
      .where(eq(portalLinks.id, linkC.data.id));
    const corruptedView = await getOrCreatePortalLinkAction(projectCId, dbClient);
    expect(corruptedView.success).toBe(true);
    if (corruptedView.success) {
      expect(corruptedView.data.rawToken).toBeNull();
    }

    // Passing auth cookies via real dbClient isn't possible if requireOwner uses brokenDb,
    // so verify public actions fail closed on brokenDb:
    signOutOwner();
    mockCookiesMap.set(PORTAL_STANDARD_COOKIE_NAME, 'some-portal-cookie-val');
    const brokenSignOut = await signOutPortalSessionAction(brokenDb);
    expect(brokenSignOut.success).toBe(false);
    if (!brokenSignOut.success) expect(brokenSignOut.code).toBe('INTERNAL_ERROR');
    mockCookiesMap.delete(PORTAL_STANDARD_COOKIE_NAME);

    const brokenMagic = await requestPortalMagicLinkAction(
      { email: 'clara@example.com' },
      brokenDb,
    );
    expect(brokenMagic.success).toBe(false);
    if (!brokenMagic.success) expect(brokenMagic.code).toBe('SERVICE_UNAVAILABLE');

    const brokenExchange = await exchangePortalMagicLinkAction('some-token', brokenDb);
    expect(brokenExchange.success).toBe(false);
    if (!brokenExchange.success) expect(brokenExchange.code).toBe('SERVICE_UNAVAILABLE');

    const brokenMsg = await sendClientPortalMessageAction(
      { portalToken: 'some-token', body: 'hi' },
      brokenDb,
    );
    expect(brokenMsg.success).toBe(false);
    if (!brokenMsg.success) expect(brokenMsg.code).toBe('SERVICE_UNAVAILABLE');

    const brokenRead = await markPortalMessagesReadByClientAction(
      { portalToken: 'some-token' },
      brokenDb,
    );
    expect(brokenRead.success).toBe(false);
    if (!brokenRead.success) expect(brokenRead.code).toBe('SERVICE_UNAVAILABLE');

    const brokenAccept = await acceptProposalFromPortalAction(
      {
        portalToken: 'some-token',
        proposalId: MISSING_UUID,
        acceptedByName: 'Clara',
        acceptedByEmail: 'clara@example.com',
        agreementConfirmed: true,
      },
      brokenDb,
    );
    expect(brokenAccept.success).toBe(false);
    if (!brokenAccept.success) expect(brokenAccept.code).toBe('SERVICE_UNAVAILABLE');

    // 5. Client with zero contacts can still send portal message (contactId: null)
    const noContactClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: noContactClientId,
      kind: 'person',
      displayName: 'Contactless Client',
      preferredLocale: 'en',
    });
    const noContactProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: noContactProjectId,
      clientId: noContactClientId,
      stageId: inquiryStageId,
      title: 'Contactless Project',
      projectTypeKey: 'general',
      currency: 'EUR',
    });
    signInAsOwner();
    const linkNoContact = await getOrCreatePortalLinkAction(noContactProjectId, dbClient);
    if (!linkNoContact.success || !linkNoContact.data.rawToken) {
      throw new Error('Expected linkNoContact');
    }
    const overviewUnreadBefore = await getProjectPortalOverviewAction(noContactProjectId, dbClient);
    expect(overviewUnreadBefore.success).toBe(true);
    signOutOwner();

    mockHeadersMap.set('x-forwarded-for', '198.51.100.200');
    const msgNoContact = await sendClientPortalMessageAction(
      { portalToken: linkNoContact.data.rawToken, body: 'Message from contactless client' },
      dbClient,
    );
    expect(msgNoContact.success).toBe(true);
    if (msgNoContact.success) {
      expect(msgNoContact.data.contactId).toBeNull();
    }

    // Owner overview counts unread client messages, and updatePortalLinkSettings preserves omitted fields
    signInAsOwner();
    const overviewUnreadAfter = await getProjectPortalOverviewAction(noContactProjectId, dbClient);
    expect(overviewUnreadAfter.success).toBe(true);
    if (overviewUnreadAfter.success) {
      expect(overviewUnreadAfter.data.unreadClientMessagesCount).toBe(1);
    }
    const partialSettings = await updatePortalLinkSettingsAction(
      noContactProjectId,
      { magicLinkEnabled: false },
      dbClient,
    );
    expect(partialSettings.success).toBe(true);
    signOutOwner();

    // 6. Rate-limit outage during sendClientPortalMessageAction fails closed with SERVICE_UNAVAILABLE
    const insertSpy = vi.spyOn(dbClient, 'insert').mockImplementationOnce(() => {
      throw new Error('rate_limits insert failed');
    });
    const outageMsgRes = await sendClientPortalMessageAction(
      { portalToken: linkNoContact.data.rawToken, body: 'Should fail closed' },
      dbClient,
    );
    insertSpy.mockRestore();
    expect(outageMsgRes.success).toBe(false);
    if (!outageMsgRes.success) expect(outageMsgRes.code).toBe('SERVICE_UNAVAILABLE');

    // 7. Unread owner message is reflected in getPortalWorkspaceData, and owner/public INTERNAL_ERROR fallback catches work
    signInAsOwner();
    await sendOwnerPortalMessageAction(noContactProjectId, 'Unread owner ping', dbClient);
    const badSettingsNull = await updatePortalLinkSettingsAction(
      noContactProjectId,
      null,
      dbClient,
    );
    expect(badSettingsNull.success).toBe(false);
    if (!badSettingsNull.success) expect(badSettingsNull.code).toBe('VALIDATION_FAILED');

    const badRotateId = await rotatePortalLinkAction('not-a-uuid', dbClient);
    expect(badRotateId.success).toBe(false);
    if (!badRotateId.success) expect(badRotateId.code).toBe('VALIDATION_FAILED');

    // Spy that passes requireOwner (select) and throws on transaction to exercise actions.ts INTERNAL_ERROR catch
    const txSpy = vi.spyOn(dbClient, 'transaction').mockImplementationOnce(() => {
      throw new Error('simulated tx failure');
    });
    const txOutageRotate = await rotatePortalLinkAction(noContactProjectId, dbClient);
    txSpy.mockRestore();
    expect(txOutageRotate.success).toBe(false);
    if (!txOutageRotate.success) expect(txOutageRotate.code).toBe('INTERNAL_ERROR');
    signOutOwner();

    const noContactSession = await resolvePortalSessionByToken(
      linkNoContact.data.rawToken,
      dbClient,
    );
    const noContactWorkspace = await getPortalWorkspaceData(noContactSession, 'en', dbClient);
    expect(noContactWorkspace.unreadOwnerMessagesCount).toBe(1);

    // 8. Public action validation & non-success adapter paths
    const invalidAccept = await acceptProposalFromPortalAction({}, dbClient);
    expect(invalidAccept.success).toBe(false);
    if (!invalidAccept.success) expect(invalidAccept.code).toBe('VALIDATION_FAILED');

    const invalidReadInput = await markPortalMessagesReadByClientAction(
      { portalToken: 12345 },
      dbClient,
    );
    expect(invalidReadInput.success).toBe(false);
    if (!invalidReadInput.success) expect(invalidReadInput.code).toBe('VALIDATION_FAILED');

    mockHeadersMap.set('x-forwarded-for', '198.51.100.210');
    const missingSign = await signContractFromPortalAction(
      {
        portalToken: linkNoContact.data.rawToken,
        contractId: MISSING_UUID,
        signerName: 'Contactless',
        signerEmail: 'clara@example.com',
        signatureType: 'typed',
        signatureData: 'Contactless',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(missingSign.success).toBe(false);

    const missingDraft = await saveQuestionnaireDraftFromPortalAction(
      {
        portalToken: linkNoContact.data.rawToken,
        questionnaireId: MISSING_UUID,
        expectedRevision: 0,
        answers: {},
      },
      dbClient,
    );
    expect(missingDraft.success).toBe(false);

    const missingSubmit = await submitQuestionnaireFromPortalAction(
      {
        portalToken: linkNoContact.data.rawToken,
        questionnaireId: MISSING_UUID,
        expectedRevision: 0,
        answers: {},
      },
      dbClient,
    );
    expect(missingSubmit.success).toBe(false);

    const updateSpy = vi.spyOn(dbClient, 'update').mockImplementationOnce(() => {
      throw new Error('simulated read-mark update outage');
    });
    const internalReadErr = await markPortalMessagesReadByClientAction(
      { portalToken: linkNoContact.data.rawToken },
      dbClient,
    );
    updateSpy.mockRestore();
    expect(internalReadErr.success).toBe(false);
    if (!internalReadErr.success) expect(internalReadErr.code).toBe('INTERNAL_ERROR');
  });

  it('I1-S01, I1-S02, I1-S03, I1-S04: throttles repeated invalid token guesses fail-closed before DB lookups, clears secrets on disablement, and rejects magic-link exchange when disabled', async () => {
    signInAsOwner();
    const linkA = await getOrCreatePortalLinkAction(projectAId, dbClient);
    if (!linkA.success) throw new Error('Expected portal link A');
    signOutOwner();

    // I1-S01: exchangePortalMagicLinkAction enforces fail-closed per-IP rate limiting (20/15m) before DB lookup
    mockHeadersMap.set('x-forwarded-for', '198.51.100.160');
    for (let i = 0; i < 20; i += 1) {
      const attempt = await exchangePortalMagicLinkAction(
        `invalid-magic-guess-${String(i)}`,
        dbClient,
      );
      expect(attempt.success).toBe(false);
      if (!attempt.success) expect(attempt.code).toBe('INVALID_OR_EXPIRED');
    }
    const throttledExchange = await exchangePortalMagicLinkAction(
      'invalid-magic-guess-21',
      dbClient,
    );
    expect(throttledExchange.success).toBe(false);
    if (!throttledExchange.success) expect(throttledExchange.code).toBe('RATE_LIMITED');

    // I1-S02 (a): sendClientPortalMessageAction throttles repeated invalid portalToken guesses (10/10m IP) before DB lookup
    mockHeadersMap.set('x-forwarded-for', '198.51.100.170');
    for (let i = 0; i < 10; i += 1) {
      const attempt = await sendClientPortalMessageAction(
        { portalToken: `invalid-portal-guess-${String(i)}`, body: 'probe' },
        dbClient,
      );
      expect(attempt.success).toBe(false);
      if (!attempt.success) expect(attempt.code).toBe('PORTAL_UNAUTHORIZED');
    }
    const throttledMsg = await sendClientPortalMessageAction(
      { portalToken: 'invalid-portal-guess-11', body: 'probe' },
      dbClient,
    );
    expect(throttledMsg.success).toBe(false);
    if (!throttledMsg.success) expect(throttledMsg.code).toBe('RATE_LIMITED');

    // I1-S02 (b): markPortalMessagesReadByClientAction throttles repeated invalid portalToken guesses (60/1m IP) before DB lookup
    mockHeadersMap.set('x-forwarded-for', '192.0.2.180');
    for (let i = 0; i < 60; i += 1) {
      const attempt = await markPortalMessagesReadByClientAction(
        { portalToken: `invalid-read-guess-${String(i)}` },
        dbClient,
      );
      expect(attempt.success).toBe(false);
      if (!attempt.success) expect(attempt.code).toBe('PORTAL_UNAUTHORIZED');
    }
    const throttledRead = await markPortalMessagesReadByClientAction(
      { portalToken: 'invalid-read-guess-61' },
      dbClient,
    );
    expect(throttledRead.success).toBe(false);
    if (!throttledRead.success) expect(throttledRead.code).toBe('RATE_LIMITED');

    // I1-S02 (c): withPortalSessionAction (E5/E6/E7 adapters) throttles repeated invalid portalToken guesses (60/1m IP) before DB lookup
    mockHeadersMap.set('x-forwarded-for', '203.0.113.190');
    for (let i = 0; i < 60; i += 1) {
      const attempt = await acceptProposalFromPortalAction(
        {
          portalToken: `invalid-adapter-guess-${String(i)}`,
          proposalId: MISSING_UUID,
          acceptedByName: 'Probe',
          acceptedByEmail: 'probe@example.com',
          agreementConfirmed: true,
        },
        dbClient,
      );
      expect(attempt.success).toBe(false);
      if (!attempt.success) expect(attempt.code).toBe('PORTAL_UNAUTHORIZED');
    }
    const throttledAdapter = await acceptProposalFromPortalAction(
      {
        portalToken: 'invalid-adapter-guess-61',
        proposalId: MISSING_UUID,
        acceptedByName: 'Probe',
        acceptedByEmail: 'probe@example.com',
        agreementConfirmed: true,
      },
      dbClient,
    );
    expect(throttledAdapter.success).toBe(false);
    if (!throttledAdapter.success) expect(throttledAdapter.code).toBe('RATE_LIMITED');

    // I1-S04: disabling magicLinkEnabled prevents exchanging a previously minted (< 15m) magic-link token
    mockHeadersMap.set('x-forwarded-for', '203.0.113.160');
    const reqMagic = await requestPortalMagicLinkAction(
      { email: 'clara@example.com', portalLinkId: linkA.data.id },
      dbClient,
    );
    expect(reqMagic.success).toBe(true);
    const [minted] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.portalLinkId, linkA.data.id));
    if (!minted?.tokenEncrypted) throw new Error('Expected minted magic token');
    const rawMinted = await decryptPortalToken(minted.tokenEncrypted, PORTAL_MAGIC_LINK_PURPOSE);

    signInAsOwner();
    await updatePortalLinkSettingsAction(projectAId, { magicLinkEnabled: false }, dbClient);
    signOutOwner();

    const disabledExchange = await exchangePortalMagicLinkAction(rawMinted, dbClient);
    expect(disabledExchange.success).toBe(false);
    if (!disabledExchange.success) expect(disabledExchange.code).toBe('REVOKED');

    const [stillUnconsumed] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, minted.id));
    expect(stillUnconsumed?.consumedAt).toBeNull();

    // I1-S03: updatePortalLinkSettings({ isEnabled: false }) clears tokenEncrypted and revokes active portal_sessions
    const sessionBeforeDisable = 'session-active-before-disable';
    await dbClient.insert(portalSessions).values({
      id: generateUuidV7(),
      portalLinkId: linkA.data.id,
      projectId: projectAId,
      clientId: clientAId,
      contactId: contactAId,
      sessionTokenHash: hashPortalToken(sessionBeforeDisable),
      expiresAt: new Date(Date.now() + 86400_000),
      maxExpiresAt: new Date(Date.now() + 86400_000 * 10),
    });

    signInAsOwner();
    const disabledLinkRes = await updatePortalLinkSettingsAction(
      projectAId,
      { isEnabled: false },
      dbClient,
    );
    expect(disabledLinkRes.success).toBe(true);
    if (disabledLinkRes.success) {
      expect(disabledLinkRes.data.rawToken).toBeNull();
    }

    const [dbLinkAfterDisable] = await dbClient
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.id, linkA.data.id));
    expect(dbLinkAfterDisable?.isEnabled).toBe(false);
    expect(dbLinkAfterDisable?.tokenEncrypted).toBeNull();

    // Re-enabling isEnabled does NOT reactivate old cookie sessions
    await updatePortalLinkSettingsAction(projectAId, { isEnabled: true }, dbClient);
    signOutOwner();

    await expect(
      resolvePortalSessionByCookie({ rawToken: sessionBeforeDisable }, dbClient),
    ).rejects.toThrow();
  });
});
