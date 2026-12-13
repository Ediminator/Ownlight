import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import nodemailer, { type Transporter } from 'nodemailer';
import { eq, and, desc } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';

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
import {
  projects,
  pipelineStages,
  shoots,
  shootLocations,
  shootTimelineItems,
} from '@/server/db/schema/projects';
import { questionnaires, questionnaireResponses } from '@/server/db/schema/questionnaires';
import { emailOutbox, EMAIL_OUTBOX_KINDS } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import {
  seedQuestionnaireTemplates,
  SEED_QUESTIONNAIRE_WEDDING_TIMELINE_ID,
} from '@/server/questionnaires/seed-templates';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireAction,
  updateQuestionnaireAction,
  sendQuestionnaireAction,
  sendQuestionnaireReminderAction,
  revokeQuestionnaireTokenAction,
  reopenQuestionnaireAction,
  archiveQuestionnaireAction,
  getQuestionnaireShareLinkAction,
  previewQuestionnaireTimelineSyncAction,
  syncQuestionnaireToShootTimelineAction,
} from '@/server/questionnaires/actions';
import { enqueueQuestionnaireSubmittedEmails } from '@/server/questionnaires/email-templates';
import {
  hashQuestionnaireToken,
  resetEphemeralTestQuestionnaireTokenKeyForTests,
} from '@/server/questionnaires/token';
import { checkQuestionnaireReminderRateLimit } from '@/server/questionnaires/service';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';

