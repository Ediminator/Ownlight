import crypto from 'node:crypto';
import path from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { and, desc, eq } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { createIsolatedTestDatabase } from './db-test-helper';
import { user } from '@/server/db/schema/auth';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { consentRecords } from '@/server/db/schema/consents';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { emailTemplates, workflowAutomations, emailMessages } from '@/server/db/schema/automations';
import {
  portalMagicLinkTokens,
  portalSessions,
  unsubscribeTokens,
} from '@/server/db/schema/portal';
import { auditEvents } from '@/server/db/schema/audit';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { setTestTransporter } from '@/server/auth/email';
import { runAutomationWorkerTick } from '@/server/worker/automation-worker';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';
import { transitionProjectStage } from '@/server/projects/service';
import {
  exchangePortalMagicLink,
  getOrCreatePortalLink,
  inspectPortalMagicLink,
  requestPortalMagicLink,
  rotatePortalLink,
  sendClientPortalMessage,
  sendOwnerPortalMessage,
  sendPortalInvite,
  signOutPortalSession,
} from '@/server/portal/service';
import { resolvePortalSessionByToken } from '@/server/portal/service-auth';
import {
  confirmUnsubscribeByToken,
  getUnsubscribeConfirmationInfo,
} from '@/server/portal/unsubscribe';
import { generateExport } from '@/server/privacy/export/service';

export interface E9WorkerDriverResult {
  enPortalToken: string;
  dePortalToken: string;
  rotatedEnPortalToken: string;
  enInviteSentCount: number;
  deInviteSentCount: number;
  clientMsgAlertSentCount: number;
  ownerReplyAlertSentCount: number;
  magicMailSentCount: number;
  magicEncryptedBeforeSend: boolean;
  magicEncryptedAfterSend: boolean;
  magicEncryptedAfterExchange: boolean;
  magicInspectStatusBeforePost: string;
  magicExchangeSuccess: boolean;
  sessionRevokedOnSignOut: boolean;
  oldTokenRejectedAfterRotation: boolean;
  sessionRevokedOnRotation: boolean;
  rotatedTokenWorks: boolean;
  marketingSentCount: number;
  unsubGetValid: boolean;
  unsubGetAlreadyWithdrawn: boolean;
  consentStatusAfterGet: string | null;
  unsubConfirmStatus: string;
  consentStatusAfterPost: string | null;
  consentMethodAfterPost: string | null;
  consentWithdrawnTimelineCount: number;
  subsequentMarketingSentCount: number;
  subsequentMarketingSuppressedCount: number;
  subsequentEmailStatus: string | null;
  subsequentEmailReason: string | null;
  dsarHasClientPortal: boolean;
  dsarPortalRecordTypes: string[];
  dsarLeaksSecrets: boolean;
  auditCount: number;
  auditLeaksSecretsOrBodies: boolean;
  secretClientBody: string;
  secretOwnerBody: string;
}

