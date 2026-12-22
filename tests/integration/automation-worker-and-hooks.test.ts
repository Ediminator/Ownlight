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

import { eq, and } from 'drizzle-orm';
import type { Transporter } from 'nodemailer';
import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { consentRecords } from '@/server/db/schema/consents';
import { pipelineStages, projects, shoots, projectTasks } from '@/server/db/schema/projects';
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
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { leads } from '@/server/db/schema/leads';
import { inquiryForms, inquiryFormNoticeVersions } from '@/server/db/schema/inquiry-forms';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { generateUuidV7 } from '@/lib/id';
import { setTestTransporter } from '@/server/auth/email';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';
import { processAutomationEmailOutboxItem } from '@/server/email/automation-outbox';
import { runAutomationWorkerTick } from '@/server/worker/automation-worker';
import {
  createProject,
  updateProject,
  deleteProject,
  transitionProjectStage,
  createShoot,
  updateShoot,
  deleteShoot,
} from '@/server/projects/service';
import { createProjectOnLeadConversion } from '@/server/projects/conversion-step';
import {
  saveContractDraftAction,
  sendContractAction,
  countersignContractAction,
} from '@/server/contracts/actions';
import { signContractByToken } from '@/server/contracts/service';
import {
  createQuestionnaireAction,
  sendQuestionnaireAction,
  reopenQuestionnaireAction,
} from '@/server/questionnaires/actions';
import { submitQuestionnaireByToken } from '@/server/questionnaires/public-service';
import { resetEphemeralTestQuestionnaireTokenKeyForTests } from '@/server/questionnaires/token';
import { studioSettings } from '@/server/db/schema/studio-settings';

interface CapturedMail {
  from?: string;
  to?: string | { address: string; name?: string };
  subject?: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
}