describe('TASK-0080: Questionnaires Outbox, Lifecycle Actions & Timeline Sync Integration (AC-1..AC-7)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let nonOwnerUser: { id: string; name: string; email: string; role: string };
  let ownerSessionToken: string;
  let nonOwnerSessionToken: string;
  let testClientId: string;
  let otherClientId: string;
  let testProjectId: string;
  let otherProjectId: string;
  let testShootId: string;
  let otherShootId: string;
  let testLocationId: string;

  const origEncKey = process.env.ENCRYPTION_KEY;
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  const timelineSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 150,
      },
      {
        id: 'allergy_note',
        type: 'long_text',
        label_en: 'Dietary / Medical Notes',
        label_de: 'Allergien / Hinweise',
        required: false,
        maxLength: 2000,
      },
      {
        id: 'day_timeline',
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Wedding Day Timeline',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 30,
        subFields: [
          {
            id: 'time',
            type: 'time',
            label_en: 'Time',
            label_de: 'Uhrzeit',
            required: true,
          },
          {
            id: 'title',
            type: 'short_text',
            label_en: 'Milestone',
            label_de: 'Programmpunkt',
            required: true,
            maxLength: 200,
          },
          {
            id: 'location',
            type: 'short_text',
            label_en: 'Location',
            label_de: 'Ort',
            required: false,
            maxLength: 200,
          },
          {
            id: 'notes',
            type: 'long_text',
            label_en: 'Notes',
            label_de: 'Notizen',
            required: false,
            maxLength: 500,
          },
        ],
      },
    ],
  };

  function createJsonMockTransport() {
    return nodemailer.createTransport({
      jsonTransport: true,
    });
  }

  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    process.env.NEXT_PUBLIC_APP_URL = 'https://studio.example.org';
    resetEphemeralTestQuestionnaireTokenKeyForTests();
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    await seedDefaultPipelineStages(dbClient);
    const [stage] = await dbClient.select().from(pipelineStages).limit(1);
    if (!stage) throw new Error('Pipeline stage missing');

    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Solstice Light Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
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
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    if (!insertedOwner) throw new Error('Failed to create owner');
    ownerUser = insertedOwner;

    const [insertedClientUser] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Non Owner',
        email: 'nonowner@example.org',
        role: 'client',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    if (!insertedClientUser) throw new Error('Failed to create non-owner');
    nonOwnerUser = insertedClientUser;

    ownerSessionToken = (await createSession(ownerUser.id, dbClient)).token;
    nonOwnerSessionToken = (await createSession(nonOwnerUser.id, dbClient)).token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const now = new Date();
    testClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: testClientId,
      kind: 'person',
      displayName: 'Emma & Liam',
      preferredLocale: 'en',
      createdAt: now,
      updatedAt: now,
    });
    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Emma',
      familyName: 'Watson',
      email: 'emma@example.com',
      emailNormalized: 'emma@example.com',
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    });

    otherClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: otherClientId,
      kind: 'person',
      displayName: 'Noah Meyer',
      preferredLocale: 'de',
      createdAt: now,
      updatedAt: now,
    });
    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: otherClientId,
      givenName: 'Noah',
      familyName: 'Meyer',
      email: 'noah@example.com',
      emailNormalized: 'noah@example.com',
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    });

    testProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: testProjectId,
      clientId: testClientId,
      stageId: stage.id,
      title: 'Emma & Liam Wedding',
      projectTypeKey: 'wedding',
      currency: 'EUR',
      createdAt: now,
      updatedAt: now,
    });

    otherProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: otherProjectId,
      clientId: otherClientId,
      stageId: stage.id,
      title: 'Noah Portrait',
      projectTypeKey: 'portrait',
      currency: 'EUR',
      createdAt: now,
      updatedAt: now,
    });

    testShootId = generateUuidV7();
    await dbClient.insert(shoots).values({
      id: testShootId,
      projectId: testProjectId,
      title: 'Wedding Day Shoot',
      startsAt: new Date('2026-07-18T11:00:00.000Z'), // 13:00 CEST in Europe/Berlin
      timezone: 'Europe/Berlin',
      createdAt: now,
      updatedAt: now,
    });

    testLocationId = generateUuidV7();
    await dbClient.insert(shootLocations).values({
      id: testLocationId,
      shootId: testShootId,
      name: 'Orangerie Schlossgarten',
      city: 'Berlin',
      order: 1,
      createdAt: now,
      updatedAt: now,
    });

    otherShootId = generateUuidV7();
    await dbClient.insert(shoots).values({
      id: otherShootId,
      projectId: otherProjectId,
      title: 'Other Portrait Shoot',
      startsAt: new Date('2026-07-19T10:00:00.000Z'),
      timezone: 'Europe/Berlin',
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(async () => {
    await testDb.destroy();
    mockCookiesStore.clear();
    mockHeadersStore.clear();
    if (origEncKey !== undefined) {
      process.env.ENCRYPTION_KEY = origEncKey;
    } else {
      delete process.env.ENCRYPTION_KEY;
    }
    if (origAppUrl !== undefined) {
      process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    } else {
      delete process.env.NEXT_PUBLIC_APP_URL;
    }
  });

  it('AC-1: email_outbox schema widens kind to 48 chars, supports questionnaire_* kinds, and cascades on questionnaire delete', async () => {
    expect(EMAIL_OUTBOX_KINDS).toContain('questionnaire_sent');
    expect(EMAIL_OUTBOX_KINDS).toContain('questionnaire_reminder');
    expect(EMAIL_OUTBOX_KINDS).toContain('questionnaire_submitted_client');
    expect(EMAIL_OUTBOX_KINDS).toContain('questionnaire_submitted_owner');

    const tableConfig = getTableConfig(emailOutbox);
    const kindCol = tableConfig.columns.find((c) => c.name === 'kind');
    expect(kindCol?.getSQLType()).toBe('varchar(48)');

    const qFk = tableConfig.foreignKeys.find(
      (fk) => getTableConfig(fk.reference().foreignTable).name === 'questionnaires',
    );
    expect(qFk).toBeDefined();
    expect(qFk?.onDelete).toBe('cascade');

    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Cascade Test Questionnaire',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    const [insertedOutbox] = await dbClient
      .insert(emailOutbox)
      .values({
        id: generateUuidV7(),
        kind: 'questionnaire_submitted_client', // 30 chars > 24, near 32
        questionnaireId: created.data.id,
        recipient: null,
        payload: null,
        status: 'PENDING',
      })
      .returning();
    expect(insertedOutbox?.kind).toBe('questionnaire_submitted_client');

    // Cascade delete when parent questionnaire is deleted
    await dbClient.delete(questionnaires).where(eq(questionnaires.id, created.data.id));
    const remaining = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.questionnaireId, created.data.id));
    expect(remaining).toHaveLength(0);
  });

  it('AC-2: sendQuestionnaireAction & processEmailOutboxBatch store zero outbox PII, decrypt token for /q/[token] link, send RFC 3834 headers, and suppress revoked/archived/completed items', async () => {
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Wedding Timeline Intake',
        locale: 'de',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    const sent = await sendQuestionnaireAction(
      {
        questionnaireId: created.data.id,
        validityDays: 14,
      },
      dbClient,
    );
    expect(sent.success).toBe(true);
    if (!sent.success) return;

    // Verify outbox row has zero copied PII
    const outboxRows = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.questionnaireId, created.data.id));
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]?.kind).toBe('questionnaire_sent');
    expect(outboxRows[0]?.recipient).toBeNull();
    expect(outboxRows[0]?.payload).toBeNull();

    // Verify timeline + audit events emitted
    const tlEvents = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, testClientId),
          eq(clientTimelineEvents.type, 'questionnaire.sent'),
        ),
      );
    expect(tlEvents).toHaveLength(1);

    // Process outbox batch with capturing nodemailer transport
    const sentMessages: {
      to: unknown;
      subject: string;
      text: string;
      html: string;
      headers: unknown;
    }[] = [];
    const transport = createJsonMockTransport();
    const origSendMail = transport.sendMail.bind(transport);
    transport.sendMail = async (mailOptions) => {
      sentMessages.push({
        to: mailOptions.to,
        subject: typeof mailOptions.subject === 'string' ? mailOptions.subject : '',
        text: typeof mailOptions.text === 'string' ? mailOptions.text : '',
        html: typeof mailOptions.html === 'string' ? mailOptions.html : '',
        headers: mailOptions.headers,
      });
      return origSendMail(mailOptions);
    };

    const batchRes = await processEmailOutboxBatch({
      dbClient,
      transporter: transport,
    });
    expect(batchRes.sentCount).toBe(1);
    expect(batchRes.suppressedCount).toBe(0);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.text).toContain(`https://studio.example.org/q/${sent.data.token}`);
    expect(sentMessages[0]?.headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
    });

    // Outbox item deleted after dispatch
    const postDispatch = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.questionnaireId, created.data.id));
    expect(postDispatch).toHaveLength(0);

    // Enqueue reminder, then revoke token -> reminder must be suppressed & deleted
    const rem = await sendQuestionnaireReminderAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(rem.success).toBe(true);
    await revokeQuestionnaireTokenAction({ questionnaireId: created.data.id }, dbClient);

    const revokedBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: transport,
    });
    expect(revokedBatch.suppressedCount).toBe(1);
    expect(revokedBatch.sentCount).toBe(0);

    // Also test suppression when questionnaire is already completed for reminder
    const created2 = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Completed Suppress Test',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created2.success).toBe(true);
    if (!created2.success) return;
    await sendQuestionnaireAction({ questionnaireId: created2.data.id }, dbClient);
    await processEmailOutboxBatch({ dbClient, transporter: transport }); // flush sent

    await dbClient.insert(emailOutbox).values({
      id: generateUuidV7(),
      kind: 'questionnaire_reminder',
      questionnaireId: created2.data.id,
      recipient: null,
      payload: null,
      status: 'PENDING',
    });
    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, created2.data.id));

    const completedReminderBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: transport,
    });
    expect(completedReminderBatch.suppressedCount).toBe(1);

    // Verify submitted_client & submitted_owner dispatch with zero answer PII
    await dbClient
      .update(questionnaireResponses)
      .set({
        submittedAnswers: {
          couple_names: 'Emma & Liam',
          allergy_note: 'SUPER_SECRET_PEANUT_ALLERGY_XYZ',
          day_timeline: [{ time: '14:00', title: 'Secret Ceremony Detail' }],
        },
        submissionCount: 1,
      })
      .where(eq(questionnaireResponses.questionnaireId, created2.data.id));

    await enqueueQuestionnaireSubmittedEmails(created2.data.id, dbClient);
    const submittedBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: transport,
    });
    expect(submittedBatch.sentCount).toBe(2);
    const receiptAndOwner = sentMessages.slice(-2);
    for (const msg of receiptAndOwner) {
      expect(msg.text).not.toContain('SUPER_SECRET_PEANUT_ALLERGY_XYZ');
      expect(msg.html).not.toContain('SUPER_SECRET_PEANUT_ALLERGY_XYZ');
      expect(msg.text).not.toContain('Secret Ceremony Detail');
    }
  });

  it('AC-3: enforces 24-hour reminder cooldown on sendQuestionnaireReminderAction without duplicate enqueue', async () => {
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Cooldown Test',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    await sendQuestionnaireAction({ questionnaireId: created.data.id }, dbClient);

    const firstRem = await sendQuestionnaireReminderAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(firstRem.success).toBe(true);
    if (firstRem.success) {
      expect(firstRem.data.reminderCount).toBe(1);
    }

    const secondRem = await sendQuestionnaireReminderAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(secondRem.success).toBe(false);
    if (!secondRem.success) {
      expect(secondRem.code).toBe('RATE_LIMITED');
    }

    // Only 1 reminder row (plus 1 sent row) in outbox
    const reminders = await dbClient
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.questionnaireId, created.data.id),
          eq(emailOutbox.kind, 'questionnaire_reminder'),
        ),
      );
    expect(reminders).toHaveLength(1);
  });

  it('AC-4: getQuestionnaireShareLinkAction returns /q/[token] while active and fails after revoke or archive clearing token_encrypted', async () => {
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Share Link Lifecycle',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    // Draft should not provide share link
    const draftLink = await getQuestionnaireShareLinkAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(draftLink.success).toBe(false);

    const sent = await sendQuestionnaireAction({ questionnaireId: created.data.id }, dbClient);
    expect(sent.success).toBe(true);
    if (!sent.success) return;

    const activeLink = await getQuestionnaireShareLinkAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(activeLink.success).toBe(true);
    if (activeLink.success) {
      expect(activeLink.data.token).toBe(sent.data.token);
      expect(activeLink.data.tokenUrl).toBe(`/q/${sent.data.token}`);
      expect(hashQuestionnaireToken(activeLink.data.token)).toBe(created.data.tokenHash);
    }

    const revoked = await revokeQuestionnaireTokenAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(revoked.success).toBe(true);

    const [afterRevokeRow] = await dbClient
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, created.data.id));
    expect(afterRevokeRow?.tokenRevokedAt).not.toBeNull();
    expect(afterRevokeRow?.tokenEncrypted).toBeNull();

    const linkAfterRevoke = await getQuestionnaireShareLinkAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(linkAfterRevoke.success).toBe(false);

    // Also verify archive clears token_encrypted and blocks share link
    const created2 = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Archive Token Clear',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created2.success).toBe(true);
    if (!created2.success) return;
    await sendQuestionnaireAction({ questionnaireId: created2.data.id }, dbClient);

    const archived = await archiveQuestionnaireAction(
      { questionnaireId: created2.data.id },
      dbClient,
    );
    expect(archived.success).toBe(true);

    const [afterArchiveRow] = await dbClient
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, created2.data.id));
    expect(afterArchiveRow?.status).toBe('archived');
    expect(afterArchiveRow?.tokenRevokedAt).not.toBeNull();
    expect(afterArchiveRow?.tokenEncrypted).toBeNull();

    const linkAfterArchive = await getQuestionnaireShareLinkAction(
      { questionnaireId: created2.data.id },
      dbClient,
    );
    expect(linkAfterArchive.success).toBe(false);
  });

  it('AC-5: reopenQuestionnaireAction moves completed -> in_progress, records reopened_at, preserves submitted_answers, and emits timeline & audit events', async () => {
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Reopen Flow',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    await sendQuestionnaireAction({ questionnaireId: created.data.id }, dbClient);

    const submittedSnapshot = {
      couple_names: 'Emma & Liam',
      day_timeline: [{ time: '14:00', title: 'Ceremony' }],
    };

    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, created.data.id));

    await dbClient
      .update(questionnaireResponses)
      .set({
        draftAnswers: submittedSnapshot,
        submittedAnswers: submittedSnapshot,
        submissionCount: 1,
      })
      .where(eq(questionnaireResponses.questionnaireId, created.data.id));

    const reopened = await reopenQuestionnaireAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(reopened.success).toBe(true);
    if (!reopened.success) return;
    expect(reopened.data.status).toBe('in_progress');
    expect(reopened.data.reopenedAt).not.toBeNull();

    const [responseRow] = await dbClient
      .select()
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, created.data.id));
    expect(responseRow?.submittedAnswers).toEqual(submittedSnapshot);

    const reopenTimeline = await dbClient
      .select()
      .from(clientTimelineEvents)
      .where(
        and(
          eq(clientTimelineEvents.clientId, testClientId),
          eq(clientTimelineEvents.type, 'questionnaire.reopened'),
        ),
      );
    expect(reopenTimeline).toHaveLength(1);

    const reopenAudit = await dbClient
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, created.data.id),
          eq(auditEvents.action, 'questionnaire.reopened'),
        ),
      );
    expect(reopenAudit).toHaveLength(1);
  });

  it('AC-6: previewQuestionnaireTimelineSyncAction & syncQuestionnaireToShootTimelineAction write shoot_timeline_items atomically in Europe/Berlin in append and replace_all modes', async () => {
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Wedding Timeline Sync',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    await sendQuestionnaireAction({ questionnaireId: created.data.id }, dbClient);

    // Must fail while not completed
    const preSubmitPreview = await previewQuestionnaireTimelineSyncAction(
      { questionnaireId: created.data.id, shootId: testShootId, mode: 'append' },
      dbClient,
    );
    expect(preSubmitPreview.success).toBe(false);

    // Pre-existing photographer-curated item
    await dbClient.insert(shootTimelineItems).values({
      id: generateUuidV7(),
      shootId: testShootId,
      title: 'Photographer Gear Check',
      startsAt: new Date('2026-07-18T08:00:00.000Z'), // 10:00 CEST
      order: 1,
    });

    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, created.data.id));

    await dbClient
      .update(questionnaireResponses)
      .set({
        submittedAnswers: {
          couple_names: 'Emma & Liam',
          day_timeline: [
            {
              time: '15:00',
              title: 'Ceremony',
              location: 'orangerie schlossgarten',
              notes: 'Outdoor terrace',
            },
            {
              time: '17:30',
              title: 'Dinner Entrance',
              location: 'Main Hall',
              notes: 'Speeches follow',
            },
          ],
        },
        submissionCount: 1,
      })
      .where(eq(questionnaireResponses.questionnaireId, created.data.id));

    // Preview append
    const preview = await previewQuestionnaireTimelineSyncAction(
      { questionnaireId: created.data.id, shootId: testShootId, mode: 'append' },
      dbClient,
    );
    expect(preview.success).toBe(true);
    if (!preview.success) return;
    expect(preview.data.existingCountToReplace).toBe(0);
    expect(preview.data.itemsToInsert).toHaveLength(2);
    expect(preview.data.itemsToInsert[0]?.locationId).toBe(testLocationId);

    // Apply append
    const syncedAppend = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId: created.data.id, shootId: testShootId, mode: 'append' },
      dbClient,
    );
    expect(syncedAppend.success).toBe(true);
    if (!syncedAppend.success) return;
    expect(syncedAppend.data.insertedCount).toBe(2);
    expect(syncedAppend.data.replacedCount).toBe(0);

    const itemsAfterAppend = await dbClient
      .select()
      .from(shootTimelineItems)
      .where(eq(shootTimelineItems.shootId, testShootId));
    expect(itemsAfterAppend).toHaveLength(3);

    // Apply replace_all
    const syncedReplace = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId: created.data.id, shootId: testShootId, mode: 'replace_all' },
      dbClient,
    );
    expect(syncedReplace.success).toBe(true);
    if (!syncedReplace.success) return;
    expect(syncedReplace.data.replacedCount).toBe(3);
    expect(syncedReplace.data.insertedCount).toBe(2);

    const itemsAfterReplace = await dbClient
      .select()
      .from(shootTimelineItems)
      .where(eq(shootTimelineItems.shootId, testShootId));
    expect(itemsAfterReplace).toHaveLength(2);
    const ceremonyItem = itemsAfterReplace.find((i) => i.title === 'Ceremony');
    expect(ceremonyItem?.locationId).toBe(testLocationId);
    expect(ceremonyItem?.startsAt.toISOString()).toBe('2026-07-18T13:00:00.000Z'); // 15:00 CEST

    // Check timeline_synced_at and audit event
    const [updatedQ] = await dbClient
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.id, created.data.id));
    expect(updatedQ?.timelineSyncedAt).not.toBeNull();

    const syncAudits = await dbClient
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, created.data.id),
          eq(auditEvents.action, 'questionnaire.timeline_synced'),
        ),
      )
      .orderBy(desc(auditEvents.occurredAt));
    expect(syncAudits.length).toBeGreaterThanOrEqual(2);

    // Cross-project shoot IDOR must be rejected
    const idorSync = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId: created.data.id, shootId: otherShootId, mode: 'append' },
      dbClient,
    );
    expect(idorSync.success).toBe(false);
    if (!idorSync.success) {
      expect(idorSync.code).toBe('FORBIDDEN');
    }
  });

  it('AC-7: rejects unauthenticated and non-owner callers on every lifecycle and timeline sync action', async () => {
    // Seed a questionnaire as owner first
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'AuthZ Matrix',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;
    const qId = created.data.id;

    const actionsToTest: (() => Promise<{ success: boolean; code?: string }>)[] = [
      () =>
        createQuestionnaireAction(
          { projectId: testProjectId, title: 'Hack', schemaSnapshot: timelineSchema },
          dbClient,
        ),
      () => updateQuestionnaireAction({ questionnaireId: qId, title: 'Hack' }, dbClient),
      () => sendQuestionnaireAction({ questionnaireId: qId }, dbClient),
      () => sendQuestionnaireReminderAction({ questionnaireId: qId }, dbClient),
      () => revokeQuestionnaireTokenAction({ questionnaireId: qId }, dbClient),
      () => reopenQuestionnaireAction({ questionnaireId: qId }, dbClient),
      () => archiveQuestionnaireAction({ questionnaireId: qId }, dbClient),
      () => getQuestionnaireShareLinkAction({ questionnaireId: qId }, dbClient),
      () =>
        previewQuestionnaireTimelineSyncAction(
          { questionnaireId: qId, shootId: testShootId, mode: 'append' },
          dbClient,
        ),
      () =>
        syncQuestionnaireToShootTimelineAction(
          { questionnaireId: qId, shootId: testShootId, mode: 'append' },
          dbClient,
        ),
    ];

    // 1. Unauthenticated
    mockCookiesStore.clear();
    for (const invoke of actionsToTest) {
      const res = await invoke();
      expect(res.success).toBe(false);
      expect(res.code).toBe('UNAUTHENTICATED');
    }

    // 2. Non-owner session
    mockCookiesStore.set(SESSION_COOKIE_NAME, nonOwnerSessionToken);
    for (const invoke of actionsToTest) {
      const res = await invoke();
      expect(res.success).toBe(false);
      expect(res.code).toBe('FORBIDDEN');
    }
  });

  it('AC-2, AC-3, AC-5: covers template/blank creation, draft updates & immutability, expired/archived suppression, and SMTP error sanitization', async () => {
    await seedQuestionnaireTemplates(dbClient);

    // 1. Blank schema creation without templateId or schemaSnapshot
    const blank = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        locale: 'de',
        dueDate: new Date('2026-09-10T10:00:00Z'),
      },
      dbClient,
    );
    expect(blank.success).toBe(true);
    if (!blank.success) return;
    expect(blank.data.title).toBe('Fragebogen');
    expect(blank.data.dueAt?.toISOString()).toBe('2026-09-10T10:00:00.000Z');

    // 2. Template creation + draft update + immutability post-send
    const fromTemplate = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        templateId: SEED_QUESTIONNAIRE_WEDDING_TIMELINE_ID,
        locale: 'en',
      },
      dbClient,
    );
    expect(fromTemplate.success).toBe(true);
    if (!fromTemplate.success) return;

    const updatedDraft = await updateQuestionnaireAction(
      {
        questionnaireId: fromTemplate.data.id,
        title: 'Updated Wedding Timeline',
        internalNotes: 'VIP client',
      },
      dbClient,
    );
    expect(updatedDraft.success).toBe(true);
    if (updatedDraft.success) {
      expect(updatedDraft.data.title).toBe('Updated Wedding Timeline');
    }

    const sent = await sendQuestionnaireAction(
      { questionnaireId: fromTemplate.data.id, validityDays: 10 },
      dbClient,
    );
    expect(sent.success).toBe(true);

    // Updating after send must fail with IMMUTABLE
    const postSendUpdate = await updateQuestionnaireAction(
      { questionnaireId: fromTemplate.data.id, title: 'Mutate After Send' },
      dbClient,
    );
    expect(postSendUpdate.success).toBe(false);
    if (!postSendUpdate.success) {
      expect(postSendUpdate.code).toBe('IMMUTABLE');
    }

    // Reopening a non-completed questionnaire must fail with INVALID_TRANSITION
    const invalidReopen = await reopenQuestionnaireAction(
      { questionnaireId: fromTemplate.data.id },
      dbClient,
    );
    expect(invalidReopen.success).toBe(false);
    if (!invalidReopen.success) {
      expect(invalidReopen.code).toBe('INVALID_TRANSITION');
    }

    // 3. SMTP failure retries cleanly with sanitized error (no email/URL/secret leaked)
    const failingTransport = {
      sendMail: vi
        .fn()
        .mockRejectedValue(
          new Error(
            'SMTP 550 failed for emma@example.com at https://smtp.secret.local password=topsecret',
          ),
        ),
    } as unknown as Transporter;

    const retryBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: failingTransport,
    });
    expect(retryBatch.failedCount).toBe(1);

    const [failedRow] = await dbClient
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.questionnaireId, fromTemplate.data.id));
    expect(failedRow?.attempts).toBe(1);
    expect(failedRow?.lastError).not.toContain('emma@example.com');
    expect(failedRow?.lastError).not.toContain('https://smtp.secret.local');
    expect(failedRow?.lastError).not.toContain('topsecret');

    // 4. Expired questionnaire suppresses pending outbox email
    await dbClient
      .update(questionnaires)
      .set({ validUntil: new Date(Date.now() - 60_000) })
      .where(eq(questionnaires.id, fromTemplate.data.id));
    await dbClient
      .update(emailOutbox)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(emailOutbox.questionnaireId, fromTemplate.data.id));

    const expiredBatch = await processEmailOutboxBatch({
      dbClient,
      transporter: createJsonMockTransport(),
    });
    expect(expiredBatch.suppressedCount).toBe(1);
    expect(expiredBatch.sentCount).toBe(0);
  });

  it('AC-3, AC-4, AC-6, AC-7: covers validation errors, NOT_FOUND, EXPIRED, cooldown elapsed, and edge transitions across all actions', async () => {
    const missingId = '01920000-0000-7000-8000-000000999999';

    // 1. Validation failures across every action
    const invalidInputs = [
      await createQuestionnaireAction({ projectId: 'not-a-uuid' }, dbClient),
      await updateQuestionnaireAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await sendQuestionnaireAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await sendQuestionnaireReminderAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await revokeQuestionnaireTokenAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await reopenQuestionnaireAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await archiveQuestionnaireAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await getQuestionnaireShareLinkAction({ questionnaireId: 'not-a-uuid' }, dbClient),
      await previewQuestionnaireTimelineSyncAction(
        { questionnaireId: 'bad', shootId: 'bad' },
        dbClient,
      ),
      await syncQuestionnaireToShootTimelineAction(
        { questionnaireId: 'bad', shootId: 'bad' },
        dbClient,
      ),
    ];
    for (const res of invalidInputs) {
      expect(res.success).toBe(false);
      if (!res.success) expect(res.code).toBe('VALIDATION_FAILED');
    }

    // 2. NOT_FOUND handling across actions
    const notFoundResults = [
      await updateQuestionnaireAction({ questionnaireId: missingId, title: 'X' }, dbClient),
      await sendQuestionnaireAction({ questionnaireId: missingId }, dbClient),
      await sendQuestionnaireReminderAction({ questionnaireId: missingId }, dbClient),
      await revokeQuestionnaireTokenAction({ questionnaireId: missingId }, dbClient),
      await reopenQuestionnaireAction({ questionnaireId: missingId }, dbClient),
      await archiveQuestionnaireAction({ questionnaireId: missingId }, dbClient),
      await getQuestionnaireShareLinkAction({ questionnaireId: missingId }, dbClient),
      await previewQuestionnaireTimelineSyncAction(
        { questionnaireId: missingId, shootId: testShootId },
        dbClient,
      ),
    ];
    for (const res of notFoundResults) {
      expect(res.success).toBe(false);
      if (!res.success) expect(res.code).toBe('NOT_FOUND');
    }

    // 3. Reminder cooldown elapsed pure helper check (> 24h ago)
    const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    expect(checkQuestionnaireReminderRateLimit(twentyFiveHoursAgo).allowed).toBe(true);

    // 4. Send with past validUntil -> EXPIRED; send on completed -> INVALID_TRANSITION
    const created = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Expiry & Edge Test',
        locale: 'en',
        schemaSnapshot: timelineSchema,
      },
      dbClient,
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    // Draft reminder must fail with INVALID_TRANSITION
    const draftRem = await sendQuestionnaireReminderAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(draftRem.success).toBe(false);
    if (!draftRem.success) expect(draftRem.code).toBe('INVALID_TRANSITION');

    const pastSend = await sendQuestionnaireAction(
      {
        questionnaireId: created.data.id,
        validUntil: new Date(Date.now() - 10_000),
      },
      dbClient,
    );
    expect(pastSend.success).toBe(false);
    if (!pastSend.success) expect(pastSend.code).toBe('EXPIRED');

    // Send validly, then expire validUntil in DB and check reminder + share link return EXPIRED
    const validSend = await sendQuestionnaireAction(
      {
        questionnaireId: created.data.id,
        validUntil: new Date(Date.now() + 86_400_000),
      },
      dbClient,
    );
    expect(validSend.success).toBe(true);

    // Re-send while already sent reuses active token cleanly
    const resend = await sendQuestionnaireAction({ questionnaireId: created.data.id }, dbClient);
    expect(resend.success).toBe(true);
    if (validSend.success && resend.success) {
      expect(resend.data.token).toBe(validSend.data.token);
    }

    await dbClient
      .update(questionnaires)
      .set({ validUntil: new Date(Date.now() - 5000) })
      .where(eq(questionnaires.id, created.data.id));

    const expiredRem = await sendQuestionnaireReminderAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(expiredRem.success).toBe(false);
    if (!expiredRem.success) expect(expiredRem.code).toBe('EXPIRED');

    const expiredLink = await getQuestionnaireShareLinkAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(expiredLink.success).toBe(false);
    if (!expiredLink.success) expect(expiredLink.code).toBe('EXPIRED');

    // Missing shoot returns NOT_FOUND on timeline sync
    await dbClient
      .update(questionnaires)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(questionnaires.id, created.data.id));
    const missingShootSync = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId: created.data.id, shootId: missingId, mode: 'append' },
      dbClient,
    );
    expect(missingShootSync.success).toBe(false);
    if (!missingShootSync.success) expect(missingShootSync.code).toBe('NOT_FOUND');

    // Send on completed questionnaire fails with INVALID_TRANSITION
    const sendCompleted = await sendQuestionnaireAction(
      { questionnaireId: created.data.id },
      dbClient,
    );
    expect(sendCompleted.success).toBe(false);
    if (!sendCompleted.success) expect(sendCompleted.code).toBe('INVALID_TRANSITION');

    // Empty timeline sync (when submittedAnswers has no timeline items) updates timelineSyncedAt with 0 inserted
    const emptySync = await syncQuestionnaireToShootTimelineAction(
      { questionnaireId: created.data.id, shootId: testShootId, mode: 'append' },
      dbClient,
    );
    expect(emptySync.success).toBe(true);
    if (emptySync.success) {
      expect(emptySync.data.insertedCount).toBe(0);
    }

    // Re-send after revocation generates a fresh token and clears tokenRevokedAt; also test dueDate & existing expired validUntil
    const q3 = await createQuestionnaireAction(
      {
        projectId: testProjectId,
        title: 'Revoke Resend & DueDate',
        locale: 'en',
        schemaSnapshot: timelineSchema,
        validUntil: new Date(Date.now() - 60_000),
      },
      dbClient,
    );
    expect(q3.success).toBe(true);
    if (!q3.success) return;

    // Sending without validUntil when existing.validUntil is already past -> EXPIRED
    const expiredExisting = await sendQuestionnaireAction(
      { questionnaireId: q3.data.id },
      dbClient,
    );
    expect(expiredExisting.success).toBe(false);
    if (!expiredExisting.success) expect(expiredExisting.code).toBe('EXPIRED');

    // Sending with new validUntil + dueDate succeeds
    const q3Sent = await sendQuestionnaireAction(
      {
        questionnaireId: q3.data.id,
        validUntil: new Date(Date.now() + 86_400_000),
        dueDate: new Date(Date.now() + 43_200_000),
      },
      dbClient,
    );
    expect(q3Sent.success).toBe(true);

    // Revoke then re-send rotates token cleanly
    await revokeQuestionnaireTokenAction({ questionnaireId: q3.data.id }, dbClient);
    const q3Resent = await sendQuestionnaireAction(
      { questionnaireId: q3.data.id, dueAt: new Date(Date.now() + 50_000_000) },
      dbClient,
    );
    expect(q3Resent.success).toBe(true);
    if (q3Sent.success && q3Resent.success) {
      expect(q3Resent.data.token).not.toBe(q3Sent.data.token);
    }

    // Share link & reminder work for in_progress questionnaire
    await dbClient
      .update(questionnaires)
      .set({ status: 'in_progress' })
      .where(eq(questionnaires.id, q3.data.id));
    const inProgressLink = await getQuestionnaireShareLinkAction(
      { questionnaireId: q3.data.id },
      dbClient,
    );
    expect(inProgressLink.success).toBe(true);
    const inProgressRem = await sendQuestionnaireReminderAction(
      { questionnaireId: q3.data.id },
      dbClient,
    );
    expect(inProgressRem.success).toBe(true);
  });
});
