import crypto from 'node:crypto';
import path from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { eq, and, desc } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { createIsolatedTestDatabase } from './db-test-helper';
import { user } from '@/server/db/schema/auth';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { consentRecords } from '@/server/db/schema/consents';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { contractTemplates } from '@/server/db/schema/contracts';
import { questionnaireTemplates } from '@/server/db/schema/questionnaires';
import {
  emailTemplates,
  workflowAutomations,
  automationRuns,
  emailMessages,
} from '@/server/db/schema/automations';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { setTestTransporter } from '@/server/auth/email';
import { runAutomationWorkerTick } from '@/server/worker/automation-worker';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';
import { transitionProjectStage, createShoot } from '@/server/projects/service';
import {
  saveContractDraftAction,
  sendContractAction,
  countersignContractAction,
} from '@/server/contracts/actions';
import { signContractByToken } from '@/server/contracts/service';
import { resetEphemeralTestOutboxKeyForTests } from '@/server/contracts/token';
import {
  createQuestionnaireAction,
  sendQuestionnaireAction,
} from '@/server/questionnaires/actions';
import { submitQuestionnaireByToken } from '@/server/questionnaires/public-service';
import { resetEphemeralTestQuestionnaireTokenKeyForTests } from '@/server/questionnaires/token';
import { pauseAutomationInDb, resumeAutomationInDb } from '@/server/automations/repo';
import { generateExport } from '@/server/privacy/export/service';
import { generateUuidV7 } from '@/lib/id';

export interface E8WorkerDriverResult {
  stageChangedSentCount: number;
  shootScheduledForUtc: string;
  pauseHeldCount: number;
  resumeRestoredCount: number;
  resumeStaleSkippedCount: number;
  staleRunSkipReason: string | null;
  daysBeforeShootSentCount: number;
  docRunsOnClientSigned: number;
  docRunsOnCountersigned: number;
  questionnaireRunsCreated: number;
  suppressedEmailStatus: string | null;
  suppressedEmailReason: string | null;
  suppressedMailDelta: number;
  enMarketingSentCount: number;
  deMarketingSentCount: number;
  dsarHasEmailsAutomations: boolean;
  dsarExportLength: number;
  dsarLeaksSensitiveKeys: boolean;
  crlfSentCount: number;
  auditCount: number;
  auditLeaksPiiOrBodies: boolean;
}

