import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects, shoots } from '@/server/db/schema/projects';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { smtpSettings } from '@/server/db/schema/smtp-settings';
import {
  emailTemplates,
  workflowAutomations,
  automationRuns,
  emailMessages,
} from '@/server/db/schema/automations';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { seedAll, seedWorkflowAutomations } from '@/server/db/seed';
import { STARTER_WORKFLOW_AUTOMATIONS } from '@/server/db/seeds/automations';
import { collectExportData, resetExportProviders } from '@/server/privacy/export/registry';
import { generateJsonExport } from '@/server/privacy/export/json';
import { generateHtmlExport } from '@/server/privacy/export/html';
import { dsarExportSchema } from '@/server/privacy/export/schema';
import { eraseSubject, planErasure } from '@/server/privacy/erasure/service';
import {
  resetErasureProviders,
  resetErasureHoldProviders,
} from '@/server/privacy/erasure/registry';
import { runRetentionSweep } from '@/server/retention/sweep';
import { resetPolicies } from '@/server/retention/policy';
import { buildRetention } from '../../scripts/build-retention.mjs';

describe('TASK-0098: Workflow automations schema, seeds, DSAR export, erasure & retention integration (AC-1..AC-5)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    resetExportProviders();
    resetErasureProviders();
    resetErasureHoldProviders();
    resetPolicies();
  });

  afterEach(async () => {
    await testDb.destroy();
  });

  async function seedClientProjectAndTemplate(options?: {
    stageId?: string;
    shootStartsAt?: Date;
  }) {
    const now = new Date('2026-12-01T10:00:00.000Z');
    const stageId = options?.stageId ?? '01920000-0000-7000-8000-000000000001';
    const shootStartsAt = options?.shootStartsAt ?? new Date('2026-11-15T14:00:00.000Z');
    const clientId = '01920000-0000-7000-8000-000000000810';
    const contactId = '01920000-0000-7000-8000-000000000811';
    const projectId = '01920000-0000-7000-8000-000000000812';
    const shootId = '01920000-0000-7000-8000-000000000813';

    await seedWorkflowAutomations(dbClient);

    await dbClient
      .insert(studioSettings)
      .values({
        id: '01920000-0000-7000-8000-000000000899',
        studio_name: 'Lumiere Studio',
        default_locale: 'en',
        timezone: 'Europe/Berlin',
      })
      .onConflictDoNothing();

    await dbClient.insert(clients).values({
      id: clientId,
      kind: 'person',
      displayName: 'Clara Neumann',
      preferredLocale: 'de',
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await dbClient.insert(clientContacts).values({
      id: contactId,
      clientId,
      givenName: 'Clara',
      familyName: 'Neumann',
      email: 'clara@example.com',
      emailNormalized: 'clara@example.com',
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    });

    await dbClient.insert(projects).values({
      id: projectId,
      clientId,
      stageId,
      title: 'Clara Portrait Session',
      projectTypeKey: 'portrait',
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await dbClient.insert(shoots).values({
      id: shootId,
      projectId,
      title: 'Outdoor Shoot',
      startsAt: shootStartsAt,
      timezone: 'Europe/Berlin',
      createdAt: now,
      updatedAt: now,
    });

    const [automation] = await dbClient
      .select()
      .from(workflowAutomations)
      .where(eq(workflowAutomations.id, '01920000-0000-7000-8000-000000000702'))
      .limit(1);

    const [template] = await dbClient
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.slug, 'shoot-reminder-3-days'))
      .limit(1);

    if (!automation || !template) {
      throw new Error('Expected seeded automation and template');
    }

    return { clientId, contactId, projectId, shootId, automation, template };
  }

  it('AC-1: enforces workflow_automations trigger check, unique dedupe_key, chain_depth 0..3 check, and email_outbox automation_email FK cascade', async () => {
    const { clientId, projectId, shootId, automation, template } =
      await seedClientProjectAndTemplate();

    // 1. Invalid workflow_automations trigger_type rejected
    await expect(
      dbClient.insert(workflowAutomations).values({
        name: 'Invalid Trigger',
        triggerType: 'unknown_trigger' as never,
        triggerConfig: { toStageId: '01920000-0000-7000-8000-000000000002' },
        actionsJson: [],
      }),
    ).rejects.toThrow();

    // 2. Valid automation run inserted
    const runId = '01920000-0000-7000-8000-000000000820';
    await dbClient.insert(automationRuns).values({
      id: runId,
      automationId: automation.id,
      automationNameSnapshot: automation.name,
      projectId,
      clientId,
      shootId,
      triggerType: 'days_before_shoot',
      dedupeKey: `${automation.id}:days_before_shoot:${shootId}:3:2027-03-15`,
      status: 'scheduled',
      scheduledFor: new Date('2027-03-12T08:00:00.000Z'),
      chainId: '01920000-0000-7000-8000-000000000821',
      chainDepth: 3,
    });

    // 3. Duplicate dedupe_key rejected by unique index
    await expect(
      dbClient.insert(automationRuns).values({
        automationId: automation.id,
        automationNameSnapshot: automation.name,
        projectId,
        clientId,
        shootId,
        triggerType: 'days_before_shoot',
        dedupeKey: `${automation.id}:days_before_shoot:${shootId}:3:2027-03-15`,
        status: 'scheduled',
        scheduledFor: new Date('2027-03-12T08:00:00.000Z'),
        chainId: '01920000-0000-7000-8000-000000000822',
        chainDepth: 0,
      }),
    ).rejects.toThrow();

    // 4. chain_depth > 3 or < 0 rejected by CHECK constraint
    await expect(
      dbClient.insert(automationRuns).values({
        automationId: automation.id,
        automationNameSnapshot: automation.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: 'depth-4-key',
        status: 'pending',
        scheduledFor: new Date(),
        chainId: '01920000-0000-7000-8000-000000000823',
        chainDepth: 4,
      }),
    ).rejects.toThrow();

    // 5. Invalid status rejected
    await expect(
      dbClient.insert(automationRuns).values({
        automationId: automation.id,
        automationNameSnapshot: automation.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: 'bad-status-key',
        status: 'bogus_status' as never,
        scheduledFor: new Date(),
        chainId: '01920000-0000-7000-8000-000000000824',
      }),
    ).rejects.toThrow();

    // 6. email_outbox supports 'automation_email' with automation_run_id & email_template_id and cascades on run delete
    const outboxId = '01920000-0000-7000-8000-000000000825';
    await dbClient.insert(emailOutbox).values({
      id: outboxId,
      kind: 'automation_email',
      automationRunId: runId,
      emailTemplateId: template.id,
      recipient: null,
      payload: { actionIndex: 0, recipientMode: 'primary_contact' },
      status: 'PENDING',
    });

    const [insertedOutbox] = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.id, outboxId));
    expect(insertedOutbox?.kind).toBe('automation_email');
    expect(insertedOutbox?.automationRunId).toBe(runId);
    expect(insertedOutbox?.emailTemplateId).toBe(template.id);

    await dbClient.delete(automationRuns).where(eq(automationRuns.id, runId));
    const remainingOutbox = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.id, outboxId));
    expect(remainingOutbox).toHaveLength(0);
  });

  it('AC-5: seedWorkflowAutomations(db) and seedAll(db) are idempotent and seed starter rules with is_enabled === false', async () => {
    const first = await seedWorkflowAutomations(dbClient);
    expect(first.seededAutomations).toBe(STARTER_WORKFLOW_AUTOMATIONS.length);
    expect(first.totalAutomations).toBe(STARTER_WORKFLOW_AUTOMATIONS.length);

    const second = await seedWorkflowAutomations(dbClient);
    expect(second.seededAutomations).toBe(0);
    expect(second.totalAutomations).toBe(STARTER_WORKFLOW_AUTOMATIONS.length);

    const allSeed = await seedAll(dbClient);
    expect(allSeed.automationsResult.totalAutomations).toBe(STARTER_WORKFLOW_AUTOMATIONS.length);

    const rows = await dbClient.select().from(workflowAutomations);
    expect(rows).toHaveLength(STARTER_WORKFLOW_AUTOMATIONS.length);
    for (const row of rows) {
      expect(row.isEnabled).toBe(false);
      expect(row.isSystem).toBe(true);
    }

    const stages = await dbClient.select().from(pipelineStages);
    expect(stages.length).toBeGreaterThanOrEqual(6);
  });

  it('AC-3: DSAR export includes emails_automations in EN/DE while omitting dedupe_key/error_summary/smtp_settings, and GDPR erasure hard-deletes before projects', async () => {
    const { clientId, contactId, projectId, shootId, automation, template } =
      await seedClientProjectAndTemplate({
        stageId: '01920000-0000-7000-8000-000000000006', // archived stage (zero project hold)
        shootStartsAt: new Date('2026-10-15T14:00:00.000Z'),
      });

    // Insert studio SMTP settings with encrypted secret to prove zero leakage into DSAR
    await dbClient.insert(smtpSettings).values({
      host: 'smtp.secret-relay.example.com',
      port: 587,
      securityMode: 'starttls',
      username: 'relay-secret-user',
      passwordEncrypted: 'v1:super_secret_ciphertext_must_never_leak',
      fromEmail: 'studio@example.com',
      isEnabled: true,
    });

    const runId = '01920000-0000-7000-8000-000000000830';
    await dbClient.insert(automationRuns).values({
      id: runId,
      automationId: automation.id,
      automationNameSnapshot: automation.name,
      projectId,
      clientId,
      shootId,
      triggerType: 'days_before_shoot',
      dedupeKey: 'secret-internal-dedupe-key-12345',
      status: 'succeeded',
      scheduledFor: new Date('2026-12-01T08:00:00.000Z'),
      executedAt: new Date('2026-12-01T08:01:00.000Z'),
      chainId: '01920000-0000-7000-8000-000000000831',
      chainDepth: 0,
      errorSummary: 'InternalSmtpStackTrace: relay-secret-user',
    });

    const msgId = '01920000-0000-7000-8000-000000000832';
    await dbClient.insert(emailMessages).values([
      {
        id: msgId,
        clientId,
        contactId,
        projectId,
        emailTemplateId: template.id,
        templateVersion: template.version,
        automationRunId: runId,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'de',
        subjectPreview: 'Erinnerung: Clara Portrait Session',
        status: 'sent',
        errorClass: 'TransientTimeout',
        providerMessageId: '<msg-internal-999@example.com>',
        sentAt: new Date('2026-12-01T08:01:05.000Z'),
      },
      {
        clientId,
        contactId,
        projectId: null,
        emailTemplateId: null,
        templateVersion: null,
        automationRunId: null,
        recipientRole: 'primary_contact',
        category: 'marketing',
        locale: 'en',
        subjectPreview: null,
        status: 'suppressed',
        suppressionReason: 'missing_marketing_consent',
        sentAt: null,
      },
      {
        clientId,
        contactId: null,
        projectId,
        emailTemplateId: template.id,
        templateVersion: template.version,
        automationRunId: runId,
        recipientRole: 'owner',
        category: 'transactional',
        locale: 'en',
        subjectPreview: 'Internal owner notification must never be exported',
        status: 'sent',
        sentAt: new Date('2026-12-01T08:02:00.000Z'),
      },
    ]);

    // Queued outbox row tied to a scheduled run
    const queuedRunId = '01920000-0000-7000-8000-000000000833';
    await dbClient.insert(automationRuns).values({
      id: queuedRunId,
      automationId: automation.id,
      automationNameSnapshot: automation.name,
      projectId,
      clientId,
      shootId,
      triggerType: 'days_before_shoot',
      dedupeKey: 'queued-run-dedupe-key',
      status: 'scheduled',
      scheduledFor: new Date('2027-03-12T08:00:00.000Z'),
      chainId: '01920000-0000-7000-8000-000000000834',
    });
    await dbClient.insert(emailOutbox).values({
      id: '01920000-0000-7000-8000-000000000835',
      kind: 'automation_email',
      automationRunId: queuedRunId,
      emailTemplateId: template.id,
      recipient: null,
      payload: { actionIndex: 0, recipientMode: 'primary_contact' },
      status: 'PENDING',
    });

    // 1. DSAR Export in EN & DE
    const collected = await collectExportData({ contactId }, dbClient);
    expect(collected).not.toBeNull();
    if (!collected) throw new Error('Expected export data');

    const parsedJson = dsarExportSchema.safeParse(collected.exportData);
    expect(parsedJson.success).toBe(true);

    const exportedItems = collected.exportData.categories.emails_automations;
    expect(exportedItems).toBeDefined();
    expect(exportedItems).toHaveLength(4);

    const jsonOutput = generateJsonExport(collected.exportData);
    expect(jsonOutput).toContain('emails_automations');
    expect(jsonOutput).toContain('Erinnerung: Clara Portrait Session');
    expect(jsonOutput).toContain(template.name);
    expect(jsonOutput).not.toContain('Internal owner notification must never be exported');
    expect(jsonOutput).not.toContain('secret-internal-dedupe-key-12345');
    expect(jsonOutput).not.toContain('InternalSmtpStackTrace');
    expect(jsonOutput).not.toContain('super_secret_ciphertext');
    expect(jsonOutput).not.toContain('smtp.secret-relay.example.com');
    expect(jsonOutput).not.toContain('relay-secret-user');
    expect(jsonOutput).not.toContain('<msg-internal-999@example.com>');

    const htmlEn = generateHtmlExport(collected.exportData, 'en');
    expect(htmlEn).toContain('Emails &amp; Workflow Automations');
    expect(htmlEn).toContain('Art. 6(1)(b) GDPR');
    expect(htmlEn).not.toContain('secret-internal-dedupe-key-12345');
    expect(htmlEn).not.toContain('super_secret_ciphertext');

    const htmlDe = generateHtmlExport(collected.exportData, 'de');
    expect(htmlDe).toContain('E-Mails &amp; Workflow-Automatisierungen');
    expect(htmlDe).toContain('E-Mail-Vorlage');
    expect(htmlDe).toContain('Betreff-Vorschau');
    expect(htmlDe).toContain('Automatisierung');
    expect(htmlDe).not.toContain('secret-internal-dedupe-key-12345');
    expect(htmlDe).not.toContain('InternalSmtpStackTrace');

    // 2. Plan erasure: zero holds for automation logs, counts = 3 messages + 2 runs = 5
    const plan = await planErasure({ kind: 'client', clientId }, dbClient);
    expect(plan).not.toBeNull();
    expect(plan?.holds).toEqual([]);
    expect(plan?.categoryCounts.emails_automations).toBe(5);

    // 3. Execute erasure: hard-deletes email_messages, automation_runs, and cascaded email_outbox
    const erased = await eraseSubject(
      { kind: 'client', clientId },
      { actor: { actorType: 'owner', actorId: '01920000-0000-7000-8000-000000000001' } },
      dbClient,
    );
    expect(erased.success).toBe(true);
    if (erased.success) {
      expect(erased.categoryCounts.emails_automations).toBe(5);
    }

    expect(
      await dbClient.select().from(emailMessages).where(eq(emailMessages.clientId, clientId)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(automationRuns).where(eq(automationRuns.clientId, clientId)),
    ).toHaveLength(0);
    expect(await dbClient.select().from(emailOutbox)).toHaveLength(0);
  });

  it('AC-3: contact erasure on multi-contact client deletes only that contact email_messages', async () => {
    const { clientId, contactId, projectId, template } = await seedClientProjectAndTemplate();
    const secondContactId = '01920000-0000-7000-8000-000000000840';

    await dbClient.insert(clientContacts).values({
      id: secondContactId,
      clientId,
      givenName: 'Lukas',
      familyName: 'Neumann',
      email: 'lukas@example.com',
      emailNormalized: 'lukas@example.com',
      isPrimary: false,
    });

    await dbClient.insert(emailMessages).values([
      {
        id: '01920000-0000-7000-8000-000000000841',
        clientId,
        contactId,
        projectId,
        emailTemplateId: template.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'de',
        status: 'sent',
      },
      {
        id: '01920000-0000-7000-8000-000000000842',
        clientId,
        contactId: secondContactId,
        projectId,
        emailTemplateId: template.id,
        recipientRole: 'contact',
        category: 'transactional',
        locale: 'de',
        status: 'sent',
      },
    ]);

    const contactPlan = await planErasure(
      { kind: 'contact', clientId, contactId: secondContactId },
      dbClient,
    );
    expect(contactPlan?.categoryCounts.emails_automations).toBe(1);

    const res = await eraseSubject(
      { kind: 'contact', clientId, contactId: secondContactId },
      { actor: { actorType: 'owner', actorId: '01920000-0000-7000-8000-000000000001' } },
      dbClient,
    );
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.subjectKind).toBe('contact');
      expect(res.categoryCounts.emails_automations).toBe(1);
    }

    const remaining = await dbClient
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.clientId, clientId));
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.contactId).toBe(contactId);

    // Empty client DSAR export returns empty emails_automations array
    const emptyClientId = '01920000-0000-7000-8000-000000000845';
    await dbClient.insert(clients).values({
      id: emptyClientId,
      kind: 'person',
      displayName: 'Empty Automation Client',
      preferredLocale: 'en',
    });
    const emptyExport = await collectExportData({ clientId: emptyClientId }, dbClient);
    expect(emptyExport?.exportData.categories.emails_automations).toEqual([]);

    // Client with only an unlinked email_message (projectId: null, emailTemplateId: null)
    await dbClient.insert(emailMessages).values({
      clientId: emptyClientId,
      contactId: null,
      projectId: null,
      emailTemplateId: null,
      recipientRole: 'primary_contact',
      category: 'transactional',
      locale: 'en',
      status: 'sent',
    });
    const unlinkedExport = await collectExportData({ clientId: emptyClientId }, dbClient);
    expect(unlinkedExport?.exportData.categories.emails_automations).toHaveLength(1);
  });

  it('AC-3 (I1-S01): multi-contact DSAR export strictly isolates email_messages per contact and excludes owner rows', async () => {
    const {
      clientId,
      contactId: contactAId,
      projectId,
      template,
    } = await seedClientProjectAndTemplate();
    const contactBId = '01920000-0000-7000-8000-000000000846';

    await dbClient.insert(clientContacts).values({
      id: contactBId,
      clientId,
      givenName: 'Lukas',
      familyName: 'Neumann',
      email: 'lukas@example.com',
      emailNormalized: 'lukas@example.com',
      isPrimary: false,
    });

    await dbClient.insert(emailMessages).values([
      {
        id: '01920000-0000-7000-8000-000000000847',
        clientId,
        contactId: contactAId,
        projectId,
        emailTemplateId: template.id,
        templateVersion: 1,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'de',
        subjectPreview: 'Contact A Private Subject',
        status: 'sent',
      },
      {
        id: '01920000-0000-7000-8000-000000000848',
        clientId,
        contactId: contactBId,
        projectId,
        emailTemplateId: template.id,
        templateVersion: 1,
        recipientRole: 'contact',
        category: 'marketing',
        locale: 'de',
        subjectPreview: 'Contact B Secret Subject',
        status: 'suppressed',
        suppressionReason: 'missing_marketing_consent',
      },
      {
        id: '01920000-0000-7000-8000-000000000849',
        clientId,
        contactId: null,
        projectId,
        emailTemplateId: template.id,
        templateVersion: 1,
        recipientRole: 'owner',
        category: 'transactional',
        locale: 'en',
        subjectPreview: 'Internal Owner Alert',
        status: 'sent',
      },
    ]);

    // Contact A export: ONLY Contact A's email_message, zero Contact B or owner rows
    const exportA = await collectExportData({ contactId: contactAId }, dbClient);
    expect(exportA).not.toBeNull();
    if (!exportA) throw new Error('Expected exportA');
    const jsonA = generateJsonExport(exportA.exportData);
    expect(jsonA).toContain('Contact A Private Subject');
    expect(jsonA).not.toContain('Contact B Secret Subject');
    expect(jsonA).not.toContain('missing_marketing_consent');
    expect(jsonA).not.toContain('Internal Owner Alert');

    // Contact B export: ONLY Contact B's email_message, zero Contact A or owner rows
    const exportB = await collectExportData({ contactId: contactBId }, dbClient);
    expect(exportB).not.toBeNull();
    if (!exportB) throw new Error('Expected exportB');
    const jsonB = generateJsonExport(exportB.exportData);
    expect(jsonB).toContain('Contact B Secret Subject');
    expect(jsonB).toContain('missing_marketing_consent');
    expect(jsonB).not.toContain('Contact A Private Subject');
    expect(jsonB).not.toContain('Internal Owner Alert');

    // Client-level export: includes Contact A & Contact B, still excludes internal owner row
    const exportClient = await collectExportData({ clientId }, dbClient);
    expect(exportClient).not.toBeNull();
    if (!exportClient) throw new Error('Expected exportClient');
    const jsonClient = generateJsonExport(exportClient.exportData);
    expect(jsonClient).toContain('Contact A Private Subject');
    expect(jsonClient).toContain('Contact B Secret Subject');
    expect(jsonClient).not.toContain('Internal Owner Alert');
  });

  it('AC-4: automation-runs-retention and email-messages-retention purge expired records while preserving non-terminal runs and recent logs, and worker.mjs bundles cleanly', async () => {
    const { clientId, contactId, projectId, automation, template } =
      await seedClientProjectAndTemplate();

    const now = new Date('2026-12-21T12:00:00.000Z');
    const oldRunDate = new Date('2025-10-01T12:00:00.000Z'); // > 12 months
    const recentRunDate = new Date('2026-06-01T12:00:00.000Z'); // < 12 months
    const oldMsgDate = new Date('2024-06-01T12:00:00.000Z'); // > 24 months
    const recentMsgDate = new Date('2026-06-01T12:00:00.000Z'); // < 24 months

    // Terminal old runs -> MUST BE PURGED
    const expiredFixtures = [
      { id: '01920000-0000-7000-8000-000000000851', status: 'succeeded' as const },
      { id: '01920000-0000-7000-8000-000000000852', status: 'skipped' as const },
      { id: '01920000-0000-7000-8000-000000000853', status: 'cancelled' as const },
      { id: '01920000-0000-7000-8000-000000000854', status: 'failed' as const },
    ];

    for (const item of expiredFixtures) {
      await dbClient.insert(automationRuns).values({
        id: item.id,
        automationId: automation.id,
        automationNameSnapshot: automation.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `expired-${item.status}`,
        status: item.status,
        scheduledFor: oldRunDate,
        chainId: item.id,
        createdAt: oldRunDate,
        updatedAt: oldRunDate,
      });
    }

    // Non-terminal old runs -> MUST BE PRESERVED even if updatedAt > 12m ago
    const preservedFixtures = [
      { id: '01920000-0000-7000-8000-000000000861', status: 'scheduled' as const },
      { id: '01920000-0000-7000-8000-000000000862', status: 'held' as const },
      { id: '01920000-0000-7000-8000-000000000863', status: 'pending' as const },
    ];
    for (const item of preservedFixtures) {
      await dbClient.insert(automationRuns).values({
        id: item.id,
        automationId: automation.id,
        automationNameSnapshot: automation.name,
        projectId,
        clientId,
        triggerType: 'days_before_shoot',
        dedupeKey: `preserved-${item.status}`,
        status: item.status,
        scheduledFor: new Date('2027-02-01T09:00:00.000Z'),
        chainId: item.id,
        createdAt: oldRunDate,
        updatedAt: oldRunDate,
      });
    }
    const recentRunId = '01920000-0000-7000-8000-000000000864';
    const preservedRunIds = [...preservedFixtures.map((f) => f.id), recentRunId];
    // Recent terminal run -> MUST BE PRESERVED
    await dbClient.insert(automationRuns).values({
      id: recentRunId,
      automationId: automation.id,
      automationNameSnapshot: automation.name,
      projectId,
      clientId,
      triggerType: 'days_before_shoot',
      dedupeKey: 'recent-succeeded',
      status: 'succeeded',
      scheduledFor: recentRunDate,
      chainId: recentRunId,
      createdAt: recentRunDate,
      updatedAt: recentRunDate,
    });

    // Email messages: 1 expired (>24m), 1 recent (<24m)
    const oldMsgId = '01920000-0000-7000-8000-000000000871';
    const recentMsgId = '01920000-0000-7000-8000-000000000872';
    await dbClient.insert(emailMessages).values([
      {
        id: oldMsgId,
        clientId,
        contactId,
        projectId,
        emailTemplateId: template.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'en',
        status: 'sent',
        createdAt: oldMsgDate,
      },
      {
        id: recentMsgId,
        clientId,
        contactId,
        projectId,
        emailTemplateId: template.id,
        recipientRole: 'primary_contact',
        category: 'transactional',
        locale: 'en',
        status: 'sent',
        createdAt: recentMsgDate,
      },
    ]);

    const origEmailRetention = process.env.EMAIL_LOG_RETENTION_MONTHS;
    delete process.env.EMAIL_LOG_RETENTION_MONTHS;
    try {
      const sweepRes = await runRetentionSweep({
        client: dbClient,
        policyIds: ['automation-runs-retention', 'email-messages-retention'],
        now,
      });

      const runsPolicy = sweepRes.policies.find((p) => p.policyId === 'automation-runs-retention');
      const msgsPolicy = sweepRes.policies.find((p) => p.policyId === 'email-messages-retention');
      expect(runsPolicy?.deletedCount).toBe(4);
      expect(msgsPolicy?.deletedCount).toBe(1);
    } finally {
      if (origEmailRetention !== undefined) {
        process.env.EMAIL_LOG_RETENTION_MONTHS = origEmailRetention;
      }
    }

    const remainingRuns = await dbClient.select().from(automationRuns);
    expect(remainingRuns.map((r) => r.id).sort()).toEqual([...preservedRunIds].sort());

    const remainingMsgs = await dbClient.select().from(emailMessages);
    expect(remainingMsgs.map((m) => m.id)).toEqual([recentMsgId]);

    // Verify retention worker bundle compiles with zero next/headers or next/cache
    await buildRetention();
    const workerCode = await fs.readFile(
      path.resolve(process.cwd(), 'dist/retention/worker.mjs'),
      'utf8',
    );
    expect(workerCode).toContain('automation-runs-retention');
    expect(workerCode).toContain('email-messages-retention');
    expect(workerCode).not.toContain('next/headers');
    expect(workerCode).not.toContain('next/cache');
  });
});