describe('TASK-0100: Automation Worker, Outbox Processor, and Domain Hooks Integration (AC-1..AC-5)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let stageInquiryId: string;
  let stageBookedId: string;
  let stageInProgressId: string;
  let stageReviewId: string;
  let stageCompletedId: string;
  let stageArchivedId: string;
  let clientId: string;
  let primaryContactId: string;
  let projectId: string;
  let transactionalTemplateId: string;
  let marketingTemplateId: string;
  let sentMails: CapturedMail[];

  const origEncKey = process.env.ENCRYPTION_KEY;

  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    resetEphemeralTestQuestionnaireTokenKeyForTests();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    (globalThis as unknown as { db: DbClient | undefined }).db = dbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    sentMails = [];
    const mockTransporter = {
      sendMail: vi.fn((opts: CapturedMail) => {
        sentMails.push(opts);
        return Promise.resolve({ messageId: `<msg-${String(sentMails.length)}@example.org>` });
      }),
    } as unknown as Transporter;
    setTestTransporter(mockTransporter);

    const [createdOwner] = await dbClient
      .insert(user)
      .values({
        name: 'Studio Owner',
        email: 'owner@example.org',
        emailVerified: true,
        role: 'owner',
      })
      .returning();
    if (!createdOwner) throw new Error('Failed to create owner');
    ownerUser = createdOwner;

    const sessionResult = await createSession(ownerUser.id, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionResult.token);

    await seedDefaultPipelineStages(dbClient);
    const stages = await dbClient.select().from(pipelineStages);
    const byKey = new Map(stages.map((s) => [s.key, s.id]));
    const archivedStage = stages.find((s) => s.category === 'archived');
    const getStage = (key: string, idx: number): string => {
      const id = byKey.get(key) ?? stages.at(idx)?.id;
      if (!id) throw new Error(`Missing stage: ${key}`);
      return id;
    };
    stageInquiryId = getStage('inquiry', 0);
    stageBookedId = getStage('booked', 1);
    stageInProgressId = getStage('in_progress', 2);
    stageReviewId = getStage('review', 3);
    stageCompletedId = getStage('completed', 4);
    stageArchivedId = archivedStage?.id ?? getStage('archived', stages.length - 1);

    const [createdClient] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Emma & Liam',
        preferredLocale: 'en',
      })
      .returning();
    if (!createdClient) throw new Error('Failed to create client');
    clientId = createdClient.id;

    const [c1] = await dbClient
      .insert(clientContacts)
      .values({
        clientId,
        givenName: 'Emma',
        familyName: 'Meyer',
        email: 'emma@example.com',
        emailNormalized: 'emma@example.com',
        isPrimary: true,
      })
      .returning();
    if (!c1) throw new Error('Failed to create primary contact');
    primaryContactId = c1.id;

    const [createdProject] = await dbClient
      .insert(projects)
      .values({
        clientId,
        stageId: stageInquiryId,
        title: 'Berlin Botanical Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
        priceMinor: 350_000,
      })
      .returning();
    if (!createdProject) throw new Error('Failed to create project');
    projectId = createdProject.id;

    const [txTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'tx-welcome',
        name: 'Welcome Email',
        category: 'transactional',
        subjectEn: 'Welcome {{client.name}} — {{project.title}}',
        subjectDe: 'Willkommen {{client.name}} — {{project.title}}',
        bodyEn:
          'Hello {{client.name}}, your project {{project.title}} is now in {{project.stage}}.',
        bodyDe:
          'Hallo {{client.name}}, dein Projekt {{project.title}} ist jetzt in {{project.stage}}.',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!txTpl) throw new Error('Failed to create txTpl');
    transactionalTemplateId = txTpl.id;

    const [mktTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'mkt-followup',
        name: 'Anniversary Offer',
        category: 'marketing',
        subjectEn: 'Special offer for {{client.name}}',
        subjectDe: 'Besonderes Angebot für {{client.name}}',
        bodyEn: 'Hi {{client.name}}, book a follow-up session!',
        bodyDe: 'Hallo {{client.name}}, buche ein Folgeshooting!',
        includeHtmlPart: true,
        isActive: true,
      })
      .returning();
    if (!mktTpl) throw new Error('Failed to create mktTpl');
    marketingTemplateId = mktTpl.id;
  });

  afterEach(async () => {
    setTestTransporter(null);
    (globalThis as unknown as { db: DbClient | undefined }).db = undefined;
    await testDb.destroy();
    if (origEncKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = origEncKey;
    }
  });

  it('AC-1: processEmailOutboxBatch -> processAutomationEmailOutboxItem sends with RFC 3834 headers, unescaped plain text, HTML part, updates email_messages, emits email.sent timeline + audit, deletes outbox row, and handles retries/terminal failures', async () => {
    const [rule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Booked Welcome',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [
          {
            type: 'send_email',
            templateId: transactionalTemplateId,
            recipientMode: 'primary_contact',
          },
        ],
      })
      .returning();
    if (!rule) throw new Error('Expected rule');

    const trans = await transitionProjectStage(
      { projectId, targetStageId: stageBookedId },
      ownerUser.id,
      dbClient,
    );
    expect(trans.success).toBe(true);

    const tick = await runAutomationWorkerTick({ dbClient });
    expect(tick.claimedCount).toBe(1);
    expect(tick.succeededCount).toBe(1);

    const outboxBefore = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.kind, 'automation_email'));
    expect(outboxBefore).toHaveLength(1);
    expect(outboxBefore[0]?.recipient).toBeNull();

    const batchRes = await processEmailOutboxBatch({ dbClient });
    expect(batchRes.sentCount).toBeGreaterThanOrEqual(1);

    const [chainedEmailMsg] = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.projectId, projectId));
    expect(chainedEmailMsg?.status).toBe('sent');
    expect(chainedEmailMsg?.recipientRole).toBe('primary_contact');
    expect(batchRes.suppressedCount).toBe(0);
    expect(batchRes.failedCount).toBe(0);

    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.subject).toBe('Welcome Emma & Liam — Berlin Botanical Wedding');
    expect(sentMails[0]?.subject).not.toContain('&amp;');
    expect(sentMails[0]?.text).toContain('Hello Emma & Liam');
    expect(sentMails[0]?.text).not.toContain('&amp;');
    expect(sentMails[0]?.html).toContain('Emma &amp; Liam');
    expect(sentMails[0]?.headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
    });

    const outboxAfter = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.kind, 'automation_email'));
    expect(outboxAfter).toHaveLength(0);

    const [msgRow] = await dbClient.select().from(emailMessages);
    expect(msgRow?.status).toBe('sent');
    expect(msgRow?.sentAt).toBeInstanceOf(Date);
    expect(msgRow?.providerMessageId).toBe('<msg-1@example.org>');

    const sentTimeline = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, clientId),
          eq(clientTimelineEvents.type, 'email.sent'),
        ),
      );
    expect(sentTimeline).toHaveLength(1);

    const sentAudits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'email.sent'));
    expect(sentAudits).toHaveLength(1);

    // Transient & terminal SMTP failure path
    const failingTransporter = {
      sendMail: vi.fn().mockRejectedValue(new Error('550 rejected emma@example.com secret=abc')),
    } as unknown as Transporter;
    setTestTransporter(failingTransporter);

    const [failRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: rule.id,
        automationNameSnapshot: rule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `manual-fail-test:${generateUuidV7()}`,
        status: 'succeeded',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!failRun) throw new Error('Expected failRun');

    const [failMsg] = await dbClient
      .insert(emailMessages)
      .values({
        clientId,
        contactId: primaryContactId,
        projectId,
        emailTemplateId: transactionalTemplateId,
        templateVersion: 1,
        automationRunId: failRun.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'en',
        subjectPreview: 'Fail test',
        status: 'queued',
      })
      .returning();
    if (!failMsg) throw new Error('Expected failMsg');

    const [transientOutbox] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: failRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {
          actionIndex: 0,
          recipientMode: 'primary_contact',
          contactId: primaryContactId,
          emailMessageId: failMsg.id,
        },
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: new Date(Date.now() - 1000),
      })
      .returning();
    if (!transientOutbox) throw new Error('Expected transientOutbox');

    const transientRes = await processAutomationEmailOutboxItem(dbClient, transientOutbox, {
      backoffOptions: { baseDelayMs: 1000, randomFn: () => 0 },
    });
    expect(transientRes.outcome).toBe('failed');
    expect(transientRes.isTerminal).toBe(false);

    const [retriedOutbox] = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.id, transientOutbox.id));
    expect(retriedOutbox?.status).toBe('PENDING');
    expect(retriedOutbox?.attempts).toBe(1);
    expect(retriedOutbox?.lastError).not.toContain('emma@example.com');
    expect(retriedOutbox?.lastError).not.toContain('abc');

    // Attempt 5 -> terminal failure
    const [terminalAttemptOutbox] = await dbClient
      .update(emailOutbox)
      .set({ attempts: 4, nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(emailOutbox.id, transientOutbox.id))
      .returning();
    if (!terminalAttemptOutbox) throw new Error('Expected terminalAttemptOutbox');

    const terminalRes = await processAutomationEmailOutboxItem(dbClient, terminalAttemptOutbox);
    expect(terminalRes.outcome).toBe('failed');
    expect(terminalRes.isTerminal).toBe(true);

    const [failedMsgAfter] = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, failMsg.id));
    expect(failedMsgAfter?.status).toBe('failed');
    expect(failedMsgAfter?.errorClass).toBe('Error');

    const failedAudits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'email.failed'));
    expect(failedAudits).toHaveLength(1);
  });

  it('AC-2: marketing consent JIT re-check suppresses absent/withdrawn consent at send time (0 SMTP sent) and sends EN/DE opt-out footer when granted', async () => {
    const [mktRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Marketing Followup',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageCompletedId },
        actionsJson: [
          { type: 'send_email', templateId: marketingTemplateId, recipientMode: 'primary_contact' },
        ],
      })
      .returning();
    if (!mktRule) throw new Error('Expected mktRule');

    // Case 1: Consent granted at run-execution time, then WITHDRAWN before outbox delivery
    await dbClient.insert(consentRecords).values({
      contactId: primaryContactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-12-01',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUser.id,
    });

    const [queuedRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: mktRule.id,
        automationNameSnapshot: mktRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `mkt-jit-withdraw:${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(Date.now() - 1000),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!queuedRun) throw new Error('Expected queuedRun');

    await runAutomationWorkerTick({ dbClient });

    // Withdraw consent BEFORE outbox processor runs
    await dbClient.insert(consentRecords).values({
      contactId: primaryContactId,
      purpose: 'marketing',
      status: 'withdrawn',
      effectiveOn: '2026-12-02',
      method: 'email',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUser.id,
    });

    const [outboxItem] = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.automationRunId, queuedRun.id));
    if (!outboxItem) throw new Error('Expected outbox item');

    const suppressRes = await processAutomationEmailOutboxItem(dbClient, outboxItem);
    expect(suppressRes.outcome).toBe('suppressed');
    expect(suppressRes.suppressionReason).toBe('missing_marketing_consent');
    expect(sentMails).toHaveLength(0);

    const [suppressedMsg] = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.automationRunId, queuedRun.id));
    expect(suppressedMsg?.status).toBe('suppressed');
    expect(suppressedMsg?.suppressionReason).toBe('missing_marketing_consent');

    const suppressedAudits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'email.suppressed'));
    expect(suppressedAudits).toHaveLength(1);

    const remainingOutbox = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.id, outboxItem.id));
    expect(remainingOutbox).toHaveLength(0);

    // Case 2: Re-grant consent and switch client preferredLocale to 'de' -> sends with DE reply-to opt-out footer
    await dbClient.insert(consentRecords).values({
      contactId: primaryContactId,
      purpose: 'marketing',
      status: 'granted',
      effectiveOn: '2026-12-03',
      method: 'in_person',
      recordedByActorType: 'owner',
      recordedByActorId: ownerUser.id,
    });
    await dbClient.update(clients).set({ preferredLocale: 'de' }).where(eq(clients.id, clientId));

    const [deRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: mktRule.id,
        automationNameSnapshot: mktRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `mkt-de-send:${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(Date.now() - 1000),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!deRun) throw new Error('Expected deRun');

    await runAutomationWorkerTick({ dbClient });
    const deBatchRes = await processEmailOutboxBatch({ dbClient });
    expect(deBatchRes.sentCount).toBe(1);

    const [deEmailMsg] = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.automationRunId, deRun.id));
    expect(deEmailMsg?.status).toBe('sent');
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.subject).toBe('Besonderes Angebot für Emma & Liam');
    expect(sentMails[0]?.text).toContain('antworten Sie einfach auf diese E-Mail');
    expect(sentMails[0]?.html).toContain('antworten Sie einfach auf diese E-Mail');
  });

  it('AC-3: real domain hooks (updateProject, transitionProjectStage, createShoot, lead conversion, contract signed vs signed_by_client, questionnaire submit + reopen dedupe, move_stage chain, concurrent ticks)', async () => {
    // Seed contract template & questionnaire template
    const [contractTpl] = await dbClient
      .insert(contractTemplates)
      .values({
        slug: 'wedding-contract',
        name: 'Wedding Contract',
        projectTypeKey: 'wedding',
        contentEn: 'Agreement for {{client.name}}',
        contentDe: 'Vertrag für {{client.name}}',
        isActive: true,
      })
      .returning();
    if (!contractTpl) throw new Error('Expected contractTpl');

    const [qTpl] = await dbClient
      .insert(questionnaireTemplates)
      .values({
        slug: 'timeline-q',
        name: 'Timeline Q',
        projectTypeKey: 'wedding',
        titleEn: 'Timeline Q',
        titleDe: 'Zeitplan Fragebogen',
        schemaJson: {
          version: 1,
          fields: [
            {
              id: 'song',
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
    if (!qTpl) throw new Error('Expected qTpl');

    // Configure explicit countersignature mode (A3 test: signed_by_client must NOT fire document_signed)
    await dbClient.insert(studioSettings).values({
      studio_name: 'Lumos Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      contract_countersignature_mode: 'explicit',
      contract_signatory_name: 'Studio Owner',
      contract_signatory_title: 'Lead Photographer',
    });

    // Enable 4 automations:
    // 1. stage_changed -> move_stage (inquiry -> booked triggers move to in_progress + create_task)
    const [stageRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Booked Auto-Progress',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [
          {
            type: 'create_task',
            title: 'Prep Shot List',
            stageId: stageBookedId,
            dueOffsetDays: 1,
          },
          { type: 'move_stage', targetStageId: stageInProgressId },
        ],
      })
      .returning();
    // 2. stage_changed chained (in_progress -> send_email)
    const [chainedRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'In-Progress Email',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { fromStageId: stageBookedId, toStageId: stageInProgressId },
        actionsJson: [
          {
            type: 'send_email',
            templateId: transactionalTemplateId,
            recipientMode: 'primary_contact',
          },
        ],
      })
      .returning();
    // 3. document_signed -> create_task
    const [docSignedRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Contract Executed Task',
        isEnabled: true,
        triggerType: 'document_signed',
        triggerConfig: { contractTemplateId: contractTpl.id },
        actionsJson: [{ type: 'create_task', title: 'Archive Executed Contract' }],
      })
      .returning();
    // 4. questionnaire_completed -> create_task
    const [qRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Questionnaire Completed Task',
        isEnabled: true,
        triggerType: 'questionnaire_completed',
        triggerConfig: { questionnaireTemplateId: qTpl.id },
        actionsJson: [{ type: 'create_task', title: 'Review Timeline Answers' }],
      })
      .returning();

    if (!stageRule || !chainedRule || !docSignedRule || !qRule) {
      throw new Error('Expected all automation rules');
    }

    // A) Contract signing: signed_by_client MUST NOT fire document_signed; countersign (status='signed') MUST fire both document_signed AND stage_changed
    const draftContract = await saveContractDraftAction(
      {
        projectId,
        templateId: contractTpl.id,
        title: 'Wedding Contract',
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
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Meyer',
        consentConfirmed: true,
      },
      { clientIp: '198.51.100.10', userAgent: 'Vitest/1.0' },
      dbClient,
    );
    expect(clientSign.success).toBe(true);
    if (clientSign.success) {
      expect(clientSign.data.status).toBe('signed_by_client');
    }

    // Verify ZERO document_signed runs after signed_by_client (A3)
    const docRunsAfterClientSign = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, docSignedRule.id));
    expect(docRunsAfterClientSign).toHaveLength(0);

    // Also verify pre_signed contract signing reaching status === 'signed' directly fires document_signed
    await dbClient.update(studioSettings).set({ contract_countersignature_mode: 'pre_signed' });
    const preSignedDraft = await saveContractDraftAction(
      {
        projectId,
        templateId: contractTpl.id,
        title: 'Pre-Signed Contract',
        locale: 'en',
      },
      dbClient,
    );
    if (!preSignedDraft.success) throw new Error('Pre-signed draft failed');
    const preSignedSent = await sendContractAction(
      { contractId: preSignedDraft.data.id, validityDays: 14 },
      dbClient,
    );
    if (!preSignedSent.success) throw new Error('Pre-signed send failed');
    const preSignedResult = await signContractByToken(
      {
        token: preSignedSent.data.token,
        signerName: 'Emma Meyer',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Meyer',
        consentConfirmed: true,
      },
      { clientIp: '198.51.100.10', userAgent: 'Vitest/1.0' },
      dbClient,
    );
    expect(preSignedResult.success).toBe(true);
    if (preSignedResult.success) {
      expect(preSignedResult.data.status).toBe('signed');
    }
    const docRunsAfterPreSign = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, docSignedRule.id));
    expect(docRunsAfterPreSign).toHaveLength(1);

    await dbClient.update(studioSettings).set({ contract_countersignature_mode: 'explicit' });

    // Studio countersign -> status === 'signed' -> triggers document_signed AND syncProjectOnContractSigned (inquiry -> booked -> stage_changed!)
    const countersignRes = await countersignContractAction(
      { contractId: draftContract.data.id },
      dbClient,
    );
    expect(countersignRes.success).toBe(true);

    const docRunsAfterFullSign = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, docSignedRule.id));
    expect(docRunsAfterFullSign).toHaveLength(2);

    // Concurrent worker ticks: only 1 tick executes the claimed runs (FOR UPDATE SKIP LOCKED)
    const [tickA, tickB] = await Promise.all([
      runAutomationWorkerTick({ dbClient }),
      runAutomationWorkerTick({ dbClient }),
    ]);
    expect(tickA.succeededCount + tickB.succeededCount).toBe(3); // 2 docSignedRule runs + stageRule

    // Second tick picks up the chained stage_changed run (booked -> in_progress)
    const tick2 = await runAutomationWorkerTick({ dbClient });
    expect(tick2.succeededCount).toBe(1);

    const batchRes = await processEmailOutboxBatch({ dbClient });
    expect(batchRes.sentCount).toBeGreaterThanOrEqual(1);

    const [chainedEmailMsg] = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.projectId, projectId));
    expect(chainedEmailMsg?.status).toBe('sent');
    expect(chainedEmailMsg?.recipientRole).toBe('primary_contact');

    // B) Questionnaire submit + reopen dedupe
    const createdQ = await createQuestionnaireAction(
      {
        projectId,
        templateId: qTpl.id,
        title: 'Wedding Timeline Q',
        locale: 'en',
      },
      dbClient,
    );
    if (!createdQ.success) throw new Error('Create Q failed');

    const sentQ = await sendQuestionnaireAction(
      { questionnaireId: createdQ.data.id, validityDays: 14 },
      dbClient,
    );
    if (!sentQ.success) throw new Error('Send Q failed');

    const sub1 = await submitQuestionnaireByToken(
      {
        token: sentQ.data.token,
        expectedRevision: 0,
        answers: { song: 'At Last' },
      },
      { clientIp: '198.51.100.11' },
      dbClient,
    );
    expect(sub1.success).toBe(true);

    // Reopen and re-submit: dedupe_key prevents duplicate run!
    const reopened = await reopenQuestionnaireAction(
      { questionnaireId: createdQ.data.id },
      dbClient,
    );
    expect(reopened.success).toBe(true);

    const sub2 = await submitQuestionnaireByToken(
      {
        token: sentQ.data.token,
        expectedRevision: 1,
        answers: { song: 'Can Help Falling In Love' },
      },
      { clientIp: '198.51.100.11' },
      dbClient,
    );
    expect(sub2.success).toBe(true);

    const qRuns = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, qRule.id));
    expect(qRuns).toHaveLength(1);

    await runAutomationWorkerTick({ dbClient });

    const tasks = await dbClient
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.projectId, projectId));
    const taskTitles = tasks.map((t) => t.title);
    expect(taskTitles).toContain('Archive Executed Contract');
    expect(taskTitles).toContain('Prep Shot List');
    expect(taskTitles).toContain('Review Timeline Answers');

    const execTimeline = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, clientId),
          eq(clientTimelineEvents.type, 'automation.executed'),
        ),
      );
    expect(execTimeline.length).toBeGreaterThanOrEqual(4);

    // C) updateProject stageId change fires stage_changed
    const [updateStageRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Review Stage Task',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageReviewId },
        actionsJson: [{ type: 'create_task', title: 'Prepare Review Gallery' }],
      })
      .returning();
    if (!updateStageRule) throw new Error('Expected updateStageRule');

    const updRes = await updateProject(
      { projectId, stageId: stageReviewId },
      ownerUser.id,
      dbClient,
    );
    expect(updRes.success).toBe(true);
    await runAutomationWorkerTick({ dbClient });

    const tasksAfterUpd = await dbClient
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.projectId, projectId));
    expect(tasksAfterUpd.map((t) => t.title)).toContain('Prepare Review Gallery');

    // D) Lead conversion with eventDate schedules shoot date automations
    const futureShoot = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    await dbClient.insert(workflowAutomations).values({
      name: '3 Days Before Shoot',
      isEnabled: true,
      triggerType: 'days_before_shoot',
      triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
      actionsJson: [
        {
          type: 'send_email',
          templateId: transactionalTemplateId,
          recipientMode: 'primary_contact',
        },
      ],
    });

    const formId = generateUuidV7();
    await dbClient.insert(inquiryForms).values({
      id: formId,
      slug: `form-${formId.slice(0, 8)}`,
      name: 'Wedding Inquiry Form',
      status: 'published',
      defaultLocale: 'de',
      fields: [],
      eventTypes: [{ key: 'wedding', label_en: 'Wedding', label_de: 'Hochzeit' }],
    });
    const noticeVersionId = generateUuidV7();
    await dbClient.insert(inquiryFormNoticeVersions).values({
      id: noticeVersionId,
      formId,
      version: 1,
      privacyPolicyUrl: 'https://example.org/privacy',
      acknowledgementTextEn: 'I acknowledge',
      acknowledgementTextDe: 'Ich stimme zu',
      createdByActorId: ownerUser.id,
    });

    const [leadRow] = await dbClient
      .insert(leads)
      .values({
        clientId,
        formId,
        noticeVersionId,
        noticeAcknowledgedAt: new Date(),
        verification: 'verified',
        deliveryMode: 'hosted',
        givenName: 'Clara',
        familyName: 'Schmidt',
        email: 'clara@example.org',
        eventTypeKey: 'wedding',
        eventDate: futureShoot.toISOString(),
        locale: 'de',
        status: 'converted',
      })
      .returning();
    if (!leadRow) throw new Error('Expected leadRow');

    const conv = await dbClient.transaction((tx) =>
      createProjectOnLeadConversion(leadRow, clientId, tx),
    );
    const convRuns = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.projectId, conv.projectId));
    expect(convRuns).toHaveLength(1);
    expect(convRuns[0]?.status).toBe('scheduled');
  });

  it('AC-4: updateShoot reschedule, deleteShoot, and archiving/deleting a project cancel/skip obsolete scheduled runs with zero stale emails', async () => {
    const [dateRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: '2 Days Before Shoot',
        isEnabled: true,
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 2, sendTimeLocal: '10:00', primaryShootOnly: true },
        actionsJson: [
          {
            type: 'send_email',
            templateId: transactionalTemplateId,
            recipientMode: 'primary_contact',
          },
        ],
      })
      .returning();
    if (!dateRule) throw new Error('Expected dateRule');

    const shootDate1 = new Date('2027-07-10T12:00:00.000Z');
    const createdShoot = await createShoot(
      {
        projectId,
        title: 'Main Ceremony',
        startsAt: shootDate1,
        timezone: 'Europe/Berlin',
      },
      ownerUser.id,
      dbClient,
    );
    if (!createdShoot.success) throw new Error('Create shoot failed');
    const shootId = createdShoot.data.shootId;

    const [run1] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.shootId, shootId));
    if (!run1) throw new Error('Expected scheduled run');
    expect(run1.status).toBe('scheduled');
    const firstRunId = run1.id;

    // Reschedule shoot -> cancels old run and creates new scheduled run
    const shootDate2 = new Date('2027-08-20T12:00:00.000Z');
    const updatedShoot = await updateShoot(
      { shootId, startsAt: shootDate2 },
      ownerUser.id,
      dbClient,
    );
    expect(updatedShoot.success).toBe(true);

    const [oldRunAfterReschedule] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, firstRunId));
    expect(oldRunAfterReschedule?.status).toBe('cancelled');

    const [activeReschedRun] = await dbClient
      .select()
      .from(automationRuns)
      .where(and(eq(automationRuns.shootId, shootId), eq(automationRuns.status, 'scheduled')));
    if (!activeReschedRun) throw new Error('Expected activeReschedRun');
    expect(activeReschedRun.shootStartsAtSnapshot?.toISOString()).toBe(shootDate2.toISOString());

    // Move project to archived -> cancels remaining scheduled runs
    const archivedRes = await transitionProjectStage(
      { projectId, targetStageId: stageArchivedId },
      ownerUser.id,
      dbClient,
    );
    expect(archivedRes.success).toBe(true);

    const [runAfterArchive] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, activeReschedRun.id));
    expect(runAfterArchive?.status).toBe('cancelled');

    // Simulate a queued outbox email whose project was archived before delivery -> JIT suppresses with project_archived
    const [staleRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: dateRule.id,
        automationNameSnapshot: dateRule.name,
        projectId,
        clientId,
        shootId,
        triggerType: 'days_before_shoot',
        dedupeKey: `stale-archive-test:${generateUuidV7()}`,
        status: 'succeeded',
        scheduledFor: new Date(),
        shootStartsAtSnapshot: shootDate2,
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!staleRun) throw new Error('Expected staleRun');

    const [staleMsg] = await dbClient
      .insert(emailMessages)
      .values({
        clientId,
        contactId: primaryContactId,
        projectId,
        emailTemplateId: transactionalTemplateId,
        templateVersion: 1,
        automationRunId: staleRun.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'en',
        subjectPreview: 'Stale',
        status: 'queued',
      })
      .returning();
    if (!staleMsg) throw new Error('Expected staleMsg');

    const [staleOutbox] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: staleRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {
          actionIndex: 0,
          recipientMode: 'primary_contact',
          contactId: primaryContactId,
          emailMessageId: staleMsg.id,
        },
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!staleOutbox) throw new Error('Expected staleOutbox');

    const staleRes = await processAutomationEmailOutboxItem(dbClient, staleOutbox);
    expect(staleRes.outcome).toBe('suppressed');
    expect(staleRes.suppressionReason).toBe('project_archived');
    expect(sentMails).toHaveLength(0);

    // Delete shoot on a fresh unarchived project -> cancels/removes scheduled runs cleanly
    const p2 = await createProject(
      {
        clientId,
        stageId: stageBookedId,
        title: 'Shoot Delete Project',
        projectTypeKey: 'portrait',
        shootStartsAt: new Date('2027-09-15T10:00:00.000Z'),
        shootTimezone: 'Europe/Berlin',
      },
      ownerUser.id,
      dbClient,
    );
    if (!p2.success) throw new Error('Expected p2');

    const [p2Shoot] = await dbClient
      .select()
      .from(shoots)
      .where(eq(shoots.projectId, p2.data.projectId));
    if (!p2Shoot) throw new Error('Expected p2Shoot');

    const p2RunsBefore = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.projectId, p2.data.projectId));
    expect(p2RunsBefore).toHaveLength(1);

    await deleteShoot({ shootId: p2Shoot.id }, ownerUser.id, dbClient);
    const p2RunsAfterDeleteShoot = await dbClient
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.projectId, p2.data.projectId),
          eq(automationRuns.status, 'scheduled'),
        ),
      );
    expect(p2RunsAfterDeleteShoot).toHaveLength(0);

    await deleteProject(p2.data.projectId, ownerUser.id, dbClient);
    const p2RunsAfterDeleteProj = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.projectId, p2.data.projectId));
    expect(p2RunsAfterDeleteProj).toHaveLength(0);
  });

  it('AC-3 / AC-5: worker isolates per-run errors, marks terminal failures after MAX_RETRY_ATTEMPTS, and respects AbortSignal', async () => {
    const [rule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Failing Move Stage',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [{ type: 'move_stage', targetStageId: generateUuidV7() }], // non-existent stage
      })
      .returning();
    if (!rule) throw new Error('Expected rule');

    const [failingRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: rule.id,
        automationNameSnapshot: rule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `worker-fail-test:${generateUuidV7()}`,
        status: 'pending',
        attempts: 4, // next failure reaches MAX_RETRY_ATTEMPTS = 5
        scheduledFor: new Date(Date.now() - 1000),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!failingRun) throw new Error('Expected failingRun');

    const res = await runAutomationWorkerTick({ dbClient });
    expect(res.claimedCount).toBe(1);
    expect(res.failedCount).toBe(1);

    const [failedRow] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, failingRun.id));
    expect(failedRow?.status).toBe('failed');
    expect(failedRow?.attempts).toBe(5);
    expect(failedRow?.errorCode).toBeTruthy();

    const failTimeline = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, clientId),
          eq(clientTimelineEvents.type, 'automation.failed'),
        ),
      );
    expect(failTimeline).toHaveLength(1);

    const failAudits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'automation.failed'));
    expect(failAudits).toHaveLength(1);

    // AbortSignal stops tick cleanly
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortedTick = await runAutomationWorkerTick({
      dbClient,
      signal: abortCtrl.signal,
    });
    expect(abortedTick.claimedCount).toBe(0);

    // Transient failure in worker tick (< 5 attempts) retries with backoff rather than terminal failure
    const [retryRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: rule.id,
        automationNameSnapshot: rule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `worker-retry-test:${generateUuidV7()}`,
        status: 'pending',
        attempts: 0,
        scheduledFor: new Date(Date.now() - 1000),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!retryRun) throw new Error('Expected retryRun');

    const retryRes = await runAutomationWorkerTick({
      dbClient,
      backoffOptions: { baseDelayMs: 5000, randomFn: () => 0 },
    });
    expect(retryRes.retriedCount).toBe(1);
    const [retriedRunRow] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, retryRun.id));
    expect(retriedRunRow?.status).toBe('pending');
    expect(retriedRunRow?.attempts).toBe(1);

    // Owner recipientMode + @redacted.local suppression + reconcileAllEnabledDateAutomations
    const [ownerRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Owner Notification',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [
          { type: 'send_email', templateId: transactionalTemplateId, recipientMode: 'owner' },
        ],
      })
      .returning();
    if (!ownerRule) throw new Error('Expected ownerRule');

    const [ownerRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: ownerRule.id,
        automationNameSnapshot: ownerRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `owner-send:${generateUuidV7()}`,
        status: 'pending',
        scheduledFor: new Date(Date.now() - 1000),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!ownerRun) throw new Error('Expected ownerRun');

    await runAutomationWorkerTick({ dbClient });
    const ownerBatch = await processEmailOutboxBatch({ dbClient });
    expect(ownerBatch.sentCount).toBe(1);
    expect(sentMails.at(-1)?.to).toEqual({ address: 'owner@example.org' });

    // Contact erased (@redacted.local) before outbox send -> JIT suppresses with no_recipient_email
    const [redactedRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: ownerRule.id,
        automationNameSnapshot: ownerRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `redacted-send:${generateUuidV7()}`,
        status: 'succeeded',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!redactedRun) throw new Error('Expected redactedRun');

    await dbClient
      .update(clientContacts)
      .set({ email: 'erased@redacted.local', emailNormalized: 'erased@redacted.local' })
      .where(eq(clientContacts.id, primaryContactId));

    const [redactedMsg] = await dbClient
      .insert(emailMessages)
      .values({
        clientId,
        contactId: primaryContactId,
        projectId,
        emailTemplateId: transactionalTemplateId,
        templateVersion: 1,
        automationRunId: redactedRun.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'en',
        subjectPreview: 'Redacted test',
        status: 'queued',
      })
      .returning();
    if (!redactedMsg) throw new Error('Expected redactedMsg');

    const [redactedOutbox] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: redactedRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {
          actionIndex: 0,
          recipientMode: 'primary_contact',
          contactId: primaryContactId,
          emailMessageId: redactedMsg.id,
        },
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!redactedOutbox) throw new Error('Expected redactedOutbox');

    const redactedRes = await processAutomationEmailOutboxItem(dbClient, redactedOutbox);
    expect(redactedRes.outcome).toBe('suppressed');
    expect(redactedRes.suppressionReason).toBe('no_recipient_email');

    // Reconcile newly enabled date rule for an existing future shoot
    await dbClient.insert(shoots).values({
      projectId,
      title: 'Existing Future Shoot',
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      timezone: 'Europe/Berlin',
    });
    const [lateDateRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Late Enabled Shoot Rule',
        isEnabled: true,
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 2, sendTimeLocal: '09:00', primaryShootOnly: true },
        actionsJson: [{ type: 'create_task', title: 'Late Reconciled Task' }],
      })
      .returning();
    if (!lateDateRule) throw new Error('Expected lateDateRule');

    const reconcileTick = await runAutomationWorkerTick({ dbClient });
    expect(reconcileTick.reconciledScheduledCount).toBeGreaterThanOrEqual(1);
    const lateRuns = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, lateDateRule.id));
    expect(lateRuns).toHaveLength(1);
    expect(lateRuns[0]?.status).toBe('scheduled');

    // Outbox JIT suppression edge cases: missing run, cancelled run, paused rule, shoot rescheduled, inactive template, fallback message insert
    const [outboxNoRun] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: null,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {},
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxNoRun) throw new Error('Expected outboxNoRun');
    expect((await processAutomationEmailOutboxItem(dbClient, outboxNoRun)).suppressionReason).toBe(
      'automation_run_missing',
    );

    const [cancelledRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: ownerRule.id,
        automationNameSnapshot: ownerRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `cancelled-outbox:${generateUuidV7()}`,
        status: 'cancelled',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!cancelledRun) throw new Error('Expected cancelledRun');
    const [outboxCancelled] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: cancelledRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: null,
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxCancelled) throw new Error('Expected outboxCancelled');
    expect(
      (await processAutomationEmailOutboxItem(dbClient, outboxCancelled)).suppressionReason,
    ).toBe('run_cancelled');

    const [pausedRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Paused Rule',
        isEnabled: false,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [
          {
            type: 'send_email',
            templateId: transactionalTemplateId,
            recipientMode: 'primary_contact',
          },
        ],
      })
      .returning();
    if (!pausedRule) throw new Error('Expected pausedRule');
    const [pausedRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: pausedRule.id,
        automationNameSnapshot: pausedRule.name,
        projectId,
        clientId,
        triggerType: 'stage_changed',
        dedupeKey: `paused-outbox:${generateUuidV7()}`,
        status: 'succeeded',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!pausedRun) throw new Error('Expected pausedRun');
    const [outboxPaused] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: pausedRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {},
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxPaused) throw new Error('Expected outboxPaused');
    expect((await processAutomationEmailOutboxItem(dbClient, outboxPaused)).suppressionReason).toBe(
      'automation_paused',
    );

    // Shoot rescheduled JIT check in automation-outbox
    const [reschedShoot] = await dbClient
      .insert(shoots)
      .values({
        projectId,
        title: 'Rescheduled Shoot',
        startsAt: new Date('2027-10-01T10:00:00.000Z'),
        timezone: 'Europe/Berlin',
      })
      .returning();
    if (!reschedShoot) throw new Error('Expected reschedShoot');
    const [reschedRun] = await dbClient
      .insert(automationRuns)
      .values({
        automationId: lateDateRule.id,
        automationNameSnapshot: lateDateRule.name,
        projectId,
        clientId,
        shootId: reschedShoot.id,
        shootStartsAtSnapshot: new Date('2027-09-01T10:00:00.000Z'),
        triggerType: 'days_before_shoot',
        dedupeKey: `resched-outbox:${generateUuidV7()}`,
        status: 'succeeded',
        scheduledFor: new Date(),
        chainId: generateUuidV7(),
        chainDepth: 0,
      })
      .returning();
    if (!reschedRun) throw new Error('Expected reschedRun');
    const [outboxResched] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: reschedRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: {},
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxResched) throw new Error('Expected outboxResched');
    expect(
      (await processAutomationEmailOutboxItem(dbClient, outboxResched)).suppressionReason,
    ).toBe('shoot_rescheduled');

    // Inactive template JIT check
    const [inactiveTpl] = await dbClient
      .insert(emailTemplates)
      .values({
        slug: 'inactive-outbox-tpl',
        name: 'Inactive',
        category: 'transactional',
        subjectEn: 'Sub',
        subjectDe: 'Sub',
        bodyEn: 'Body',
        bodyDe: 'Body',
        isActive: false,
      })
      .returning();
    if (!inactiveTpl) throw new Error('Expected inactiveTpl');
    const [outboxInactiveTpl] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: ownerRun.id,
        emailTemplateId: inactiveTpl.id,
        recipient: null,
        payload: {},
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxInactiveTpl) throw new Error('Expected outboxInactiveTpl');
    expect(
      (await processAutomationEmailOutboxItem(dbClient, outboxInactiveTpl)).suppressionReason,
    ).toBe('template_inactive');

    // Invalid email syntax + fallback primary contact resolution + fallback email_messages creation
    await dbClient
      .update(clientContacts)
      .set({ email: 'not-a-valid-email', emailNormalized: 'not-a-valid-email' })
      .where(eq(clientContacts.id, primaryContactId));

    const [outboxInvalidEmail] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: ownerRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: { recipientMode: 'primary_contact' },
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxInvalidEmail) throw new Error('Expected outboxInvalidEmail');
    expect(
      (await processAutomationEmailOutboxItem(dbClient, outboxInvalidEmail)).suppressionReason,
    ).toBe('no_recipient_email');

    // Valid primary contact without pre-created emailMessageId inserts email_messages row on send
    await dbClient
      .update(clientContacts)
      .set({ email: 'valid-fallback@example.com', emailNormalized: 'valid-fallback@example.com' })
      .where(eq(clientContacts.id, primaryContactId));
    const [outboxFallbackSend] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        automationRunId: ownerRun.id,
        emailTemplateId: transactionalTemplateId,
        recipient: null,
        payload: { recipientMode: 'primary_contact' },
        status: 'PENDING',
        attempts: 0,
      })
      .returning();
    if (!outboxFallbackSend) throw new Error('Expected outboxFallbackSend');
    const fallbackRes = await processAutomationEmailOutboxItem(dbClient, outboxFallbackSend);
    expect(fallbackRes.outcome).toBe('sent');

    // Mid-batch AbortSignal restores remaining claimed runs back to 'pending'
    const midAbort = new AbortController();
    const [m1, m2] = await dbClient
      .insert(automationRuns)
      .values([
        {
          automationId: ownerRule.id,
          automationNameSnapshot: ownerRule.name,
          projectId,
          clientId,
          triggerType: 'stage_changed',
          dedupeKey: `mid-abort-1:${generateUuidV7()}`,
          status: 'pending',
          scheduledFor: new Date(Date.now() - 2000),
          chainId: generateUuidV7(),
          chainDepth: 0,
        },
        {
          automationId: ownerRule.id,
          automationNameSnapshot: ownerRule.name,
          projectId,
          clientId,
          triggerType: 'stage_changed',
          dedupeKey: `mid-abort-2:${generateUuidV7()}`,
          status: 'pending',
          scheduledFor: new Date(Date.now() - 1000),
          chainId: generateUuidV7(),
          chainDepth: 0,
        },
      ])
      .returning();
    if (!m1 || !m2) throw new Error('Expected m1 and m2');
    const [abortMoveRule] = await dbClient
      .insert(workflowAutomations)
      .values({
        name: 'Abort Move Rule',
        isEnabled: true,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: stageBookedId },
        actionsJson: [{ type: 'move_stage', targetStageId: stageInProgressId }],
      })
      .returning();
    if (!abortMoveRule) throw new Error('Expected abortMoveRule');
    await dbClient
      .update(automationRuns)
      .set({ automationId: abortMoveRule.id })
      .where(eq(automationRuns.id, m1.id));

    const midRes = await runAutomationWorkerTick({
      dbClient,
      signal: midAbort.signal,
      onMoveStage: () => {
        midAbort.abort();
        return Promise.resolve();
      },
    });
    expect(midRes.claimedCount).toBe(2);
    expect(midRes.succeededCount).toBe(1);
    const [m2After] = await dbClient
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.id, m2.id));
    expect(m2After?.status).toBe('pending');
  });
});
