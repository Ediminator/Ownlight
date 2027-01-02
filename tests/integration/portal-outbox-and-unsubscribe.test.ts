import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { eq, and } from 'drizzle-orm';
import type { Transporter } from 'nodemailer';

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
import { user, session } from '@/server/db/schema/auth';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { consentRecords } from '@/server/db/schema/consents';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  emailTemplates,
  workflowAutomations,
  automationRuns,
  emailMessages,
} from '@/server/db/schema/automations';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalMessages,
  unsubscribeTokens,
} from '@/server/db/schema/portal';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { setTestTransporter } from '@/server/auth/email';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';
import {
  getOrCreatePortalLinkAction,
  sendPortalInviteAction,
  sendOwnerPortalMessageAction,
  revokePortalLinkAction,
} from '@/server/portal/actions';
import {
  requestPortalMagicLinkAction,
  sendClientPortalMessageAction,
} from '@/server/portal/public-actions';
import {
  confirmUnsubscribeByToken,
  getOrCreateUnsubscribeToken,
  getUnsubscribeConfirmationInfo,
} from '@/server/portal/unsubscribe';
import { confirmUnsubscribeAction } from '@/server/portal/unsubscribe-actions';
import { POST as unsubscribePostRoute } from '@/app/api/public/unsubscribe/[token]/route';
import {
  executeClaimedAutomationRun,
  resolveLatestMarketingConsent,
} from '@/server/automations/engine';
import { getLatestConsentRecord, listConsentsForClient } from '@/server/consents/repo';
import { getTodayDateString } from '@/server/consents/schema';
import { logger } from '@/server/log';

interface CapturedMail {
  from?: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
}

function createFakeTransporter(captured: CapturedMail[], shouldFail = false): Transporter {
  return {
    sendMail: vi.fn((opts: Record<string, unknown>) => {
      if (shouldFail) {
        return Promise.reject(new Error('550 SMTP relay rejected emma@example.com'));
      }
      const toRaw = opts.to;
      const to =
        typeof toRaw === 'string'
          ? toRaw
          : toRaw && typeof toRaw === 'object' && 'address' in toRaw
            ? String(toRaw.address)
            : '';
      captured.push({
        from: typeof opts.from === 'string' ? opts.from : undefined,
        to,
        subject: typeof opts.subject === 'string' ? opts.subject : '',
        text: typeof opts.text === 'string' ? opts.text : '',
        html: typeof opts.html === 'string' ? opts.html : undefined,
        headers: (opts.headers as Record<string, string> | undefined) ?? undefined,
      });
      return Promise.resolve({ messageId: `<msg-${generateUuidV7()}@example.org>` });
    }),
  } as unknown as Transporter;
}