export async function runE8WorkerAndSmtpVerification(options: {
  smtpPort: number;
  drizzleDir: string;
}): Promise<E8WorkerDriverResult> {
  const origEncKey = process.env.ENCRYPTION_KEY;
  const origAuthSecret = process.env.AUTH_SECRET;
  const runtimeKey = crypto.randomBytes(32).toString('hex');
  process.env.ENCRYPTION_KEY = runtimeKey;
  process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  resetEphemeralTestOutboxKeyForTests();
  resetEphemeralTestQuestionnaireTokenKeyForTests();

  const testDb = await createIsolatedTestDatabase({
    fresh: true,
    drizzleDir: options.drizzleDir,
  });
  const dbClient = testDb.db as unknown as DbClient;

  const globalBag = globalThis as unknown as {
    db?: DbClient;
    __e8MockCookies?: Map<string, string>;
    __e8MockHeaders?: Map<string, string>;
  };
  const prevGlobalDb = globalBag.db;
  globalBag.db = dbClient;
  globalBag.__e8MockCookies = new Map<string, string>();
  globalBag.__e8MockHeaders = new Map<string, string>();

  const smtpTransporter: Transporter = nodemailer.createTransport({
    host: '127.0.0.1',
    port: options.smtpPort,
    secure: false,
    ignoreTLS: true,
  });
  setTestTransporter(smtpTransporter);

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

    const sessionResult = await createSession(ownerRow.id, dbClient);
    globalBag.__e8MockCookies.set(SESSION_COOKIE_NAME, sessionResult.token);

    await dbClient.insert(studioSettings).values({
      studio_name: 'Solstice & Co. Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      contract_countersignature_mode: 'explicit',
      contract_signatory_name: 'Studio Owner',
      contract_signatory_title: 'Lead Photographer',
    });

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const stageByKey = new Map(stages.map((s) => [s.key, s.id]));
    const stageInquiryId = stageByKey.get('inquiry');
    const stageBookedId = stageByKey.get('booked');
    const stageShotId = stageByKey.get('shot');
    const stageEditingId = stageByKey.get('editing');
    const stageDeliveredId = stageByKey.get('delivered');
    if (!stageInquiryId || !stageBookedId || !stageShotId || !stageEditingId || !stageDeliveredId) {
      throw new Error('Missing seeded pipeline stages');
    }

    // Seed EN and DE clients with "Emma & Liam" name to verify unescaped Plain/Subject vs escaped HTML
    const [enClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Emma & Liam',
        preferredLocale: 'en',
      })
      .returning();
    if (!enClient) throw new Error('Failed to create EN client');

    const [enContact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: enClient.id,
        givenName: 'Emma',
        familyName: 'Meyer',
        email: 'emma.liam.e8@example.com',
        emailNormalized: 'emma.liam.e8@example.com',
        isPrimary: true,
      })
      .returning();
    if (!enContact) throw new Error('Failed to create EN contact');

    const [enProject] = await dbClient
      .insert(projects)
      .values({
        clientId: enClient.id,
        stageId: stageInquiryId,
        title: 'Garden Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 320_000,
      })
      .returning();
    if (!enProject) throw new Error('Failed to create EN project');

    const [deClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Emma & Liam',
        preferredLocale: 'de',
      })
      .returning();
    if (!deClient) throw new Error('Failed to create DE client');

    const [deContact] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: deClient.id,
        givenName: 'Emma',
        familyName: 'Becker',
        email: 'emma.liam.de.e8@example.com',
        emailNormalized: 'emma.liam.de.e8@example.com',
        isPrimary: true,
      })
      .returning();
    if (!deContact) throw new Error('Failed to create DE contact');

    const [deProject] = await dbClient
      .insert(projects)
      .values({
        clientId: deClient.id,
        stageId: stageInquiryId,
        title: 'Sommergarten Hochzeit',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 320_000,
      })
      .returning();
    if (!deProject) throw new Error('Failed to create DE project');

    const [txTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'e8-driver-tx',
        name: 'E8 Driver Transactional',
        category: 'transactional',
        subjectEn: 'Update for {{client.name}} — {{project.stage}}',
        subjectDe: 'Update für {{client.name}} — {{project.stage}}',
        bodyEn:
          'Hello {{client.name}},\n\nYour **shoot** on {{shoot.date}} is in {{project.stage}}. Visit [Portal](https://studio.example/p).',
        bodyDe:
          'Hallo {{client.name}},\n\nIhr **Shooting** am {{shoot.date}} ist in {{project.stage}}. Zum [Portal](https://studio.example/p).',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();

    const [mktTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'e8-driver-mkt',
        name: 'E8 Driver Marketing',
        category: 'marketing',
        subjectEn: 'Autumn sessions for {{client.name}}',
        subjectDe: 'Herbst-Shootings für {{client.name}}',
        bodyEn: 'Hi {{client.name}}, seasonal mini sessions are open!',
        bodyDe: 'Hallo {{client.name}}, unsere Herbst-Mini-Shootings sind geöffnet!',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!txTpl || !mktTpl) throw new Error('Failed to create email templates');

    const [contractTpl] = await dbClient
      .insert(contractTemplates)
      .values({
        slug: 'e8-driver-contract',
        name: 'E8 Driver Contract',
        projectTypeKey: 'wedding',
        contentEn: 'Agreement for {{client.name}}',
        contentDe: 'Vertrag für {{client.name}}',
        isActive: true,
      })
      .returning();

    const [qTpl] = await dbClient
      .insert(questionnaireTemplates)
      .values({
        slug: 'e8-driver-q',
        name: 'E8 Driver Questionnaire',
        projectTypeKey: 'wedding',
        titleEn: 'E8 Day-Of Q',
        titleDe: 'E8 Tagesablauf',
        schemaJson: {
          version: 1,
          fields: [
            {
              id: 'first_dance',
              type: 'short_text',
              label_en: 'First Dance Song',
              label_de: 'Eröffnungstanz',
              required: true,
              maxLength: 100,
            },
          ],
        },
        isActive: true,
      })
      .returning();
    if (!contractTpl || !qTpl) throw new Error('Failed to create contract/q templates');

    // Create enabled rules
    const [stageRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 Stage Booked',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [
          { type: 'send_email', templateId: txTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();

    const [shootRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 3-Day Shoot Reminder',
        isEnabled: true,
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
        actionsJson: [
          { type: 'send_email', templateId: txTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();

    const [docRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 Document Signed',
        isEnabled: true,
        triggerType: 'document_signed',
        triggerConfig: { contractTemplateId: contractTpl.id },
        actionsJson: [
          { type: 'send_email', templateId: txTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();

    const [qRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 Questionnaire Completed',
        isEnabled: true,
        triggerType: 'questionnaire_completed',
        triggerConfig: { questionnaireTemplateId: qTpl.id },
        actionsJson: [
          { type: 'send_email', templateId: txTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();

    const [mktRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 Marketing Follow-Up',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageDeliveredId },
        actionsJson: [
          { type: 'send_email', templateId: mktTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();

    if (!stageRule || !shootRule || !docRule || !qRule || !mktRule) {
      throw new Error('Failed to create automation rules');
    }

    // 1. Trigger stage_changed -> Booked
    const transRes = await transitionProjectStage(
      { projectId: enProject.id, targetStageId: stageBookedId },
      ownerRow.id,
      dbClient,
    );
    if (!transRes.success) throw new Error('Stage transition failed');

    const stageTick = await runAutomationWorkerTick({ dbClient });
    if (stageTick.succeededCount !== 1) {
      throw new Error(`Expected 1 stage_changed run, got ${String(stageTick.succeededCount)}`);
    }
    const stageBatch = await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const stageChangedSentCount = stageBatch.sentCount;

    // 2. Shoot in Europe/Berlin -> days_before_shoot + Pause/Hold/Resume + >24h stale_window
    const shootRes = await createShoot(
      {
        projectId: enProject.id,
        title: 'Garden Ceremony Shoot',
        startsAt: new Date('2027-07-15T14:00:00.000Z'),
        endsAt: new Date('2027-07-15T18:00:00.000Z'),
        timezone: 'Europe/Berlin',
      },
      ownerRow.id,
      dbClient,
    );
    if (!shootRes.success) throw new Error('Create shoot failed');

    const [scheduledShootRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, shootRule.id),
          eq(automationRuns.projectId, enProject.id),
        ),
      )
      .limit(1);
    if (!scheduledShootRun) throw new Error('Expected scheduled shoot run');
    const shootScheduledForUtc = scheduledShootRun.scheduledFor.toISOString();

    const nowBase = new Date('2026-12-31T12:00:00.000Z');
    const pauseRes = await pauseAutomationInDb(shootRule.id, ownerRow.id, dbClient, nowBase);

    const staleRunId = generateUuidV7();
    await dbClient.insert(automationRuns).values({
      id: staleRunId,
      automationId: shootRule.id,
      automationNameSnapshot: shootRule.name,
      projectId: enProject.id,
      clientId: enClient.id,
      triggerType: 'days_before_shoot',
      dedupeKey: `stale-window-check:${staleRunId}`,
      status: 'held',
      scheduledFor: new Date(nowBase.getTime() - 26 * 60 * 60 * 1000),
      chainId: generateUuidV7(),
      chainDepth: 0,
      createdAt: nowBase,
      updatedAt: nowBase,
    });

    const resumeRes = await resumeAutomationInDb(shootRule.id, ownerRow.id, dbClient, nowBase);
    const [staleAfterResume] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, staleRunId))
      .limit(1);

    // Advance worker clock to shoot reminder due time (2027-07-12T07:05:00Z = 09:05 Europe/Berlin)
    const dueClock = new Date('2027-07-12T07:05:00.000Z');
    await runAutomationWorkerTick({ dbClient, now: dueClock });
    // Align future-clocked outbox item's nextAttemptAt to real wall-clock so processEmailOutboxBatch claims it
    await dbClient
      .update(emailOutbox)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(emailOutbox.kind, 'automation_email'));
    const shootBatch = await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const daysBeforeShootSentCount = shootBatch.sentCount;

    // 3. document_signed strictly on 'signed' (NOT 'signed_by_client')
    const draftContract = await saveContractDraftAction(
      {
        projectId: enProject.id,
        templateId: contractTpl.id,
        title: 'E8 Wedding Contract',
        locale: 'en',
      },
      dbClient,
    );
    if (!draftContract.success) throw new Error('Draft contract failed');

    const sentContract = await sendContractAction(
      { contractId: draftContract.data.id, validityDays: 14 },
      dbClient,
    );
    if (!sentContract.success) throw new Error('Send contract failed');

    const clientSign = await signContractByToken(
      {
        token: sentContract.data.token,
        signerName: 'Emma Meyer',
        signerEmail: 'emma.liam.e8@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Meyer',
        consentConfirmed: true,
      },
      { clientIp: '198.51.100.210', userAgent: 'Playwright-E8/1.0' },
      dbClient,
    );
    if (!clientSign.success) throw new Error('Client contract sign failed');

    await runAutomationWorkerTick({ dbClient });
    const docRunsClientSigned = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, docRule.id));

    const countersignRes = await countersignContractAction(
      { contractId: draftContract.data.id },
      dbClient,
    );
    if (!countersignRes.success) throw new Error('Countersign failed');

    await runAutomationWorkerTick({ dbClient });
    await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const docRunsCountersigned = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, docRule.id));

    // 4. questionnaire_completed
    const createdQ = await createQuestionnaireAction(
      {
        projectId: enProject.id,
        templateId: qTpl.id,
        title: 'E8 Wedding Timeline',
        locale: 'en',
      },
      dbClient,
    );
    if (!createdQ.success) throw new Error('Create questionnaire failed');

    const sentQ = await sendQuestionnaireAction(
      { questionnaireId: createdQ.data.id, validityDays: 14 },
      dbClient,
    );
    if (!sentQ.success) throw new Error('Send questionnaire failed');

    const submittedQ = await submitQuestionnaireByToken(
      {
        token: sentQ.data.token,
        expectedRevision: 0,
        answers: { first_dance: 'La Vie En Rose' },
      },
      { clientIp: '198.51.100.211' },
      dbClient,
    );
    if (!submittedQ.success) throw new Error('Submit questionnaire failed');

    await runAutomationWorkerTick({ dbClient });
    await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const qRuns = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, qRule.id));

    // 5. Marketing Consent Gate (A4): suppressed without consent -> delivered in EN & DE with consent
    const mktUnconsentedRes = await transitionProjectStage(
      { projectId: enProject.id, targetStageId: stageDeliveredId },
      ownerRow.id,
      dbClient,
    );
    if (!mktUnconsentedRes.success) throw new Error('Stage delivered transition failed');

    await runAutomationWorkerTick({ dbClient });
    const suppressedBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: smtpTransporter,
    });
    const suppressedMailDelta = suppressedBatch.sentCount;

    const [suppressedMsg] = await dbClient
      .select()
      .from(emailMessages)
      .where(and(eq(emailMessages.clientId, enClient.id), eq(emailMessages.category, 'marketing')))
      .orderBy(desc(emailMessages.createdAt))
      .limit(1);

    // Grant marketing consent for EN & DE contacts, then trigger marketing delivery
    await dbClient.insert(consentRecords).values([
      {
        contactId: enContact.id,
        purpose: 'marketing',
        status: 'granted',
        effectiveOn: '2026-12-30',
        method: 'in_person',
        recordedByActorType: 'owner',
        recordedByActorId: ownerRow.id,
      },
      {
        contactId: deContact.id,
        purpose: 'marketing',
        status: 'granted',
        effectiveOn: '2026-12-30',
        method: 'in_person',
        recordedByActorType: 'owner',
        recordedByActorId: ownerRow.id,
      },
    ]);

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

    await runAutomationWorkerTick({ dbClient });
    const enMktBatch = await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const enMarketingSentCount = enMktBatch.sentCount;

    await transitionProjectStage(
      { projectId: deProject.id, targetStageId: stageDeliveredId },
      ownerRow.id,
      dbClient,
    );

    await runAutomationWorkerTick({ dbClient });
    const deMktBatch = await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const deMarketingSentCount = deMktBatch.sentCount;

    // 6. Active CR/LF header injection stripping check (I1-S02)
    const [crlfTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'e8-driver-crlf',
        name: 'E8 Driver CRLF Check',
        category: 'transactional',
        subjectEn: 'Notice for {{client.name}} — {{project.title}}',
        subjectDe: 'Hinweis für {{client.name}} — {{project.title}}',
        bodyEn: 'Hello {{client.name}}, update for {{project.title}}.',
        bodyDe: 'Hallo {{client.name}}, Update zu {{project.title}}.',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!crlfTpl) throw new Error('Failed to create CRLF template');

    const [crlfRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'E8 CRLF Check Rule',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageShotId },
        actionsJson: [
          { type: 'send_email', templateId: crlfTpl.id, recipientMode: 'primary_contact' },
        ],
      })
      .returning();
    if (!crlfRule) throw new Error('Failed to create CRLF rule');

    const [crlfProject] = await dbClient
      .insert(projects)
      .values({
        clientId: enClient.id,
        stageId: stageInquiryId,
        title: 'Gala\r\nBcc: injected@example.org',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 200_000,
      })
      .returning();
    if (!crlfProject) throw new Error('Failed to create CRLF project');

    await transitionProjectStage(
      { projectId: crlfProject.id, targetStageId: stageShotId },
      ownerRow.id,
      dbClient,
    );
    await runAutomationWorkerTick({ dbClient });
    const crlfBatch = await processEmailOutboxBatch({ dbClient, transporter: smtpTransporter });
    const crlfSentCount = crlfBatch.sentCount;

    // 7. DSAR export verification
    const exportRes = await generateExport({
      clientId: enClient.id,
      format: 'json',
      locale: 'en',
      actorId: ownerRow.id,
      client: dbClient,
    });
    if (!exportRes) throw new Error('DSAR export returned null');

    const parsedExport = JSON.parse(exportRes.content) as {
      categories?: Record<string, unknown>;
    };
    const dsarHasEmailsAutomations =
      Array.isArray(parsedExport.categories?.emails_automations) &&
      parsedExport.categories.emails_automations.length > 0;
    const dsarLeaksSensitiveKeys =
      exportRes.content.includes('password_encrypted') ||
      exportRes.content.includes('passwordEncrypted') ||
      exportRes.content.includes('dedupe_key') ||
      exportRes.content.includes('dedupeKey') ||
      exportRes.content.includes('error_summary') ||
      exportRes.content.includes('error_code');

    // 8. Audit log PII-free verification (I1-S01)
    const allAudits = await dbClient.select().from(auditEvents);
    const serializedAudits = JSON.stringify(allAudits);
    const auditLeaksPiiOrBodies =
      serializedAudits.includes('emma.liam') ||
      serializedAudits.includes('injected@example.org') ||
      serializedAudits.includes('Autumn sessions for') ||
      serializedAudits.includes('e8-smtp-secret') ||
      serializedAudits.includes(runtimeKey);

    return {
      stageChangedSentCount,
      shootScheduledForUtc,
      pauseHeldCount: pauseRes.heldRunCount,
      resumeRestoredCount: resumeRes.resumedRunCount,
      resumeStaleSkippedCount: resumeRes.staleSkippedCount,
      staleRunSkipReason: staleAfterResume?.skipReason ?? null,
      daysBeforeShootSentCount,
      docRunsOnClientSigned: docRunsClientSigned.length,
      docRunsOnCountersigned: docRunsCountersigned.length,
      questionnaireRunsCreated: qRuns.length,
      suppressedEmailStatus: suppressedMsg?.status ?? null,
      suppressedEmailReason: suppressedMsg?.suppressionReason ?? null,
      suppressedMailDelta,
      enMarketingSentCount,
      deMarketingSentCount,
      dsarHasEmailsAutomations,
      dsarExportLength: exportRes.content.length,
      dsarLeaksSensitiveKeys,
      crlfSentCount,
      auditCount: allAudits.length,
      auditLeaksPiiOrBodies,
    };
  } finally {
    setTestTransporter(null);
    globalBag.db = prevGlobalDb;
    delete globalBag.__e8MockCookies;
    delete globalBag.__e8MockHeaders;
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
  }
}

if (process.argv[1] && process.argv.length >= 4) {
  const smtpPort = Number(process.argv[2]);
  const drizzleDir = process.argv[3] ?? path.resolve(process.cwd(), 'drizzle');
  runE8WorkerAndSmtpVerification({ smtpPort, drizzleDir })
    .then((res) => {
      process.stdout.write(`E8_DRIVER_RESULT:${JSON.stringify(res)}\n`);
    })
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    });
}