export async function runE9WorkerAndSmtpVerification(options: {
  smtpPort: number;
  drizzleDir: string;
}): Promise<E9WorkerDriverResult> {
  const origEncKey = process.env.ENCRYPTION_KEY;
  const origAuthSecret = process.env.AUTH_SECRET;
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  const runtimeKey = crypto.randomBytes(32).toString('hex');
  process.env.ENCRYPTION_KEY = runtimeKey;
  process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

  const testDb = await createIsolatedTestDatabase({
    fresh: true,
    drizzleDir: options.drizzleDir,
  });
  const dbClient = testDb.db as unknown as DbClient;

  const globalBag = globalThis as unknown as {
    db?: DbClient;
    __e9MockCookies?: Map<string, string>;
    __e9MockHeaders?: Map<string, string>;
  };
  const prevGlobalDb = globalBag.db;
  globalBag.db = dbClient;
  globalBag.__e9MockCookies = new Map<string, string>();
  globalBag.__e9MockHeaders = new Map<string, string>();

  const smtpTransporter: Transporter = nodemailer.createTransport({
    host: '127.0.0.1',
    port: options.smtpPort,
    secure: false,
    ignoreTLS: true,
  });
  setTestTransporter(smtpTransporter);

  const secretClientBody = 'E9_CLIENT_PRIVATE_MSG_<script>alert(1)</script>';
  const secretOwnerBody = 'E9_OWNER_PRIVATE_REPLY_TOP_SECRET';

  try {
    const [ownerRow] = await dbClient
      .insert(user)
      .values({
        name: 'Studio Owner',
        email: 'owner@example.org',
        emailVerified: true,
        role: 'owner',
      })
      .returning();
    if (!ownerRow) throw new Error('Failed to insert owner');

    const ownerSession = await createSession(ownerRow.id, dbClient);
    globalBag.__e9MockCookies.set(SESSION_COOKIE_NAME, ownerSession.token);

    await dbClient.insert(studioSettings).values({
      studio_name: 'Solstice & Co. Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
    });

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const stageByKey = new Map(stages.map((s) => [s.key, s.id]));
    const stageInquiryId = stageByKey.get('inquiry');
    const stageEditingId = stageByKey.get('editing');
    const stageDeliveredId = stageByKey.get('delivered');
    if (!stageInquiryId || !stageEditingId || !stageDeliveredId) {
      throw new Error('Missing seeded pipeline stages');
    }

    const [enClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Clara & Jonas',
        preferredLocale: 'en',
      })
      .returning();
    if (!enClient) throw new Error('Failed to create EN client');

    const [enContact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: enClient.id,
        givenName: 'Clara',
        familyName: 'Meyer',
        email: 'clara.e9@example.org',
        emailNormalized: 'clara.e9@example.org',
        isPrimary: true,
      })
      .returning();
    if (!enContact) throw new Error('Failed to create EN contact');

    const [enProject] = await dbClient
      .insert(projects)
      .values({
        clientId: enClient.id,
        stageId: stageInquiryId,
        title: 'Autumn Courtyard Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 350_000,
      })
      .returning();
    if (!enProject) throw new Error('Failed to create EN project');

    const [deClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Mira & Lukas',
        preferredLocale: 'de',
      })
      .returning();
    if (!deClient) throw new Error('Failed to create DE client');

    const [deContact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: deClient.id,
        givenName: 'Mira',
        familyName: 'Becker',
        email: 'mira.e9@example.de.example.org',
        emailNormalized: 'mira.e9@example.de.example.org',
        isPrimary: true,
      })
      .returning();
    if (!deContact) throw new Error('Failed to create DE contact');

    const [deProject] = await dbClient
      .insert(projects)
      .values({
        clientId: deClient.id,
        stageId: stageInquiryId,
        title: 'Herbst-Hochzeit am See',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 380_000,
      })
      .returning();
    if (!deProject) throw new Error('Failed to create DE project');

    // 1. Portal Links & Invites in EN and DE
    const enLink = await getOrCreatePortalLink(enProject.id, undefined, dbClient);
    const deLink = await getOrCreatePortalLink(deProject.id, undefined, dbClient);
    if (!enLink.rawToken || !deLink.rawToken) {
      throw new Error('Expected raw portal tokens for EN and DE projects');
    }

    await sendPortalInvite(enProject.id, undefined, dbClient);
    const enInviteBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    await sendPortalInvite(deProject.id, undefined, dbClient);
    const deInviteBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    // 2. Plain-text messaging & zero-body SMTP alerts (client -> owner, owner -> client)
    const clientMsgRes = await sendClientPortalMessage(
      { portalToken: enLink.rawToken, body: secretClientBody },
      { clientIp: '192.0.2.50' },
      dbClient,
    );
    if (!clientMsgRes.success) {
      throw new Error(`sendClientPortalMessage failed: ${clientMsgRes.error}`);
    }
    const clientMsgBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    await sendOwnerPortalMessage(
      { projectId: enProject.id, body: secretOwnerBody },
      undefined,
      dbClient,
    );
    const ownerReplyBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    // 3. Magic-link request -> outbox send (clears token_encrypted) -> GET inspect -> POST exchange -> Sign out
    const magicReq = await requestPortalMagicLink(
      { email: 'clara.e9@example.org', locale: 'en' },
      { clientIp: '198.51.100.51' },
      dbClient,
    );
    if (!magicReq.success) {
      throw new Error(`requestPortalMagicLink failed: ${magicReq.error}`);
    }

    const [magicRowBeforeSend] = await dbClient
      .select({
        id: portalMagicLinkTokens.id,
        tokenEncrypted: portalMagicLinkTokens.tokenEncrypted,
      })
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.portalLinkId, enLink.id))
      .orderBy(desc(portalMagicLinkTokens.createdAt))
      .limit(1);
    const magicEncryptedBeforeSend = Boolean(magicRowBeforeSend?.tokenEncrypted);

    const magicBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    const [magicRowAfterSend] = await dbClient
      .select({
        id: portalMagicLinkTokens.id,
        tokenEncrypted: portalMagicLinkTokens.tokenEncrypted,
        consumedAt: portalMagicLinkTokens.consumedAt,
      })
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, magicRowBeforeSend?.id ?? ''))
      .limit(1);
    const magicEncryptedAfterSend = Boolean(magicRowAfterSend?.tokenEncrypted);

    // Note: raw magic token is captured by FakeSmtpServer in the spec; here we also mint/exchange a second
    // magic link or read from a second request? Wait: the test spec has FakeSmtpServer in parent process,
    // so let's test inspect/exchange on a magic link where we keep token via decryptPortalToken BEFORE send,
    // or wait: let's decrypt it before send so the driver can verify inspect & exchange directly too!
    const magicReq2 = await requestPortalMagicLink(
      { email: 'clara.e9@example.org', locale: 'en' },
      { clientIp: '198.51.100.52' },
      dbClient,
    );
    if (!magicReq2.success) {
      throw new Error(`Second magic link request failed: ${magicReq2.error}`);
    }
    const [magicRow2] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.portalLinkId, enLink.id))
      .orderBy(desc(portalMagicLinkTokens.createdAt))
      .limit(1);
    if (!magicRow2?.tokenEncrypted) {
      throw new Error('Expected encrypted magic token on second request');
    }
    const { decryptPortalToken, PORTAL_MAGIC_LINK_PURPOSE } = await import('@/server/portal/token');
    const rawMagicToken2 = await decryptPortalToken(
      magicRow2.tokenEncrypted,
      PORTAL_MAGIC_LINK_PURPOSE,
    );
    await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });

    const inspectBefore = await inspectPortalMagicLink(rawMagicToken2, dbClient);
    const exchangeRes = await exchangePortalMagicLink(
      rawMagicToken2,
      { clientIp: '198.51.100.53' },
      dbClient,
    );
    const [magicRow2AfterExchange] = await dbClient
      .select({ tokenEncrypted: portalMagicLinkTokens.tokenEncrypted })
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.id, magicRow2.id))
      .limit(1);
    const magicEncryptedAfterExchange = Boolean(magicRow2AfterExchange?.tokenEncrypted);

    if (!exchangeRes.success) {
      throw new Error(`exchangePortalMagicLink failed: ${exchangeRes.error}`);
    }
    const session1Id = exchangeRes.data.sessionId;
    await signOutPortalSession(dbClient);
    const [session1AfterSignOut] = await dbClient
      .select({ revokedAt: portalSessions.revokedAt })
      .from(portalSessions)
      .where(eq(portalSessions.id, session1Id))
      .limit(1);
    const sessionRevokedOnSignOut = session1AfterSignOut?.revokedAt !== null;

    // 4. Create another active session via magic link, then rotate portal link -> verifies session revoked & old token fails
    const magicReq3 = await requestPortalMagicLink(
      { email: 'clara.e9@example.org', locale: 'en' },
      { clientIp: '198.51.100.54' },
      dbClient,
    );
    if (!magicReq3.success) throw new Error('Third magic link request failed');
    const [magicRow3] = await dbClient
      .select()
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.portalLinkId, enLink.id))
      .orderBy(desc(portalMagicLinkTokens.createdAt))
      .limit(1);
    if (!magicRow3?.tokenEncrypted)
      throw new Error('Expected encrypted magic token on 3rd request');
    const rawMagicToken3 = await decryptPortalToken(
      magicRow3.tokenEncrypted,
      PORTAL_MAGIC_LINK_PURPOSE,
    );
    await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const exchangeRes3 = await exchangePortalMagicLink(
      rawMagicToken3,
      { clientIp: '198.51.100.55' },
      dbClient,
    );
    if (!exchangeRes3.success) throw new Error('Third magic exchange failed');
    const session2Id = exchangeRes3.data.sessionId;

    const rotatedEnLink = await rotatePortalLink(enProject.id, undefined, dbClient);
    if (!rotatedEnLink.rawToken) throw new Error('Expected rotated token');

    let oldTokenRejectedAfterRotation = false;
    try {
      await resolvePortalSessionByToken(enLink.rawToken, dbClient);
    } catch {
      oldTokenRejectedAfterRotation = true;
    }

    const [session2AfterRotation] = await dbClient
      .select({ revokedAt: portalSessions.revokedAt })
      .from(portalSessions)
      .where(eq(portalSessions.id, session2Id))
      .limit(1);
    const sessionRevokedOnRotation = session2AfterRotation?.revokedAt !== null;

    const rotatedSessionCtx = await resolvePortalSessionByToken(rotatedEnLink.rawToken, dbClient);
    const rotatedTokenWorks = rotatedSessionCtx.projectId === enProject.id;

    // 5. E8 Marketing automation + RFC 8058 + /u/[token] unsubscribe + subsequent E8 suppression
    await dbClient.insert(consentRecords).values({
      contactId: enContact.id,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-12-30',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerRow.id,
    });

    const [mktTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'e9-driver-mkt',
        name: 'E9 Driver Marketing',
        category: 'marketing',
        subjectEn: 'Studio news for {{client.name}}',
        subjectDe: 'Studio-Neuigkeiten für {{client.name}}',
        bodyEn: 'Hello {{client.name}}, mini sessions are open! Portal: {{portal.url}}',
        bodyDe: 'Hallo {{client.name}}, Mini-Sessions sind geöffnet! Portal: {{portal.url}}',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!mktTpl) throw new Error('Failed to create marketing template');

    await dbClient.insert(workflowAutomations).values({
      name: 'E9 Marketing Delivered Rule',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: stageDeliveredId },
      actionsJson: [
        { type: 'send_email', templateId: mktTpl.id, recipientMode: 'primary_contact' },
      ],
    });

    await transitionProjectStage(
      { projectId: enProject.id, targetStageId: stageDeliveredId },
      ownerRow.id,
      dbClient,
    );
    await runAutomationWorkerTick({ dbClient });
    const firstMktBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    const [unsubRow] = await dbClient
      .select()
      .from(unsubscribeTokens)
      .where(eq(unsubscribeTokens.contactId, enContact.id))
      .limit(1);
    if (!unsubRow?.tokenEncrypted) {
      throw new Error('Expected persisted unsubscribe token row');
    }
    const { UNSUBSCRIBE_TOKEN_PURPOSE } = await import('@/server/portal/token');
    const rawUnsubToken = await decryptPortalToken(
      unsubRow.tokenEncrypted,
      UNSUBSCRIBE_TOKEN_PURPOSE,
    );

    // GET /u/[token] must NOT mutate consent
    const getInfo = await getUnsubscribeConfirmationInfo(rawUnsubToken, dbClient);
    const [consentAfterGet] = await dbClient
      .select({ status: consentRecords.status })
      .from(consentRecords)
      .where(
        and(eq(consentRecords.contactId, enContact.id), eq(consentRecords.purpose, 'marketing')),
      )
      .orderBy(desc(consentRecords.createdAt), desc(consentRecords.id))
      .limit(1);

    // POST /u/[token] withdraws consent + emits timeline event
    const confirmRes = await confirmUnsubscribeByToken(rawUnsubToken, { db: dbClient });
    const [consentAfterPost] = await dbClient
      .select({ status: consentRecords.status, method: consentRecords.method })
      .from(consentRecords)
      .where(
        and(eq(consentRecords.contactId, enContact.id), eq(consentRecords.purpose, 'marketing')),
      )
      .orderBy(desc(consentRecords.createdAt), desc(consentRecords.id))
      .limit(1);

    const withdrawnTimelineRows = await dbClient
      .select({ id: clientTimelineEvents.id })
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, enClient.id),
          eq(clientTimelineEvents.type, 'consent.withdrawn'),
        ),
      );

    // Subsequent E8 marketing send -> suppressed with missing_marketing_consent
    await transitionProjectStage(
      { projectId: enProject.id, targetStageId: stageEditingId },
      ownerRow.id,
      dbClient,
    );
    await transitionProjectStage(
      { projectId: enProject.id, targetStageId: stageDeliveredId },
      ownerRow.id,
      dbClient,
    );
    const secondTick = await runAutomationWorkerTick({ dbClient });
    const secondMktBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });

    const [suppressedMsg] = await dbClient
      .select({
        status: emailMessages.status,
        suppressionReason: emailMessages.suppressionReason,
      })
      .from(emailMessages)
      .where(and(eq(emailMessages.clientId, enClient.id), eq(emailMessages.category, 'marketing')))
      .orderBy(desc(emailMessages.createdAt), desc(emailMessages.id))
      .limit(1);

    // 6. Zero-secret DSAR Export & Audit PII-free verification
    const exportRes = await generateExport({
      clientId: enClient.id,
      format: 'json',
      locale: 'en',
      actorId: ownerRow.id,
      client: dbClient,
    });
    if (!exportRes) throw new Error('DSAR export returned null');

    const parsedExport = JSON.parse(exportRes.content) as {
      categories?: {
        client_portal?: { record_type: string }[];
      };
    };
    const portalItems = parsedExport.categories?.client_portal ?? [];
    const dsarHasClientPortal = portalItems.length > 0;
    const dsarPortalRecordTypes = Array.from(new Set(portalItems.map((i) => i.record_type))).sort();

    const dsarLeaksSecrets =
      exportRes.content.includes('token_hash') ||
      exportRes.content.includes('tokenHash') ||
      exportRes.content.includes('token_encrypted') ||
      exportRes.content.includes('tokenEncrypted') ||
      exportRes.content.includes('session_token_hash') ||
      exportRes.content.includes('sessionTokenHash') ||
      exportRes.content.includes('request_ip_anonymized') ||
      exportRes.content.includes('sender_ip_anonymized') ||
      exportRes.content.includes(enLink.rawToken) ||
      exportRes.content.includes(rotatedEnLink.rawToken) ||
      exportRes.content.includes(rawMagicToken2) ||
      exportRes.content.includes(rawUnsubToken);

    const allAudits = await dbClient.select().from(auditEvents);
    const serializedAudits = JSON.stringify(allAudits);
    const auditLeaksSecretsOrBodies =
      serializedAudits.includes(secretClientBody) ||
      serializedAudits.includes(secretOwnerBody) ||
      serializedAudits.includes(enLink.rawToken) ||
      serializedAudits.includes(rotatedEnLink.rawToken) ||
      serializedAudits.includes(rawMagicToken2) ||
      serializedAudits.includes(rawUnsubToken) ||
      serializedAudits.includes(runtimeKey);

    return {
      enPortalToken: enLink.rawToken,
      dePortalToken: deLink.rawToken,
      rotatedEnPortalToken: rotatedEnLink.rawToken,
      enInviteSentCount: enInviteBatch.sentCount,
      deInviteSentCount: deInviteBatch.sentCount,
      clientMsgAlertSentCount: clientMsgBatch.sentCount,
      ownerReplyAlertSentCount: ownerReplyBatch.sentCount,
      magicMailSentCount: magicBatch.sentCount,
      magicEncryptedBeforeSend,
      magicEncryptedAfterSend,
      magicEncryptedAfterExchange,
      magicInspectStatusBeforePost: inspectBefore.status,
      magicExchangeSuccess: exchangeRes.success,
      sessionRevokedOnSignOut,
      oldTokenRejectedAfterRotation,
      sessionRevokedOnRotation,
      rotatedTokenWorks,
      marketingSentCount: firstMktBatch.sentCount,
      unsubGetValid: getInfo.valid,
      unsubGetAlreadyWithdrawn: getInfo.alreadyWithdrawn,
      consentStatusAfterGet: consentAfterGet?.status ?? null,
      unsubConfirmStatus: confirmRes.status,
      consentStatusAfterPost: consentAfterPost?.status ?? null,
      consentMethodAfterPost: consentAfterPost?.method ?? null,
      consentWithdrawnTimelineCount: withdrawnTimelineRows.length,
      subsequentMarketingSentCount: secondMktBatch.sentCount,
      subsequentMarketingSuppressedCount: secondTick.skippedCount + secondMktBatch.suppressedCount,
      subsequentEmailStatus: suppressedMsg?.status ?? null,
      subsequentEmailReason: suppressedMsg?.suppressionReason ?? null,
      dsarHasClientPortal,
      dsarPortalRecordTypes,
      dsarLeaksSecrets,
      auditCount: allAudits.length,
      auditLeaksSecretsOrBodies,
      secretClientBody,
      secretOwnerBody,
    };
  } finally {
    setTestTransporter(null);
    globalBag.db = prevGlobalDb;
    delete globalBag.__e9MockCookies;
    delete globalBag.__e9MockHeaders;
    await testDb.destroy();
    if (origEncKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = origEncKey;
    }
    if (origAuthSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = origAuthSecret;
    }
    if (origAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    }
  }
}

if (process.argv[1] && process.argv.length >= 4) {
  const smtpPort = Number(process.argv[2]);
  const drizzleDir = process.argv[3] ?? path.resolve(process.cwd(), 'drizzle');
  runE9WorkerAndSmtpVerification({ smtpPort, drizzleDir })
    .then((res) => {
      process.stdout.write(`E9_DRIVER_RESULT:${JSON.stringify(res)}\n`);
    })
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    });
}