describe('TASK-0110 Integration: Portal Outbox Delegation, E8 Marketing RFC 8058 & /u/[token] Unsubscribe (AC-1..AC-3)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  const origEncryptionKey = process.env.ENCRYPTION_KEY;
  const origTrustProxy = process.env.TRUSTED_PROXY_COUNT;
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  let ownerUserId: string;
  let ownerSessionToken: string;
  let inquiryStageId: string;
  let bookedStageId: string;
  let clientId: string;
  let contactId: string;
  let projectId: string;

  function signInAsOwner(): void {
    mockCookiesMap.set(SESSION_COOKIE_NAME, ownerSessionToken);
  }

  function signOutOwner(): void {
    mockCookiesMap.delete(SESSION_COOKIE_NAME);
  }

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.TRUSTED_PROXY_COUNT = '1';
    process.env.NEXT_PUBLIC_APP_URL = 'https://studio.example.com';

    mockHeadersMap.clear();
    mockCookiesMap.clear();
    setTestTransporter(null);

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const inquiry = stages.find((s) => s.category === 'inquiry');
    const booked = stages.find((s) => s.category === 'booked');
    if (!inquiry || !booked) throw new Error('Missing pipeline stages');
    inquiryStageId = inquiry.id;
    bookedStageId = booked.id;

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Lumos Atelier',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
    });

    ownerUserId = generateUuidV7();
    await dbClient.insert(user).values({
      id: ownerUserId,
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      role: 'owner',
    });

    ownerSessionToken = 'owner-sess-task-0110';
    await dbClient.insert(session).values({
      id: generateUuidV7(),
      userId: ownerUserId,
      token: ownerSessionToken,
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    clientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: clientId,
      kind: 'person',
      displayName: 'Emma & Liam',
      preferredLocale: 'en',
    });

    contactId = generateUuidV7();
    await dbClient.insert(clientContacts).values({
      id: contactId,
      clientId,
      givenName: 'Emma',
      familyName: 'Meyer',
      email: 'emma@example.com',
      emailNormalized: 'emma@example.com',
      isPrimary: true,
    });

    projectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: projectId,
      clientId,
      title: 'Botanical Garden Wedding',
      projectTypeKey: 'wedding',
      stageId: inquiryStageId,
      currency: 'EUR',
    });
  });

  afterEach(async () => {
    setTestTransporter(null);
    if (origEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = origEncryptionKey;
    if (origTrustProxy === undefined) delete process.env.TRUSTED_PROXY_COUNT;
    else process.env.TRUSTED_PROXY_COUNT = origTrustProxy;
    if (origAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    await testDb.destroy();
  });

  it('AC-1: processEmailOutboxBatch delegates all 4 portal kinds, clears magic-link token_encrypted, omits raw message body, and suppresses revoked/expired links', async () => {
    signInAsOwner();
    const linkRes = await getOrCreatePortalLinkAction(projectId, dbClient);
    expect(linkRes.success).toBe(true);
    if (!linkRes.success || !linkRes.data.rawToken) throw new Error('Expected active portal link');
    const portalRawToken = linkRes.data.rawToken;

    // 1. Enqueue portal_invite
    const inviteRes = await sendPortalInviteAction(projectId, dbClient);
    expect(inviteRes.success).toBe(true);

    // 2. Enqueue portal_message_client with secret body text
    const secretOwnerBody = 'PRIVATE_OWNER_MSG_998877_DO_NOT_LEAK';
    await sendOwnerPortalMessageAction(projectId, secretOwnerBody, dbClient);
    signOutOwner();

    // 3. Enqueue portal_magic_link & portal_message_owner
    mockHeadersMap.set('x-forwarded-for', '203.0.113.10');
    const magicReq = await requestPortalMagicLinkAction({ email: 'emma@example.com' }, dbClient);
    expect(magicReq.success).toBe(true);

    const secretClientBody = 'PRIVATE_CLIENT_MSG_445566_DO_NOT_LEAK';
    const clientMsgReq = await sendClientPortalMessageAction(
      { portalToken: portalRawToken, body: secretClientBody, honeypot: '' },
      dbClient,
    );
    expect(clientMsgReq.success).toBe(true);

    const [magicBeforeSend] = await dbClient.select().from(portalMagicLinkTokens);
    expect(magicBeforeSend?.tokenEncrypted).not.toBeNull();

    // Run batch against failing transporter first -> magic-link tokenEncrypted stays intact for retry
    const failingMails: CapturedMail[] = [];
    const failTransporter = createFakeTransporter(failingMails, true);
    const failRes = await processEmailOutboxBatch({
      dbClient,
      transporter: failTransporter,
      backoffOptions: { baseDelayMs: 0, randomFn: () => 0 },
    });
    expect(failRes.failedCount).toBe(4);
    const [magicAfterFail] = await dbClient.select().from(portalMagicLinkTokens);
    expect(magicAfterFail?.tokenEncrypted).not.toBeNull();

    // Reset nextAttemptAt to now and run against working transporter
    await dbClient.update(emailOutbox).set({ nextAttemptAt: new Date(Date.now() - 1000) });

    const sentMails: CapturedMail[] = [];
    const okTransporter = createFakeTransporter(sentMails, false);
    const okRes = await processEmailOutboxBatch({
      dbClient,
      transporter: okTransporter,
    });
    expect(okRes.sentCount).toBe(4);
    expect(okRes.failedCount).toBe(0);
    expect(sentMails).toHaveLength(4);

    // Outbox rows deleted
    const remainingOutbox = await dbClient.select().from(emailOutbox);
    expect(remainingOutbox).toHaveLength(0);

    // Magic-link token_encrypted cleared to NULL immediately post-send
    const [magicAfterSend] = await dbClient.select().from(portalMagicLinkTokens);
    expect(magicAfterSend?.tokenEncrypted).toBeNull();

    // Verify all 4 emails have RFC 3834 headers and tracking-free HTML
    for (const mail of sentMails) {
      expect(mail.headers?.['Auto-Submitted']).toBe('auto-generated');
      expect(mail.headers?.Precedence).toBe('bulk');
      expect(mail.headers?.['X-Auto-Response-Suppress']).toBe('All');
      expect(mail.html).toBeDefined();
      expect(mail.html).not.toContain('<img');
      expect(mail.html).not.toContain('<script');
    }

    const inviteMail = sentMails.find((m) => m.text.includes(`/en/portal/${portalRawToken}`));
    expect(inviteMail).toBeDefined();
    expect(inviteMail?.to).toBe('emma@example.com');

    const magicMail = sentMails.find((m) => m.text.includes('/en/portal/access/'));
    expect(magicMail).toBeDefined();
    expect(magicMail?.to).toBe('emma@example.com');

    const clientMsgMail = sentMails.find(
      (m) => m.to === 'emma@example.com' && m.subject.includes('New Message'),
    );
    expect(clientMsgMail).toBeDefined();
    expect(clientMsgMail?.text).not.toContain(secretOwnerBody);
    expect(clientMsgMail?.html).not.toContain(secretOwnerBody);

    const ownerMsgMail = sentMails.find((m) => m.to === 'owner@example.org');
    expect(ownerMsgMail).toBeDefined();
    expect(ownerMsgMail?.text).toContain(`/projects/${projectId}`);
    expect(ownerMsgMail?.text).not.toContain(secretClientBody);
    expect(ownerMsgMail?.html).not.toContain(secretClientBody);

    // Revoke portal link, then enqueue a new message -> outbox item must be suppressed (0 sent)
    signInAsOwner();
    await sendOwnerPortalMessageAction(projectId, 'Another private message', dbClient);
    await revokePortalLinkAction(projectId, dbClient);
    signOutOwner();

    const suppressedMails: CapturedMail[] = [];
    const suppressRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter(suppressedMails, false),
    });
    expect(suppressRes.suppressedCount).toBe(1);
    expect(suppressRes.sentCount).toBe(0);
    expect(suppressedMails).toHaveLength(0);
    expect(await dbClient.select().from(emailOutbox)).toHaveLength(0);

    // Additional suppression & edge-case coverage for portal-outbox.ts
    // 1. Deleted/missing message_id suppresses portal_message_owner & portal_message_client
    const activeLinkId = generateUuidV7();
    const activeRawTok = 'active-edge-tok-001';
    const { encryptPortalToken, PORTAL_TOKEN_PURPOSE, PORTAL_MAGIC_LINK_PURPOSE, hashPortalToken } =
      await import('@/server/portal/token');
    await dbClient
      .insert(portalLinks)
      .values({
        id: activeLinkId,
        projectId,
        clientId,
        isEnabled: true,
        magicLinkEnabled: true,
        tokenHash: hashPortalToken(activeRawTok),
        tokenEncrypted: await encryptPortalToken(activeRawTok, PORTAL_TOKEN_PURPOSE),
      })
      .onConflictDoUpdate({
        target: portalLinks.projectId,
        set: {
          isEnabled: true,
          revokedAt: null,
          magicLinkEnabled: true,
          tokenHash: hashPortalToken(activeRawTok),
          tokenEncrypted: await encryptPortalToken(activeRawTok, PORTAL_TOKEN_PURPOSE),
        },
      });
    const [reloadedLink] = await dbClient
      .select()
      .from(portalLinks)
      .where(eq(portalLinks.projectId, projectId));
    if (!reloadedLink) throw new Error('Expected reloaded link');

    const missingMsgId = generateUuidV7();
    await dbClient.insert(emailOutbox).values([
      {
        id: generateUuidV7(),
        kind: 'portal_message_client',
        portalLinkId: null, // tests fallback lookup by payload.projectId
        recipient: null,
        payload: { messageId: missingMsgId, projectId, clientId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_message_owner',
        portalLinkId: reloadedLink.id,
        recipient: null,
        payload: { messageId: missingMsgId, projectId, clientId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_magic_link',
        portalLinkId: reloadedLink.id,
        recipient: null,
        payload: { magicLinkTokenId: generateUuidV7(), projectId, clientId, contactId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_invite',
        portalLinkId: null, // missing portalLinkId -> suppressed
        recipient: null,
        payload: { projectId, clientId, contactId, locale: 'de' },
        status: 'PENDING',
      },
    ]);

    const edgeSuppressRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(edgeSuppressRes.suppressedCount).toBe(4);
    expect(edgeSuppressRes.sentCount).toBe(0);

    // 2. Terminal failure (attempts = 4 -> 5) on portal_magic_link clears tokenEncrypted = null
    const termMagicId = generateUuidV7();
    const termMagicRaw = 'term-magic-raw-001';
    await dbClient.insert(portalMagicLinkTokens).values({
      id: termMagicId,
      portalLinkId: reloadedLink.id,
      clientId,
      contactId,
      tokenHash: hashPortalToken(termMagicRaw),
      tokenEncrypted: await encryptPortalToken(termMagicRaw, PORTAL_MAGIC_LINK_PURPOSE),
      expiresAt: new Date(Date.now() + 15 * 60_000),
      consumedAt: null,
    });
    await dbClient.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_magic_link',
      portalLinkId: reloadedLink.id,
      recipient: null,
      payload: {
        magicLinkTokenId: termMagicId,
        projectId,
        clientId,
        contactId,
        locale: 'de',
      },
      status: 'PENDING',
      attempts: 4,
    });

    const termFailRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], true),
      backoffOptions: { baseDelayMs: 0, randomFn: () => 0 },
    });
    expect(termFailRes.failedCount).toBe(1);
    const [termMagicRow] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, termMagicId));
    expect(termMagicRow?.tokenEncrypted).toBeNull();

    // 3. Redacted contact email suppresses portal_invite
    await dbClient
      .update(clientContacts)
      .set({ email: 'erased@redacted.local' })
      .where(eq(clientContacts.id, contactId));
    await dbClient.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_invite',
      portalLinkId: reloadedLink.id,
      recipient: null,
      payload: { projectId, clientId, contactId, locale: 'en' },
      status: 'PENDING',
    });
    const redactedSuppress = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(redactedSuppress.suppressedCount).toBe(1);
  });

  it('AC-2: E8 marketing email attaches RFC 8058 List-Unsubscribe headers, localized /u/[token] footer, and resolves {{portal.url}}', async () => {
    signInAsOwner();
    const linkRes = await getOrCreatePortalLinkAction(projectId, dbClient);
    if (!linkRes.success || !linkRes.data.rawToken) throw new Error('Expected portal link');
    const portalRawToken = linkRes.data.rawToken;
    signOutOwner();

    // Grant marketing consent to contact
    await dbClient.insert(consentRecords).values({
      id: generateUuidV7(),
      contactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-12-01',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUserId,
    });

    // Switch client to German to test DE localization too
    await dbClient.update(clients).set({ preferredLocale: 'de' }).where(eq(clients.id, clientId));

    const templateId = generateUuidV7();
    await dbClient.insert(emailTemplates).values({
      id: templateId,
      slug: 'autumn-portal-promo',
      name: 'Autumn Promo',
      category: 'marketing',
      subjectEn: 'Autumn sessions for {{client.name}}',
      bodyEn: 'Visit your portal: {{portal.url}}',
      subjectDe: 'Herbst-Shootings für {{client.name}}',
      bodyDe: 'Besuchen Sie Ihr Portal: {{portal.url}}',
      includeHtmlPart: true,
      isActive: true,
    });

    const automationId = generateUuidV7();
    await dbClient.insert(workflowAutomations).values({
      id: automationId,
      name: 'Marketing Stage Promo',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: bookedStageId },
      actionsJson: [
        {
          type: 'send_email',
          templateId,
          recipientMode: 'primary_contact',
        },
      ],
      isEnabled: true,
    });

    const runId = generateUuidV7();
    const [run] = await dbClient
      .insert(automationRuns)
      .values({
        id: runId,
        automationId,
        automationNameSnapshot: 'Marketing Stage Promo',
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `dedupe-${runId}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
      })
      .returning();
    if (!run) throw new Error('Expected run');

    const execRes = await executeClaimedAutomationRun(dbClient, run);
    expect(execRes.status).toBe('succeeded');

    const sentMails: CapturedMail[] = [];
    const batchRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter(sentMails, false),
    });
    expect(batchRes.sentCount).toBe(1);
    expect(sentMails).toHaveLength(1);

    const mail = sentMails[0];
    expect(mail?.text).toContain(`https://studio.example.com/de/portal/${portalRawToken}`);
    expect(mail?.text).toContain(
      'Wenn Sie keine weiteren Studio-Informationen erhalten möchten, antworten Sie einfach auf diese E-Mail.',
    );

    const [unsubRow] = await dbClient
      .select()
      .from(unsubscribeTokens)
      .where(eq(unsubscribeTokens.contactId, contactId));
    expect(unsubRow).toBeDefined();

    expect(mail?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const listUnsub = mail?.headers?.['List-Unsubscribe'] ?? '';
    expect(listUnsub).toMatch(
      /^<https:\/\/studio\.example\.com\/api\/public\/unsubscribe\/[A-Za-z0-9_-]+>$/,
    );

    const rawUnsubToken = listUnsub
      .replace(/^<https:\/\/studio\.example\.com\/api\/public\/unsubscribe\//, '')
      .replace(/>$/, '');
    expect(mail?.text).toContain(`https://studio.example.com/de/u/${rawUnsubToken}`);
    expect(mail?.html).toContain(`https://studio.example.com/de/u/${rawUnsubToken}`);
  });

  it('AC-3: /u/[token] GET confirmation is strictly read-only; confirmUnsubscribeAction and RFC 8058 POST withdraw idempotently, enforce 404/429/503, and suppress future marketing sends', async () => {
    await dbClient.insert(consentRecords).values({
      id: generateUuidV7(),
      contactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-12-01',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUserId,
    });

    const minted = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
    const sameMinted = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
    expect(sameMinted.rawToken).toBe(minted.rawToken);

    // 1. GET confirmation info (read-only simulation) -> 0 consent rows added
    const infoBefore = await getUnsubscribeConfirmationInfo(minted.rawToken, dbClient);
    expect(infoBefore).toEqual({
      valid: true,
      studioName: 'Lumos Atelier',
      alreadyWithdrawn: false,
      locale: 'en',
    });
    const consentsAfterGet = await dbClient
      .select()
      .from(consentRecords)
      .where(eq(consentRecords.contactId, contactId));
    expect(consentsAfterGet).toHaveLength(1);

    const invalidInfo = await getUnsubscribeConfirmationInfo('invalid-unsub-token', dbClient);
    expect(invalidInfo.valid).toBe(false);
    const blankInfo = await getUnsubscribeConfirmationInfo('   ', dbClient);
    expect(blankInfo.valid).toBe(false);

    // Token with null tokenEncrypted rotates cleanly via getOrCreateUnsubscribeToken
    await dbClient
      .update(unsubscribeTokens)
      .set({ tokenEncrypted: null })
      .where(eq(unsubscribeTokens.contactId, contactId));
    const rotatedUnsub = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
    expect(rotatedUnsub.rawToken).not.toBe(minted.rawToken);

    // 2. Invalid token fails closed via POST route (404) & action (NOT_FOUND)
    const invalidRouteReq = new NextRequest(
      'https://studio.example.com/api/public/unsubscribe/unknown-tok-123',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '203.0.113.21',
        },
        body: 'List-Unsubscribe=One-Click',
      },
    );
    const invalidRouteRes = await unsubscribePostRoute(invalidRouteReq, {
      params: Promise.resolve({ token: 'unknown-tok-123' }),
      client: dbClient,
    });
    expect(invalidRouteRes.status).toBe(404);
    expect(invalidRouteRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(invalidRouteRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    const blankRouteRes = await unsubscribePostRoute(invalidRouteReq, {
      params: Promise.resolve({ token: '   ' }),
      client: dbClient,
    });
    expect(blankRouteRes.status).toBe(404);

    mockHeadersMap.set('x-forwarded-for', '203.0.113.22');
    const invalidActionRes = await confirmUnsubscribeAction('unknown-tok-123', dbClient);
    expect(invalidActionRes.success).toBe(false);
    if (!invalidActionRes.success) expect(invalidActionRes.code).toBe('NOT_FOUND');

    const emptyActionRes = await confirmUnsubscribeAction({ token: '' }, dbClient);
    expect(emptyActionRes.success).toBe(false);
    if (!emptyActionRes.success) expect(emptyActionRes.code).toBe('NOT_FOUND');

    // 3. RFC 8058 POST with missing/bad/oversized body fails with 400
    const badBodyReq = new NextRequest(
      `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '203.0.113.23',
        },
        body: 'List-Unsubscribe=Wrong',
      },
    );
    const badBodyRes = await unsubscribePostRoute(badBodyReq, {
      params: Promise.resolve({ token: rotatedUnsub.rawToken }),
      client: dbClient,
    });
    expect(badBodyRes.status).toBe(400);
    expect(badBodyRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(badBodyRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    const emptyBodyRes = await unsubscribePostRoute(
      new NextRequest(
        `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '203.0.113.23',
          },
          body: '',
        },
      ),
      {
        params: Promise.resolve({ token: rotatedUnsub.rawToken }),
        client: dbClient,
      },
    );
    expect(emptyBodyRes.status).toBe(400);

    // 4. confirmUnsubscribeAction withdraws marketing consent & emits audit + timeline events
    mockHeadersMap.set('x-forwarded-for', '203.0.113.24');
    const actionRes = await confirmUnsubscribeAction(rotatedUnsub.rawToken, dbClient);
    expect(actionRes.success).toBe(true);
    if (!actionRes.success) throw new Error('Expected action success');
    expect(actionRes.data.withdrawn).toBe(true);
    expect(actionRes.data.alreadyWithdrawn).toBe(false);

    const consentsAfterAction = await dbClient
      .select()
      .from(consentRecords)
      .where(and(eq(consentRecords.contactId, contactId), eq(consentRecords.status, 'withdrawn')));
    expect(consentsAfterAction).toHaveLength(1);
    expect(consentsAfterAction[0]?.purpose).toBe('marketing');
    expect(consentsAfterAction[0]?.method).toBe('unsubscribe_link');
    expect(consentsAfterAction[0]?.recordedByActorType).toBe('token');
    expect(consentsAfterAction[0]?.effectiveOn).toBe(getTodayDateString('Europe/Berlin'));

    const audits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'consent.withdrawn'));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toEqual({
      contact_id: contactId,
      purpose: 'marketing',
      method: 'unsubscribe_link',
    });

    const timeline = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(eq(clientTimelineEvents.type, 'consent.withdrawn'));
    expect(timeline).toHaveLength(1);

    // 5. Idempotent RFC 8058 POST (including multipart/form-data) returns 200 without duplicating consent_records row
    const oneClickReq = new NextRequest(
      `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '203.0.113.25',
        },
        body: 'List-Unsubscribe=One-Click',
      },
    );
    const oneClickRes = await unsubscribePostRoute(oneClickReq, {
      params: Promise.resolve({ token: rotatedUnsub.rawToken }),
      client: dbClient,
    });
    expect(oneClickRes.status).toBe(200);
    expect(oneClickRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(oneClickRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    const oneClickJson = (await oneClickRes.json()) as {
      unsubscribed: boolean;
      alreadyWithdrawn: boolean;
    };
    expect(oneClickJson).toEqual({ unsubscribed: true, alreadyWithdrawn: true });

    const multipartForm = new FormData();
    multipartForm.set('List-Unsubscribe', 'One-Click');
    const multipartReq = new NextRequest(
      `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.26' },
        body: multipartForm,
      },
    );
    const multipartRes = await unsubscribePostRoute(multipartReq, {
      params: Promise.resolve({ token: rotatedUnsub.rawToken }),
      client: dbClient,
    });
    expect(multipartRes.status).toBe(200);

    const consentsAfterIdempotent = await dbClient
      .select()
      .from(consentRecords)
      .where(and(eq(consentRecords.contactId, contactId), eq(consentRecords.status, 'withdrawn')));
    expect(consentsAfterIdempotent).toHaveLength(1);

    const infoAfterWithdraw = await getUnsubscribeConfirmationInfo(rotatedUnsub.rawToken, dbClient);
    expect(infoAfterWithdraw.alreadyWithdrawn).toBe(true);

    // 6. Subsequent E8 marketing send for the unsubscribed contact is suppressed
    const templateId = generateUuidV7();
    await dbClient.insert(emailTemplates).values({
      id: templateId,
      slug: 'post-unsub-marketing',
      name: 'Post Unsub Marketing',
      category: 'marketing',
      subjectEn: 'Promo',
      bodyEn: 'Promo body',
      subjectDe: 'Promo DE',
      bodyDe: 'Promo body DE',
      includeHtmlPart: false,
      isActive: true,
    });
    const automationId = generateUuidV7();
    await dbClient.insert(workflowAutomations).values({
      id: automationId,
      name: 'Post Unsub Rule',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: bookedStageId },
      actionsJson: [{ type: 'send_email', templateId, recipientMode: 'primary_contact' }],
      isEnabled: true,
    });
    const runId = generateUuidV7();
    const [run] = await dbClient
      .insert(automationRuns)
      .values({
        id: runId,
        automationId,
        automationNameSnapshot: 'Post Unsub Rule',
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `dedupe-${runId}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
      })
      .returning();
    if (!run) throw new Error('Expected run');

    const suppressedExec = await executeClaimedAutomationRun(dbClient, run);
    expect(suppressedExec.status).toBe('skipped');
    expect(suppressedExec.skipReason).toBe('missing_marketing_consent');
    const suppressedMsgs = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.status, 'suppressed'));
    expect(suppressedMsgs.some((m) => m.suppressionReason === 'missing_marketing_consent')).toBe(
      true,
    );

    // 7. Rate limit enforcement >20/1m per distinct /24 IP (198.51.100.x) -> 429
    for (let i = 0; i < 20; i++) {
      const req = new NextRequest(
        `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '198.51.100.99',
          },
          body: 'List-Unsubscribe=One-Click',
        },
      );
      const res = await unsubscribePostRoute(req, {
        params: Promise.resolve({ token: rotatedUnsub.rawToken }),
        client: dbClient,
      });
      expect(res.status).toBe(200);
    }

    const burstReq = new NextRequest(
      `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '198.51.100.100', // same /24 subnet as 198.51.100.99
        },
        body: 'List-Unsubscribe=One-Click',
      },
    );
    const burstRes = await unsubscribePostRoute(burstReq, {
      params: Promise.resolve({ token: rotatedUnsub.rawToken }),
      client: dbClient,
    });
    expect(burstRes.status).toBe(429);
    expect(burstRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(burstRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    mockHeadersMap.set('x-forwarded-for', '198.51.100.101');
    const actionBurstRes = await confirmUnsubscribeAction(rotatedUnsub.rawToken, dbClient);
    expect(actionBurstRes.success).toBe(false);
    if (!actionBurstRes.success) expect(actionBurstRes.code).toBe('RATE_LIMITED');

    // 8. Fail-closed 503 / SERVICE_UNAVAILABLE when rate limiter DB fails & 500/INTERNAL_ERROR on tx failure
    const brokenDb = {
      insert: () => {
        throw new Error('DB connection lost');
      },
    } as unknown as DbClient;
    const brokenRouteRes = await unsubscribePostRoute(
      new NextRequest(
        `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '192.0.2.55',
          },
          body: 'List-Unsubscribe=One-Click',
        },
      ),
      {
        params: Promise.resolve({ token: rotatedUnsub.rawToken }),
        client: brokenDb,
      },
    );
    expect(brokenRouteRes.status).toBe(503);
    expect(brokenRouteRes.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(brokenRouteRes.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');

    mockHeadersMap.set('x-forwarded-for', '192.0.2.56');
    const brokenActionRes = await confirmUnsubscribeAction(rotatedUnsub.rawToken, brokenDb);
    expect(brokenActionRes.success).toBe(false);
    if (!brokenActionRes.success) expect(brokenActionRes.code).toBe('SERVICE_UNAVAILABLE');

    const txFailDb = {
      insert: (...args: unknown[]) => (dbClient.insert as (...a: unknown[]) => unknown)(...args),
      transaction: () => Promise.reject(new Error('Unexpected transaction failure')),
    } as unknown as DbClient;
    mockHeadersMap.set('x-forwarded-for', '192.0.2.57');
    const txFailRouteRes = await unsubscribePostRoute(
      new NextRequest(
        `https://studio.example.com/api/public/unsubscribe/${rotatedUnsub.rawToken}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '192.0.2.58',
          },
          body: 'List-Unsubscribe=One-Click',
        },
      ),
      {
        params: Promise.resolve({ token: rotatedUnsub.rawToken }),
        client: txFailDb,
      },
    );
    expect(txFailRouteRes.status).toBe(500);
    const txFailActionRes = await confirmUnsubscribeAction(rotatedUnsub.rawToken, txFailDb);
    expect(txFailActionRes.success).toBe(false);
    if (!txFailActionRes.success) expect(txFailActionRes.code).toBe('INTERNAL_ERROR');
  });

  it('AC-1..AC-3: covers expired/archived/corrupt-ciphertext portal outbox branches, concurrent unsubscribe minting, and non-rate-limit route errors', async () => {
    const { encryptPortalToken, PORTAL_TOKEN_PURPOSE, PORTAL_MAGIC_LINK_PURPOSE, hashPortalToken } =
      await import('@/server/portal/token');

    const stages = await dbClient.select().from(pipelineStages);
    const archivedStage = stages.find((s) => s.category === 'archived');
    if (!archivedStage) throw new Error('Expected archived stage');

    // 1. Expired portal link suppresses portal_invite and revoked link suppresses portal_message_owner
    const linkId = generateUuidV7();
    const rawPortalTok = 'edge-portal-tok-1';
    await dbClient.insert(portalLinks).values({
      id: linkId,
      projectId,
      clientId,
      isEnabled: true,
      magicLinkEnabled: true,
      tokenHash: hashPortalToken(rawPortalTok),
      tokenEncrypted: await encryptPortalToken(rawPortalTok, PORTAL_TOKEN_PURPOSE),
      expiresAt: new Date(Date.now() - 60_000),
    });

    await dbClient.insert(emailOutbox).values([
      {
        id: generateUuidV7(),
        kind: 'portal_invite',
        portalLinkId: linkId,
        payload: { projectId, clientId, contactId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_message_owner',
        portalLinkId: linkId,
        payload: { projectId, clientId },
        status: 'PENDING',
      },
    ]);
    const expiredRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(expiredRes.suppressedCount).toBe(2);

    // 2. Active portal link with corrupt ciphertext suppresses portal_invite, portal_message_client, and portal_magic_link
    await dbClient
      .update(portalLinks)
      .set({
        expiresAt: null,
        tokenEncrypted: 'corrupt-ciphertext',
      })
      .where(eq(portalLinks.id, linkId));

    await dbClient.insert(emailOutbox).values([
      {
        id: generateUuidV7(),
        kind: 'portal_invite',
        portalLinkId: linkId,
        payload: { projectId, clientId, contactId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_message_client',
        portalLinkId: linkId,
        payload: { projectId, clientId },
        status: 'PENDING',
      },
    ]);
    const corruptLinkRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(corruptLinkRes.suppressedCount).toBe(2);

    // 3. Valid portal link, corrupt magic-link ciphertext + expired magic-link + disabled magicLinkEnabled
    await dbClient
      .update(portalLinks)
      .set({
        tokenEncrypted: await encryptPortalToken(rawPortalTok, PORTAL_TOKEN_PURPOSE),
      })
      .where(eq(portalLinks.id, linkId));

    const corruptMagicId = generateUuidV7();
    const expiredMagicId = generateUuidV7();
    await dbClient.insert(portalMagicLinkTokens).values([
      {
        id: corruptMagicId,
        portalLinkId: linkId,
        clientId,
        contactId,
        tokenHash: hashPortalToken('corrupt-magic-1'),
        tokenEncrypted: 'corrupt-magic-ciphertext',
        expiresAt: new Date(Date.now() + 600_000),
      },
      {
        id: expiredMagicId,
        portalLinkId: linkId,
        clientId,
        contactId,
        tokenHash: hashPortalToken('expired-magic-1'),
        tokenEncrypted: await encryptPortalToken('expired-magic-1', PORTAL_MAGIC_LINK_PURPOSE),
        expiresAt: new Date(Date.now() - 10_000),
      },
    ]);

    await dbClient.insert(emailOutbox).values([
      {
        id: generateUuidV7(),
        kind: 'portal_magic_link',
        portalLinkId: linkId,
        payload: { magicLinkTokenId: corruptMagicId, projectId, clientId, contactId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_magic_link',
        portalLinkId: linkId,
        payload: { magicLinkTokenId: expiredMagicId, projectId, clientId, contactId },
        status: 'PENDING',
      },
    ]);
    const magicSuppressRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(magicSuppressRes.suppressedCount).toBe(2);

    // 4. portal_message_client with portalLinkId: null resolves active link via payload.projectId
    const [insertedMsg] = await dbClient
      .insert(portalMessages)
      .values({
        id: generateUuidV7(),
        projectId,
        clientId,
        authorRole: 'owner',
        body: 'Fallback link check body',
      })
      .returning({ id: portalMessages.id });
    await dbClient.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_message_client',
      portalLinkId: null,
      payload: { messageId: insertedMsg?.id, projectId, clientId },
      status: 'PENDING',
    });
    const fallbackClientMails: CapturedMail[] = [];
    const fallbackClientRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter(fallbackClientMails, false),
    });
    expect(fallbackClientRes.sentCount).toBe(1);
    expect(fallbackClientMails[0]?.text).not.toContain('Fallback link check body');

    // 5. Archived project suppresses portal_invite
    await dbClient
      .update(projects)
      .set({ stageId: archivedStage.id })
      .where(eq(projects.id, projectId));
    await dbClient.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'portal_invite',
      portalLinkId: linkId,
      payload: { projectId, clientId, contactId },
      status: 'PENDING',
    });
    const archivedSuppressRes = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter([], false),
    });
    expect(archivedSuppressRes.suppressedCount).toBe(1);

    // 6. Concurrent getOrCreateUnsubscribeToken calls converge cleanly on single row
    const [unsubA, unsubB] = await Promise.all([
      getOrCreateUnsubscribeToken(dbClient, contactId, clientId),
      getOrCreateUnsubscribeToken(dbClient, contactId, clientId),
    ]);
    expect(unsubA.id).toBe(unsubB.id);
    expect(unsubA.rawToken).toBe(unsubB.rawToken);

    // 7. Route oversized body -> 400; invalid token over 256 chars -> 404
    const oversizedBodyRes = await unsubscribePostRoute(
      new NextRequest(`https://studio.example.com/api/public/unsubscribe/${unsubA.rawToken}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '192.0.2.70',
        },
        body: 'List-Unsubscribe=One-Click&pad=' + 'a'.repeat(5000),
      }),
      {
        params: Promise.resolve({ token: unsubA.rawToken }),
        client: dbClient,
      },
    );
    expect(oversizedBodyRes.status).toBe(400);

    const oversizedTokRes = await unsubscribePostRoute(
      new NextRequest(`https://studio.example.com/api/public/unsubscribe/tok`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '192.0.2.71' },
        body: 'List-Unsubscribe=One-Click',
      }),
      {
        params: Promise.resolve({ token: 't'.repeat(300) }),
        client: dbClient,
      },
    );
    expect(oversizedTokRes.status).toBe(404);

    // 8. Corrupt multipart body -> 400; missing x-forwarded-for falls back to 'unknown' IP bucket
    const badMultipartRes = await unsubscribePostRoute(
      new NextRequest(`https://studio.example.com/api/public/unsubscribe/${unsubA.rawToken}`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=invalid' },
        body: 'not-multipart',
      }),
      {
        params: Promise.resolve({ token: unsubA.rawToken }),
        client: dbClient,
      },
    );
    expect(badMultipartRes.status).toBe(400);

    // 9. Corrupt unsubscribe_tokens.tokenEncrypted rotates cleanly; redacted contact email returns invalid
    await dbClient
      .update(unsubscribeTokens)
      .set({ tokenEncrypted: 'corrupt-unsub-cipher' })
      .where(eq(unsubscribeTokens.contactId, contactId));
    const reRotatedUnsub = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
    expect(reRotatedUnsub.rawToken).not.toBe(unsubA.rawToken);

    await dbClient
      .update(clientContacts)
      .set({ email: 'erased@redacted.local' })
      .where(eq(clientContacts.id, contactId));
    const redactedInfo = await getUnsubscribeConfirmationInfo(reRotatedUnsub.rawToken, dbClient);
    expect(redactedInfo.valid).toBe(false);
    const redactedConfirm = await confirmUnsubscribeAction(reRotatedUnsub.rawToken, dbClient);
    expect(redactedConfirm.success).toBe(false);

    // 10. Automation outbox ignores corrupt portal_links.tokenEncrypted without crashing send
    await dbClient
      .update(clientContacts)
      .set({ email: 'emma@example.com' })
      .where(eq(clientContacts.id, contactId));
    await dbClient
      .update(projects)
      .set({ stageId: inquiryStageId })
      .where(eq(projects.id, projectId));
    await dbClient
      .update(portalLinks)
      .set({ isEnabled: true, revokedAt: null, expiresAt: null, tokenEncrypted: 'corrupt-portal' })
      .where(eq(portalLinks.id, linkId));

    const tmplId2 = generateUuidV7();
    await dbClient.insert(emailTemplates).values({
      id: tmplId2,
      slug: 'tx-corrupt-portal-url',
      name: 'Tx Corrupt Portal',
      category: 'transactional',
      subjectEn: 'Hello {{client.name}}',
      bodyEn: 'Link: {{portal.url}}',
      subjectDe: 'Hallo {{client.name}}',
      bodyDe: 'Link: {{portal.url}}',
      includeHtmlPart: false,
      isActive: true,
    });
    const autoId2 = generateUuidV7();
    await dbClient.insert(workflowAutomations).values({
      id: autoId2,
      name: 'Tx Corrupt Portal Rule',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: bookedStageId },
      actionsJson: [{ type: 'send_email', templateId: tmplId2, recipientMode: 'primary_contact' }],
      isEnabled: true,
    });
    const runId2 = generateUuidV7();
    const [run2] = await dbClient
      .insert(automationRuns)
      .values({
        id: runId2,
        automationId: autoId2,
        automationNameSnapshot: 'Tx Corrupt Portal Rule',
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `dedupe-${runId2}`,
        status: 'pending',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
      })
      .returning();
    if (!run2) throw new Error('Expected run2');
    await executeClaimedAutomationRun(dbClient, run2);
    const txMails2: CapturedMail[] = [];
    const txBatch2 = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter(txMails2, false),
    });
    expect(txBatch2.sentCount).toBe(1);
    expect(txMails2[0]?.text).toBe('Link: ');

    // 11. portal_magic_link suppressed when magicLinkEnabled is false; portal_message_owner without portalLinkId sends
    await dbClient
      .update(portalLinks)
      .set({
        magicLinkEnabled: false,
        tokenEncrypted: await encryptPortalToken(rawPortalTok, PORTAL_TOKEN_PURPOSE),
      })
      .where(eq(portalLinks.id, linkId));
    await dbClient.insert(emailOutbox).values([
      {
        id: generateUuidV7(),
        kind: 'portal_magic_link',
        portalLinkId: linkId,
        payload: { magicLinkTokenId: corruptMagicId, projectId, clientId, contactId },
        status: 'PENDING',
      },
      {
        id: generateUuidV7(),
        kind: 'portal_message_owner',
        portalLinkId: null,
        payload: { projectId, clientId },
        status: 'PENDING',
      },
    ]);
    const ownerMails2: CapturedMail[] = [];
    const mixedRes2 = await processEmailOutboxBatch({
      dbClient,
      transporter: createFakeTransporter(ownerMails2, false),
    });
    expect(mixedRes2.suppressedCount).toBe(1);
    expect(mixedRes2.sentCount).toBe(1);
  });

  it('AC-1: Europe/Berlin midnight crossing (2027-01-01T23:25:00Z) withdraws marketing consent with effectiveOn=2027-01-02 via both confirmUnsubscribeAction and RFC 8058 POST, and suppresses E8 marketing automation', async () => {
    const templateId = generateUuidV7();
    await dbClient.insert(emailTemplates).values({
      id: templateId,
      slug: 'berlin-midnight-marketing',
      name: 'Berlin Midnight Marketing',
      category: 'marketing',
      subjectEn: 'Studio Update',
      bodyEn: 'Body',
      subjectDe: 'Studio-Update',
      bodyDe: 'Inhalt',
      includeHtmlPart: false,
      isActive: true,
    });
    const automationId = generateUuidV7();
    await dbClient.insert(workflowAutomations).values({
      id: automationId,
      name: 'Berlin Midnight Rule',
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: bookedStageId },
      actionsJson: [{ type: 'send_email', templateId, recipientMode: 'primary_contact' }],
      isEnabled: true,
    });

    // Studio is already seeded in Europe/Berlin; test at 2027-01-01T23:25:00Z (2027-01-02 00:25 Berlin)
    const berlinCrossingNow = new Date('2027-01-01T23:25:00Z');
    const priorGrantTime = new Date('2027-01-01T23:20:00Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(berlinCrossingNow);

    try {
      // Path A: /u/[token] confirmUnsubscribeAction
      await dbClient.insert(consentRecords).values({
        id: generateUuidV7(),
        contactId,
        purpose: 'marketing',
        status: 'granted',
        effectiveOn: '2027-01-02',
        method: 'in_person',
        recordedByActorType: 'owner',
        recordedByActorId: ownerUserId,
        createdAt: priorGrantTime,
      });

      const unsubA = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
      mockHeadersMap.set('x-forwarded-for', '203.0.113.111');
      const actionRes = await confirmUnsubscribeAction(unsubA.rawToken, dbClient);
      expect(actionRes.success).toBe(true);
      if (!actionRes.success) throw new Error('Expected action withdrawal success');
      expect(actionRes.data.alreadyWithdrawn).toBe(false);

      const withdrawnRowsA = await dbClient
        .select()
        .from(consentRecords)
        .where(
          and(eq(consentRecords.contactId, contactId), eq(consentRecords.status, 'withdrawn')),
        );
      expect(withdrawnRowsA).toHaveLength(1);
      expect(withdrawnRowsA[0]?.effectiveOn).toBe('2027-01-02');
      expect(withdrawnRowsA[0]?.method).toBe('unsubscribe_link');
      expect(withdrawnRowsA[0]?.recordedByActorType).toBe('token');

      expect((await getLatestConsentRecord(contactId, 'marketing', dbClient))?.status).toBe(
        'withdrawn',
      );
      const clientListA = await listConsentsForClient(clientId, dbClient);
      expect(clientListA.contacts[0]?.marketing?.status).toBe('withdrawn');
      expect(
        (await getUnsubscribeConfirmationInfo(unsubA.rawToken, dbClient)).alreadyWithdrawn,
      ).toBe(true);
      expect(await resolveLatestMarketingConsent(contactId, dbClient)).toBe('withdrawn');

      const runAId = generateUuidV7();
      const [runA] = await dbClient
        .insert(automationRuns)
        .values({
          id: runAId,
          automationId,
          automationNameSnapshot: 'Berlin Midnight Rule',
          projectId,
          clientId,
          triggerType: 'stage_changed',
          dedupeKey: `dedupe-${runAId}`,
          status: 'pending',
          scheduledFor: berlinCrossingNow,
          chainId: generateUuidV7(),
        })
        .returning();
      if (!runA) throw new Error('Expected runA');
      const execA = await executeClaimedAutomationRun(dbClient, runA, { now: berlinCrossingNow });
      expect(execA.status).toBe('skipped');
      expect(execA.skipReason).toBe('missing_marketing_consent');

      // Path B: RFC 8058 POST /api/public/unsubscribe/[token] on a second client/contact
      const clientBId = generateUuidV7();
      await dbClient.insert(clients).values({
        id: clientBId,
        kind: 'person',
        displayName: 'Liam Weber',
        preferredLocale: 'de',
      });
      const contactBId = generateUuidV7();
      await dbClient.insert(clientContacts).values({
        id: contactBId,
        clientId: clientBId,
        givenName: 'Liam',
        familyName: 'Weber',
        email: 'liam@example.org',
        emailNormalized: 'liam@example.org',
        isPrimary: true,
      });
      const projectBId = generateUuidV7();
      await dbClient.insert(projects).values({
        id: projectBId,
        clientId: clientBId,
        title: 'Berlin Midnight Shoot B',
        projectTypeKey: 'portrait',
        stageId: inquiryStageId,
        currency: 'EUR',
      });
      await dbClient.insert(consentRecords).values({
        id: generateUuidV7(),
        contactId: contactBId,
        purpose: 'marketing',
        status: 'granted',
        effectiveOn: '2027-01-02',
        method: 'in_person',
        recordedByActorType: 'owner',
        recordedByActorId: ownerUserId,
        createdAt: priorGrantTime,
      });

      const unsubB = await getOrCreateUnsubscribeToken(dbClient, contactBId, clientBId);
      const postRes = await unsubscribePostRoute(
        new NextRequest(`https://studio.example.com/api/public/unsubscribe/${unsubB.rawToken}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '203.0.113.112',
          },
          body: 'List-Unsubscribe=One-Click',
        }),
        {
          params: Promise.resolve({ token: unsubB.rawToken }),
          client: dbClient,
        },
      );
      expect(postRes.status).toBe(200);
      expect(await postRes.json()).toEqual({ unsubscribed: true, alreadyWithdrawn: false });

      const withdrawnRowsB = await dbClient
        .select()
        .from(consentRecords)
        .where(
          and(eq(consentRecords.contactId, contactBId), eq(consentRecords.status, 'withdrawn')),
        );
      expect(withdrawnRowsB).toHaveLength(1);
      expect(withdrawnRowsB[0]?.effectiveOn).toBe('2027-01-02');
      expect(withdrawnRowsB[0]?.method).toBe('unsubscribe_link');
      expect(withdrawnRowsB[0]?.recordedByActorType).toBe('token');

      expect((await getLatestConsentRecord(contactBId, 'marketing', dbClient))?.status).toBe(
        'withdrawn',
      );
      const clientListB = await listConsentsForClient(clientBId, dbClient);
      expect(clientListB.contacts[0]?.marketing?.status).toBe('withdrawn');
      expect(
        (await getUnsubscribeConfirmationInfo(unsubB.rawToken, dbClient)).alreadyWithdrawn,
      ).toBe(true);
      expect(await resolveLatestMarketingConsent(contactBId, dbClient)).toBe('withdrawn');

      const runBId = generateUuidV7();
      const [runB] = await dbClient
        .insert(automationRuns)
        .values({
          id: runBId,
          automationId,
          automationNameSnapshot: 'Berlin Midnight Rule',
          projectId: projectBId,
          clientId: clientBId,
          triggerType: 'stage_changed',
          dedupeKey: `dedupe-${runBId}`,
          status: 'pending',
          scheduledFor: berlinCrossingNow,
          chainId: generateUuidV7(),
        })
        .returning();
      if (!runB) throw new Error('Expected runB');
      const execB = await executeClaimedAutomationRun(dbClient, runB, { now: berlinCrossingNow });
      expect(execB.status).toBe('skipped');
      expect(execB.skipReason).toBe('missing_marketing_consent');

      const suppressed = await dbClient
        .select()
        .from(emailMessages)
        .where(
          and(
            eq(emailMessages.clientId, clientBId),
            eq(emailMessages.suppressionReason, 'missing_marketing_consent'),
          ),
        );
      expect(suppressed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('AC-2: westward timezone shift clamping (effectiveOn > todayInStudio) and monotonic clock-skew createdAt protection ensure withdrawn wins across all consent readers', async () => {
    // Shift studio to America/Los_Angeles (UTC-8)
    await dbClient.update(studioSettings).set({ timezone: 'America/Los_Angeles' });

    const now = new Date('2027-01-02T10:00:00Z'); // todayInStudio = '2027-01-02' in America/Los_Angeles

    // Case 1: Westward shift where latest granted effectiveOn ('2027-01-03') > todayInStudio ('2027-01-02')
    await dbClient.insert(consentRecords).values({
      id: generateUuidV7(),
      contactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2027-01-03',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUserId,
      createdAt: new Date('2027-01-02T09:55:00Z'),
    });

    const unsub1 = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);
    const res1 = await confirmUnsubscribeByToken(unsub1.rawToken, { db: dbClient, now });
    expect(res1.status).toBe('withdrawn');
    if (res1.status !== 'withdrawn') throw new Error('Expected withdrawn');
    expect(res1.alreadyWithdrawn).toBe(false);

    const [withdrawn1] = await dbClient
      .select()
      .from(consentRecords)
      .where(and(eq(consentRecords.contactId, contactId), eq(consentRecords.status, 'withdrawn')));
    expect(withdrawn1?.effectiveOn).toBe('2027-01-03');
    expect(withdrawn1?.createdAt.getTime()).toBe(now.getTime());

    expect((await getLatestConsentRecord(contactId, 'marketing', dbClient))?.status).toBe(
      'withdrawn',
    );
    expect((await listConsentsForClient(clientId, dbClient)).contacts[0]?.marketing?.status).toBe(
      'withdrawn',
    );
    expect((await getUnsubscribeConfirmationInfo(unsub1.rawToken, dbClient)).alreadyWithdrawn).toBe(
      true,
    );
    expect(await resolveLatestMarketingConsent(contactId, dbClient)).toBe('withdrawn');

    // Case 2: Clock skew where latestConsent.createdAt >= now AND effectiveOn > todayInStudio
    const client2Id = generateUuidV7();
    await dbClient.insert(clients).values({
      id: client2Id,
      kind: 'person',
      displayName: 'Hannah Clock Skew',
      preferredLocale: 'en',
    });
    const contact2Id = generateUuidV7();
    await dbClient.insert(clientContacts).values({
      id: contact2Id,
      clientId: client2Id,
      givenName: 'Hannah',
      familyName: 'Skew',
      email: 'hannah@example.com',
      emailNormalized: 'hannah@example.com',
      isPrimary: true,
    });

    const skewedCreatedAt = new Date('2027-01-02T10:05:00Z');
    await dbClient.insert(consentRecords).values({
      id: generateUuidV7(),
      contactId: contact2Id,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2027-01-03',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUserId,
      createdAt: skewedCreatedAt,
    });

    const unsub2 = await getOrCreateUnsubscribeToken(dbClient, contact2Id, client2Id);
    const res2 = await confirmUnsubscribeByToken(unsub2.rawToken, { db: dbClient, now });
    expect(res2.status).toBe('withdrawn');
    if (res2.status !== 'withdrawn') throw new Error('Expected withdrawn');
    expect(res2.alreadyWithdrawn).toBe(false);

    const [withdrawn2] = await dbClient
      .select()
      .from(consentRecords)
      .where(and(eq(consentRecords.contactId, contact2Id), eq(consentRecords.status, 'withdrawn')));
    expect(withdrawn2?.effectiveOn).toBe('2027-01-03');
    expect(withdrawn2?.createdAt.getTime()).toBeGreaterThan(skewedCreatedAt.getTime());

    expect((await getLatestConsentRecord(contact2Id, 'marketing', dbClient))?.status).toBe(
      'withdrawn',
    );
    expect((await listConsentsForClient(client2Id, dbClient)).contacts[0]?.marketing?.status).toBe(
      'withdrawn',
    );
    expect((await getUnsubscribeConfirmationInfo(unsub2.rawToken, dbClient)).alreadyWithdrawn).toBe(
      true,
    );
    expect(await resolveLatestMarketingConsent(contact2Id, dbClient)).toBe('withdrawn');

    // Case 3: Missing studio_settings row or empty studio_name/timezone falls back safely inside confirmUnsubscribeByToken
    await dbClient.delete(studioSettings);
    const client3Id = generateUuidV7();
    await dbClient.insert(clients).values({
      id: client3Id,
      kind: 'person',
      displayName: 'Fallback Studio Client',
      preferredLocale: 'en',
    });
    const contact3Id = generateUuidV7();
    await dbClient.insert(clientContacts).values({
      id: contact3Id,
      clientId: client3Id,
      givenName: 'Fallback',
      familyName: 'Client',
      email: 'fallback@example.org',
      emailNormalized: 'fallback@example.org',
      isPrimary: true,
    });
    const unsub3 = await getOrCreateUnsubscribeToken(dbClient, contact3Id, client3Id);
    const res3 = await confirmUnsubscribeByToken(unsub3.rawToken, { db: dbClient, now });
    expect(res3.status).toBe('withdrawn');
    if (res3.status === 'withdrawn') {
      expect(res3.studioName).toBe('Photo Studio');
    }

    // Empty studio_name / timezone values fall back to 'Photo Studio' and 'UTC'
    await dbClient.update(studioSettings).set({ studio_name: '', timezone: '' });
    const infoFallback = await getUnsubscribeConfirmationInfo(unsub3.rawToken, dbClient);
    expect(infoFallback.studioName).toBe('Photo Studio');

    // Throwing DB in loadStudioSettingsSafe falls back cleanly to 'Photo Studio' / 'UTC'
    const brokenInfoDb = {
      select: () => {
        throw new Error('studio_settings read error');
      },
    } as unknown as DbClient;
    const brokenInfo = await getUnsubscribeConfirmationInfo(
      null as unknown as string,
      brokenInfoDb,
    );
    expect(brokenInfo).toEqual({
      valid: false,
      studioName: 'Photo Studio',
      alreadyWithdrawn: false,
    });
  });

  it('AC-3: invalid, unknown, and redacted-contact tokens fail closed with zero consent rows and zero PII/raw-token logs', async () => {
    const infoSpy = vi.spyOn(logger, 'info');
    const warnSpy = vi.spyOn(logger, 'warn');
    const errorSpy = vi.spyOn(logger, 'error');

    const rawSecretToken = 'unknown-secret-token-ac3-xyz';
    const unsub = await getOrCreateUnsubscribeToken(dbClient, contactId, clientId);

    try {
      // Unknown or blank token across direct helper, server action, and RFC 8058 route
      expect(await confirmUnsubscribeByToken('   ', { db: dbClient })).toEqual({
        status: 'invalid',
      });
      expect(await confirmUnsubscribeByToken(rawSecretToken, { db: dbClient })).toEqual({
        status: 'invalid',
      });
      mockHeadersMap.set('x-forwarded-for', '203.0.113.120');
      const actionUnknown = await confirmUnsubscribeAction(rawSecretToken, dbClient);
      expect(actionUnknown).toEqual({
        success: false,
        code: 'NOT_FOUND',
        error: 'Unsubscribe link is invalid or unavailable',
      });

      const routeUnknown = await unsubscribePostRoute(
        new NextRequest(`https://studio.example.com/api/public/unsubscribe/${rawSecretToken}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '203.0.113.121',
          },
          body: 'List-Unsubscribe=One-Click',
        }),
        {
          params: Promise.resolve({ token: rawSecretToken }),
          client: dbClient,
        },
      );
      expect(routeUnknown.status).toBe(404);

      // Redacted contact fails closed
      await dbClient
        .update(clientContacts)
        .set({ email: 'erased@redacted.local' })
        .where(eq(clientContacts.id, contactId));

      expect(await confirmUnsubscribeByToken(unsub.rawToken, { db: dbClient })).toEqual({
        status: 'invalid',
      });
      mockHeadersMap.set('x-forwarded-for', '203.0.113.122');
      const actionRedacted = await confirmUnsubscribeAction(unsub.rawToken, dbClient);
      expect(actionRedacted.success).toBe(false);
      if (!actionRedacted.success) expect(actionRedacted.code).toBe('NOT_FOUND');

      const routeRedacted = await unsubscribePostRoute(
        new NextRequest(`https://studio.example.com/api/public/unsubscribe/${unsub.rawToken}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': '203.0.113.123',
          },
          body: 'List-Unsubscribe=One-Click',
        }),
        {
          params: Promise.resolve({ token: unsub.rawToken }),
          client: dbClient,
        },
      );
      expect(routeRedacted.status).toBe(404);

      // Zero consent records inserted
      const allConsents = await dbClient.select().from(consentRecords);
      expect(allConsents).toHaveLength(0);

      // Zero raw tokens, emails, or client names in logs
      const allLogCalls = [
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ].map((call) => JSON.stringify(call));
      for (const serialized of allLogCalls) {
        expect(serialized).not.toContain(rawSecretToken);
        expect(serialized).not.toContain(unsub.rawToken);
        expect(serialized).not.toContain('emma@example.com');
        expect(serialized).not.toContain('Emma & Liam');
      }
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
