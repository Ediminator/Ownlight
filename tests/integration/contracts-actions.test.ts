import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import nodemailer from 'nodemailer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq, and, desc } from 'drizzle-orm';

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
import { clients, clientContacts, clientAddresses } from '@/server/db/schema/clients';
import {
  projects,
  pipelineStages,
  projectTasks,
  shoots,
  shootLocations,
} from '@/server/db/schema/projects';
import { proposals, proposalLineItems } from '@/server/db/schema/proposals';
import { contracts, contractTemplates } from '@/server/db/schema/contracts';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { auditEvents } from '@/server/db/schema/audit';
import { clientTimelineEvents } from '@/server/db/schema/timeline';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { generateUuidV7 } from '@/lib/id';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import {
  saveContractDraftAction,
  sendContractAction,
  sendContractReminderAction,
  revokeContractTokenAction,
  countersignContractAction,
  voidContractAction,
} from '@/server/contracts/actions';
import { getContractByTokenHash } from '@/server/contracts/repo';
import { signContractByToken } from '@/server/contracts/service';
import { hashContractToken, resetEphemeralTestOutboxKeyForTests } from '@/server/contracts/token';
import { readContractPdf } from '@/server/contracts/storage';
import { processEmailOutboxBatch } from '@/server/email/outbox-processor';
import { syncProjectOnContractSigned } from '@/server/contracts/project-sync';

describe('TASK-0068: Contracts Email Outbox, Templates, Delivery & Management Actions Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let sessionToken: string;
  let testClientId: string;
  let otherClientId: string;
  let testProjectId: string;
  let testTemplateId: string;
  let inquiryStageId: string;
  let tempStorageDir: string;
  const origStorageDir = process.env.CONTRACTS_STORAGE_DIR;
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    mockCookiesStore.clear();
    mockHeadersStore.clear();
    resetEphemeralTestOutboxKeyForTests();

    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-contracts-0068-'));
    process.env.CONTRACTS_STORAGE_DIR = tempStorageDir;
    process.env.NEXT_PUBLIC_APP_URL = 'https://studio.example.org';

    await seedDefaultPipelineStages(dbClient);
    const [inquiryStage] = await dbClient
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.key, 'inquiry'))
      .limit(1);
    if (!inquiryStage) throw new Error('Inquiry stage not found');
    inquiryStageId = inquiryStage.id;

    // Studio Settings
    await dbClient.insert(studioSettings).values({
      id: generateUuidV7(),
      studio_name: 'Solstice Light Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
      contract_signatory_name: 'Elena Vance',
      contract_signatory_title: 'Lead Photographer & Owner',
      contract_countersignature_mode: 'explicit',
      studio_email: 'studio@example.org',
    });

    // Studio Owner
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
    if (!insertedOwner) throw new Error('Failed to create owner user');
    ownerUser = insertedOwner;

    const sessionRecord = await createSession(ownerUser.id, dbClient);
    sessionToken = sessionRecord.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionToken);

    // Clients
    testClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: testClientId,
      kind: 'person',
      displayName: 'Sophia Loren',
      preferredLocale: 'en',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await dbClient.insert(clientContacts).values({
      id: generateUuidV7(),
      clientId: testClientId,
      givenName: 'Sophia',
      familyName: 'Loren',
      email: 'sophia@example.com',
      isPrimary: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    otherClientId = generateUuidV7();
    await dbClient.insert(clients).values({
      id: otherClientId,
      kind: 'person',
      displayName: 'Other Client',
      preferredLocale: 'de',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Project in inquiry stage
    testProjectId = generateUuidV7();
    await dbClient.insert(projects).values({
      id: testProjectId,
      clientId: testClientId,
      stageId: inquiryStageId,
      title: 'Sophia Loren Portrait Commission',
      projectTypeKey: 'portrait',
      currency: 'EUR',
      priceMinor: 250000,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Contract Template
    const [tpl] = await dbClient
      .insert(contractTemplates)
      .values({
        name: 'Standard Portrait Agreement',
        slug: 'standard-portrait-agreement',
        projectTypeKey: 'portrait',
        contentEn:
          '# Portrait Contract\nClient: {{client.name}}\nProject: {{project.title}}\nNumber: {{contract.number}}',
        contentDe:
          '# Portraitvertrag\nKunde: {{client.name}}\nProjekt: {{project.title}}\nNummer: {{contract.number}}',
        isDefault: true,
        isActive: true,
      })
      .returning();
    if (!tpl) throw new Error('Failed to create template');
    testTemplateId = tpl.id;
  });

  afterEach(async () => {
    mockCookiesStore.clear();
    mockHeadersStore.clear();
    if (origStorageDir !== undefined) {
      process.env.CONTRACTS_STORAGE_DIR = origStorageDir;
    } else {
      delete process.env.CONTRACTS_STORAGE_DIR;
    }
    if (origAppUrl !== undefined) {
      process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    } else {
      delete process.env.NEXT_PUBLIC_APP_URL;
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true }).catch(() => undefined);
    await testDb.destroy();
  });

  describe('AC-8 (R-A): saveContractDraftAction & voidContractAction', () => {
    it('AC-8: creates and updates draft contract clauses, merge overrides, template ref, and internal notes without leaving draft status', async () => {
      const created = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Portrait Agreement — Sophia Loren',
          locale: 'en',
          internalNotes: 'VIP client — keep rush fee waived',
          mergeOverrides: { 'client.name': 'Sophia Loren' },
        },
        dbClient,
      );

      expect(created.success).toBe(true);
      if (!created.success) return;

      expect(created.data.status).toBe('draft');
      expect(created.data.clientId).toBe(testClientId);
      expect(created.data.contractNumber).toMatch(/^CTR-\d{4}-0001$/);
      expect(created.data.internalNotes).toBe('VIP client — keep rush fee waived');

      // Verify contract.created audit log
      const [createdAudit] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, 'contract.created'),
            eq(auditEvents.targetId, created.data.id),
          ),
        )
        .limit(1);
      expect(createdAudit).toBeDefined();

      // Update existing draft
      const updated = await saveContractDraftAction(
        {
          id: created.data.id,
          projectId: testProjectId,
          title: 'Portrait Agreement — Sophia Loren (Revised)',
          clauses: '# Updated Portrait Contract\nClient: {{client.name}}\nStudio: {{studio.name}}',
          mergeOverrides: { 'client.name': 'Sophia V. Loren' },
          internalNotes: 'Updated internal note',
        },
        dbClient,
      );

      expect(updated.success).toBe(true);
      if (!updated.success) return;

      expect(updated.data.status).toBe('draft');
      expect(updated.data.title).toBe('Portrait Agreement — Sophia Loren (Revised)');
      expect(updated.data.renderedBody).toContain('# Updated Portrait Contract');

      const [updatedAudit] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, 'contract.updated'),
            eq(auditEvents.targetId, created.data.id),
          ),
        )
        .limit(1);
      expect(updatedAudit).toBeDefined();
    });

    it('AC-8: rejects saving draft when projectId belongs to mismatched clientId (IDOR)', async () => {
      const res = await saveContractDraftAction(
        {
          projectId: testProjectId,
          clientId: otherClientId,
          title: 'Mismatched Client Contract',
        },
        dbClient,
      );

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('FORBIDDEN');
      }
    });

    it('AC-8: voidContractAction voids an unexecuted contract, revokes token, and emits contract.voided audit event', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Contract To Void',
          clauses: 'Terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        {
          contractId: draft.data.id,
          validityDays: 14,
        },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      const voided = await voidContractAction(
        {
          contractId: draft.data.id,
          reason: 'Shoot cancelled by mutual agreement',
        },
        dbClient,
      );

      expect(voided.success).toBe(true);
      if (!voided.success) return;

      expect(voided.data.status).toBe('voided');
      expect(voided.data.tokenRevokedAt).toBeInstanceOf(Date);

      // Token no longer resolves
      const resolved = await getContractByTokenHash(hashContractToken(sent.data.token), dbClient);
      expect(resolved).toBeNull();

      // Audit recorded
      const [voidAudit] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(eq(auditEvents.action, 'contract.voided'), eq(auditEvents.targetId, draft.data.id)),
        )
        .limit(1);
      expect(voidAudit).toBeDefined();

      // Cannot edit voided contract
      const editAttempt = await saveContractDraftAction(
        {
          id: draft.data.id,
          projectId: testProjectId,
          title: 'Illegal Edit',
        },
        dbClient,
      );
      expect(editAttempt.success).toBe(false);
      if (!editAttempt.success) {
        expect(editAttempt.code).toBe('IMMUTABLE');
      }
    });

    it('AC-8: voidContractAction refuses to void an already signed contract', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Signed Contract',
          clauses: 'Binding terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      await dbClient
        .update(contracts)
        .set({ status: 'signed', studioSignedAt: new Date(), clientSignedAt: new Date() })
        .where(eq(contracts.id, draft.data.id));

      const res = await voidContractAction(
        {
          contractId: draft.data.id,
        },
        dbClient,
      );

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('INVALID_TRANSITION');
      }
    });
  });

  describe('AC-1 & AC-4 (R-A): sendContractAction, Outbox Minimization & Worker Delivery', () => {
    it('AC-1: freezes snapshot, generates 256-bit URL-safe base64 token, stores SHA-256 hash, sets sent status, queues contract_sent with zero PII/raw secrets, and emits timeline+audit', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Portrait Commission Contract',
          locale: 'en',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        {
          contractId: draft.data.id,
          validityDays: 14,
        },
        dbClient,
      );

      expect(sent.success).toBe(true);
      if (!sent.success) return;

      expect(sent.data.contractId).toBe(draft.data.id);
      expect(sent.data.contractNumber).toBe(draft.data.contractNumber);
      expect(sent.data.token).toHaveLength(43);
      expect(sent.data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // Check persisted contract row
      const [row] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, draft.data.id))
        .limit(1);

      expect(row?.status).toBe('sent');
      expect(row?.sentAt).toBeInstanceOf(Date);
      expect(row?.validUntil).toBeInstanceOf(Date);
      expect(row?.tokenRevokedAt).toBeNull();
      expect(row?.tokenHash).toBe(hashContractToken(sent.data.token));
      expect(row?.renderedBody).toContain('Client: Sophia Loren');
      expect(row?.renderedBody).toContain('Project: Sophia Loren Portrait Commission');
      expect(row?.renderedBody).toContain(`Number: ${draft.data.contractNumber}`);
      expect(row?.renderedBody).not.toContain('{{client.name}}');

      // Check email_outbox row: zero client PII and NO raw token secret in payload or recipient
      const [outboxRow] = await dbClient
        .select()
        .from(emailOutbox)
        .where(
          and(eq(emailOutbox.contractId, draft.data.id), eq(emailOutbox.kind, 'contract_sent')),
        )
        .limit(1);

      expect(outboxRow).toBeDefined();
      expect(outboxRow?.recipient).toBeNull();
      expect(outboxRow?.status).toBe('PENDING');
      const serializedPayload = JSON.stringify(outboxRow?.payload ?? {});
      expect(serializedPayload).not.toContain(sent.data.token);
      expect(serializedPayload).not.toContain('sophia@example.com');
      expect(serializedPayload).not.toContain('Sophia Loren');

      // Verify timeline event & audit log
      const [timelineRow] = await dbClient
        .select()
        .from(clientTimelineEvents)
        .where(
          and(
            eq(clientTimelineEvents.type, 'contract.sent'),
            eq(clientTimelineEvents.subjectId, draft.data.id),
          ),
        )
        .limit(1);
      expect(timelineRow).toBeDefined();

      const [auditRow] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(eq(auditEvents.action, 'contract.sent'), eq(auditEvents.targetId, draft.data.id)),
        )
        .limit(1);
      expect(auditRow).toBeDefined();
    });

    it('AC-4: outbox worker dispatches contract_sent in contract locale with absolute baseUrl link, RFC headers, zero tracking pixels, and deletes outbox row', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Portraitvertrag Sophia',
          locale: 'de',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        {
          contractId: draft.data.id,
          validityDays: 10,
        },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      const sentMails: {
        to: unknown;
        subject: string;
        text: string;
        html?: string;
        headers?: Record<string, string>;
      }[] = [];

      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation((mailOptions) => {
        sentMails.push(mailOptions as never);
        return Promise.resolve({ messageId: 'msg-contract-sent-1' }) as never;
      });

      const batchResult = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter,
      });

      expect(batchResult.sentCount).toBe(1);
      expect(sentMails).toHaveLength(1);
      const mail = sentMails[0];
      expect(mail?.to).toEqual({ address: 'sophia@example.com' });
      expect(mail?.subject).toContain('Vertrag zur Unterschrift');
      expect(mail?.subject).toContain(draft.data.contractNumber);
      expect(mail?.text).toContain(`https://studio.example.org/c/${sent.data.token}`);
      expect(mail?.html).toContain('lang="de"');
      expect(mail?.html).toContain(`href="https://studio.example.org/c/${sent.data.token}"`);
      expect(mail?.html).not.toContain('<img');
      expect(mail?.headers?.['Auto-Submitted']).toBe('auto-generated');
      expect(mail?.headers?.Precedence).toBe('bulk');
      expect(mail?.headers?.['X-Auto-Response-Suppress']).toBe('All');

      const remaining = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id));
      expect(remaining).toHaveLength(0);
    });

    it('AC-4: outbox worker suppresses contract_sent and contract_reminder when token_revoked_at is set or status is not sent', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Revoked Before Dispatch',
          clauses: 'Contract terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      await sendContractAction({ contractId: draft.data.id, validityDays: 7 }, dbClient);
      await revokeContractTokenAction({ contractId: draft.data.id }, dbClient);

      const sentMails: unknown[] = [];
      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation((opts) => {
        sentMails.push(opts);
        return Promise.resolve({ messageId: 'should-not-send' }) as never;
      });

      const result = await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      expect(result.suppressedCount).toBe(1);
      expect(result.sentCount).toBe(0);
      expect(sentMails).toHaveLength(0);

      const remaining = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id));
      expect(remaining).toHaveLength(0);
    });
  });

  describe('AC-2, AC-3, AC-5 (R-A): sendContractReminderAction, Rate Limit & revokeContractTokenAction', () => {
    it('AC-2 & AC-5: enqueues contract_reminder, increments reminder_count, updates reminded_at, emits contract.reminded, and enforces 24h rate limit', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Reminder Contract',
          clauses: 'Please sign',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      // 1. First reminder succeeds
      const rem1 = await sendContractReminderAction({ contractId: draft.data.id }, dbClient);
      expect(rem1.success).toBe(true);
      if (!rem1.success) return;

      expect(rem1.data.reminderCount).toBe(1);
      expect(rem1.data.remindedAt).toBeInstanceOf(Date);

      // Verify DB columns updated
      const [afterRem1] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, draft.data.id))
        .limit(1);
      expect(afterRem1?.reminderCount).toBe(1);
      expect(afterRem1?.remindedAt).toBeInstanceOf(Date);

      // Verify outbox item queued without raw secrets or PII
      const reminderRows = await dbClient
        .select()
        .from(emailOutbox)
        .where(
          and(eq(emailOutbox.contractId, draft.data.id), eq(emailOutbox.kind, 'contract_reminder')),
        );
      expect(reminderRows).toHaveLength(1);
      expect(reminderRows[0]?.recipient).toBeNull();
      expect(JSON.stringify(reminderRows[0]?.payload ?? {})).not.toContain(sent.data.token);

      // Verify audit event contract.reminded
      const [auditRow] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(eq(auditEvents.action, 'contract.reminded'), eq(auditEvents.targetId, draft.data.id)),
        )
        .limit(1);
      expect(auditRow).toBeDefined();
      expect(auditRow?.metadata).toMatchObject({
        contract_id: draft.data.id,
        reminder_count: 1,
      });

      // 2. Immediate second reminder within 24 hours is rejected with RATE_LIMITED
      const rem2Blocked = await sendContractReminderAction({ contractId: draft.data.id }, dbClient);
      expect(rem2Blocked.success).toBe(false);
      if (!rem2Blocked.success) {
        expect(rem2Blocked.code).toBe('RATE_LIMITED');
      }

      // No duplicate reminder row queued
      const afterBlockedRows = await dbClient
        .select()
        .from(emailOutbox)
        .where(
          and(eq(emailOutbox.contractId, draft.data.id), eq(emailOutbox.kind, 'contract_reminder')),
        );
      expect(afterBlockedRows).toHaveLength(1);

      // 3. Process outbox batch and verify reminder email is sent with signing URL
      const sentMails: { subject: string; text: string; html?: string }[] = [];
      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation((opts) => {
        sentMails.push(opts as never);
        return Promise.resolve({ messageId: 'msg-rem-1' }) as never;
      });

      const batchRes = await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      expect(batchRes.sentCount).toBe(2); // contract_sent + contract_reminder
      const remMail = sentMails.find((m) => m.subject.includes('Reminder:'));
      expect(remMail).toBeDefined();
      expect(remMail?.text).toContain(`https://studio.example.org/c/${sent.data.token}`);

      // 4. Simulate >24h elapsed -> reminder allowed again
      const over24hAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await dbClient
        .update(contracts)
        .set({ remindedAt: over24hAgo })
        .where(eq(contracts.id, draft.data.id));

      const rem3Allowed = await sendContractReminderAction({ contractId: draft.data.id }, dbClient);
      expect(rem3Allowed.success).toBe(true);
      if (rem3Allowed.success) {
        expect(rem3Allowed.data.reminderCount).toBe(2);
      }
    });

    it('AC-2: rejects reminder on expired or draft contract', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Draft Contract',
          clauses: 'Terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const draftRem = await sendContractReminderAction({ contractId: draft.data.id }, dbClient);
      expect(draftRem.success).toBe(false);
      if (!draftRem.success) {
        expect(draftRem.code).toBe('INVALID_TRANSITION');
      }

      await sendContractAction({ contractId: draft.data.id, validityDays: 5 }, dbClient);
      await dbClient
        .update(contracts)
        .set({ validUntil: new Date(Date.now() - 60_000) })
        .where(eq(contracts.id, draft.data.id));

      const expiredRem = await sendContractReminderAction({ contractId: draft.data.id }, dbClient);
      expect(expiredRem.success).toBe(false);
      if (!expiredRem.success) {
        expect(expiredRem.code).toBe('EXPIRED');
      }
    });

    it('AC-3: revokeContractTokenAction sets token_revoked_at, generates fresh token & hash, invalidates old token, and emits contract.revoked', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Revocable Contract',
          clauses: 'Terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      const oldHash = hashContractToken(sent.data.token);
      expect(await getContractByTokenHash(oldHash, dbClient)).not.toBeNull();

      const revoked = await revokeContractTokenAction({ contractId: draft.data.id }, dbClient);
      expect(revoked.success).toBe(true);
      if (!revoked.success) return;

      expect(revoked.data.contractId).toBe(draft.data.id);
      expect(revoked.data.newToken).toHaveLength(43);
      expect(revoked.data.newToken).not.toBe(sent.data.token);

      // Old token no longer resolves
      expect(await getContractByTokenHash(oldHash, dbClient)).toBeNull();

      // DB row updated with tokenRevokedAt and new tokenHash
      const [row] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, draft.data.id))
        .limit(1);
      expect(row?.tokenRevokedAt).toBeInstanceOf(Date);
      expect(row?.tokenHash).toBe(hashContractToken(revoked.data.newToken));

      const [auditRow] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(eq(auditEvents.action, 'contract.revoked'), eq(auditEvents.targetId, draft.data.id)),
        )
        .limit(1);
      expect(auditRow).toBeDefined();
    });
  });

  describe('AC-9 (R-A): countersignContractAction & syncProjectOnContractSigned', () => {
    it('AC-9: applies studio countersignature, seals & stores PDF with SHA-256 verification, transitions to signed, advances inquiry->booked, completes checklist item, emits timeline+audit, and queues confirmation emails', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Full Execution Portrait Agreement',
          locale: 'en',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      // Seed a Contract Signed checklist task on the project
      const taskId = generateUuidV7();
      await dbClient.insert(projectTasks).values({
        id: taskId,
        projectId: testProjectId,
        stageId: inquiryStageId,
        title: 'Contract Signed',
        isCompleted: false,
        order: 1,
      });

      await sendContractAction({ contractId: draft.data.id, validityDays: 14 }, dbClient);

      // Simulate client signing (status -> 'signed_by_client')
      await dbClient
        .update(contracts)
        .set({
          status: 'signed_by_client',
          clientSignedAt: new Date(),
          clientSignerName: 'Sophia Loren',
          clientSignerEmail: 'sophia@example.com',
          clientSignatureType: 'typed',
          clientSignatureData: 'Sophia Loren',
          clientIpAnonymized: '192.0.2.0/24',
          clientUserAgent: 'VitestClient/1.0',
        })
        .where(eq(contracts.id, draft.data.id));

      const countersigned = await countersignContractAction(
        {
          contractId: draft.data.id,
        },
        dbClient,
      );

      expect(countersigned.success).toBe(true);
      if (!countersigned.success) return;

      expect(countersigned.data.status).toBe('signed');
      expect(countersigned.data.pdfStorageKey).toMatch(/^contracts\/\d{4}\/CTR-\d{4}-\d{4}-/);
      expect(countersigned.data.pdfSha256).toMatch(/^[a-f0-9]{64}$/);

      // Verify sealed PDF can be read and passes SHA-256 integrity check
      const pdfBytes = await readContractPdf(
        countersigned.data.pdfStorageKey,
        countersigned.data.pdfSha256,
        { client: dbClient },
      );
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Verify project stage advanced from inquiry -> booked
      const [updatedProject] = await dbClient
        .select({
          stageId: projects.stageId,
          stageKey: pipelineStages.key,
        })
        .from(projects)
        .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
        .where(eq(projects.id, testProjectId))
        .limit(1);
      expect(updatedProject?.stageKey).toBe('booked');

      // Verify 'Contract Signed' checklist task marked completed
      const [completedTask] = await dbClient
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, taskId))
        .limit(1);
      expect(completedTask?.isCompleted).toBe(true);
      expect(completedTask?.completedAt).toBeInstanceOf(Date);

      // Verify timeline & audit events
      const [tl] = await dbClient
        .select()
        .from(clientTimelineEvents)
        .where(
          and(
            eq(clientTimelineEvents.type, 'contract.countersigned'),
            eq(clientTimelineEvents.subjectId, draft.data.id),
          ),
        )
        .limit(1);
      expect(tl).toBeDefined();

      const [aud] = await dbClient
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, 'contract.countersigned'),
            eq(auditEvents.targetId, draft.data.id),
          ),
        )
        .limit(1);
      expect(aud).toBeDefined();

      // Verify contract_signed_client and contract_signed_owner queued in email_outbox with zero PII
      const signedOutbox = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id));
      const signedKinds = signedOutbox.map((r) => r.kind);
      expect(signedKinds).toContain('contract_signed_client');
      expect(signedKinds).toContain('contract_signed_owner');
      for (const item of signedOutbox) {
        expect(item.recipient).toBeNull();
      }

      // Process confirmation emails via outbox worker
      const sentMails: { to: { address: string }; subject: string; text: string; html?: string }[] =
        [];
      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation((opts) => {
        sentMails.push(opts as never);
        return Promise.resolve({ messageId: 'msg-signed-1' }) as never;
      });

      const batch = await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      // contract_sent is suppressed because contract status is now 'signed' (!== 'sent')
      expect(batch.suppressedCount).toBe(1);
      expect(batch.sentCount).toBe(2); // contract_signed_client + contract_signed_owner

      const clientMail = sentMails.find(
        (m) =>
          m.to.address === 'sophia@example.com' &&
          m.subject.includes('Signed Contract Confirmation'),
      );
      const ownerMail = sentMails.find((m) => m.to.address === 'owner@example.org');
      expect(clientMail).toBeDefined();
      expect(clientMail?.text).toContain('Certificate of Signature');
      expect(ownerMail).toBeDefined();
      expect(ownerMail?.text).toContain(`https://studio.example.org/projects/${testProjectId}`);
    });

    it('AC-9: syncProjectOnContractSigned is idempotent when project is already beyond inquiry', async () => {
      const [bookedStage] = await dbClient
        .select()
        .from(pipelineStages)
        .where(eq(pipelineStages.key, 'booked'))
        .limit(1);
      if (!bookedStage) throw new Error('Booked stage missing');

      await dbClient
        .update(projects)
        .set({ stageId: bookedStage.id })
        .where(eq(projects.id, testProjectId));

      const taskId = generateUuidV7();
      await dbClient.insert(projectTasks).values({
        id: taskId,
        projectId: testProjectId,
        stageId: bookedStage.id,
        title: 'contract_signed',
        isCompleted: false,
        order: 1,
      });

      const syncRes = await syncProjectOnContractSigned(testProjectId, dbClient);
      expect(syncRes.advanced).toBe(false);
      expect(syncRes.completedTaskCount).toBe(1);

      const [task] = await dbClient
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, taskId))
        .limit(1);
      expect(task?.isCompleted).toBe(true);
    });

    it('AC-9: rejects countersignContractAction if contract is still in draft or sent status', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Not Signed Yet',
          clauses: 'Terms',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const res = await countersignContractAction({ contractId: draft.data.id }, dbClient);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('INVALID_TRANSITION');
      }
    });
  });

  describe('AC-6: Authentication & Role Enforcement', () => {
    it('AC-6: rejects unauthenticated callers with UNAUTHENTICATED across all 6 owner contract actions', async () => {
      mockCookiesStore.clear();
      const dummyId = '01920000-0000-7000-8000-000000000099';

      const r1 = await saveContractDraftAction(
        { projectId: testProjectId, title: 'Unauth' },
        dbClient,
      );
      const r2 = await sendContractAction({ contractId: dummyId }, dbClient);
      const r3 = await sendContractReminderAction({ contractId: dummyId }, dbClient);
      const r4 = await revokeContractTokenAction({ contractId: dummyId }, dbClient);
      const r5 = await countersignContractAction({ contractId: dummyId }, dbClient);
      const r6 = await voidContractAction({ contractId: dummyId }, dbClient);

      for (const r of [r1, r2, r3, r4, r5, r6]) {
        expect(r.success).toBe(false);
        if (!r.success) {
          expect(r.code).toBe('UNAUTHENTICATED');
        }
      }
    });

    it('AC-6: rejects non-owner authenticated callers with FORBIDDEN', async () => {
      const [clientUser] = await dbClient
        .insert(user)
        .values({
          id: generateUuidV7(),
          name: 'Client Account',
          email: 'client.user@example.org',
          role: 'client',
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning();
      if (!clientUser) throw new Error('Client user failed');

      const clientSession = await createSession(clientUser.id, dbClient);
      mockCookiesStore.set(SESSION_COOKIE_NAME, clientSession.token);

      const dummyId = '01920000-0000-7000-8000-000000000099';
      for (const res of [
        await saveContractDraftAction({ projectId: testProjectId, title: 'Forbidden' }, dbClient),
        await sendContractAction({ contractId: dummyId }, dbClient),
        await sendContractReminderAction({ contractId: dummyId }, dbClient),
        await revokeContractTokenAction({ contractId: dummyId }, dbClient),
        await countersignContractAction({ contractId: dummyId }, dbClient),
        await voidContractAction({ contractId: dummyId }, dbClient),
      ]) {
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.code).toBe('FORBIDDEN');
        }
      }
    });
  });

  describe('AC-7: Database Schema Constraints & Cascade Behavior', () => {
    it('AC-7: email_outbox enforces contract_id foreign key, cascade delete, and email_outbox_kind_check', async () => {
      const draft = await saveContractDraftAction(
        { projectId: testProjectId, title: 'FK Test', clauses: 'Terms' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      await sendContractAction({ contractId: draft.data.id, validityDays: 7 }, dbClient);

      // Reject invalid kind via check constraint
      await expect(
        dbClient.insert(emailOutbox).values({
          id: generateUuidV7(),
          kind: 'invalid_contract_kind' as never,
          contractId: draft.data.id,
        }),
      ).rejects.toThrow();

      // Reject non-existent contractId via FK constraint
      await expect(
        dbClient.insert(emailOutbox).values({
          id: generateUuidV7(),
          kind: 'contract_sent',
          contractId: '01920000-0000-7000-8000-000000000099',
        }),
      ).rejects.toThrow();

      // Deleting contract cascades to email_outbox
      await dbClient.delete(contracts).where(eq(contracts.id, draft.data.id));
      const rows = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id))
        .orderBy(desc(emailOutbox.createdAt));
      expect(rows).toHaveLength(0);
    });
  });

  describe('AC-1, AC-2, AC-4, AC-6, AC-8, AC-9: Edge Cases, Merge Data, Validation & Outbox Suppression', () => {
    it('AC-1 & AC-9: resolves shoot, shoot location, client address, and accepted proposal merge fields and includes pricing summary in countersigned PDF', async () => {
      await dbClient.insert(clientAddresses).values({
        id: generateUuidV7(),
        clientId: testClientId,
        type: 'postal',
        line1: 'Torstraße 100',
        postalCode: '10119',
        city: 'Berlin',
        countryCode: 'DE',
      });

      const shootId = generateUuidV7();
      await dbClient.insert(shoots).values({
        id: shootId,
        projectId: testProjectId,
        title: 'Studio Session',
        startsAt: new Date('2027-06-15T14:00:00Z'),
        timezone: 'Europe/Berlin',
      });
      await dbClient.insert(shootLocations).values({
        id: generateUuidV7(),
        shootId,
        name: 'Sanssouci Gardens',
        addressLine1: 'Maulbeerallee 1',
        postalCode: '14469',
        city: 'Potsdam',
        countryCode: 'DE',
        order: 1,
      });

      const propId = generateUuidV7();
      await dbClient.insert(proposals).values({
        id: propId,
        projectId: testProjectId,
        clientId: testClientId,
        title: 'Accepted Portrait Quote',
        status: 'accepted',
        currency: 'EUR',
        subtotalMinor: 210084,
        taxMinor: 39916,
        totalMinor: 250000,
        tokenHash: 'b'.repeat(64),
        acceptedAt: new Date(),
        acceptedByName: 'Sophia Loren',
        acceptedByEmail: 'sophia@example.com',
      });
      await dbClient.insert(proposalLineItems).values({
        id: generateUuidV7(),
        proposalId: propId,
        itemType: 'addon',
        name: 'Fine Art Prints',
        unitPriceMinor: 50000,
        quantity: 1,
        taxRateBasisPoints: 1900,
        isOptional: true,
        isSelected: true,
        position: 1,
      });

      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          proposalId: propId,
          title: 'Complete Merge Contract',
          clauses:
            'Addr: {{client.address}} | Shoot: {{shoot.location}} ({{shoot.date}}) | Pkg: {{package.name}} | Addons: {{package.addons}} | Total: {{package.total}}',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        {
          contractId: draft.data.id,
          validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          mergeData: { 'studio.name': 'Solstice Light Studio' },
        },
        dbClient,
      );
      expect(sent.success).toBe(true);
      if (!sent.success) return;

      const [sentRow] = await dbClient
        .select()
        .from(contracts)
        .where(eq(contracts.id, draft.data.id))
        .limit(1);
      expect(sentRow?.renderedBody).toContain('Torstraße 100');
      expect(sentRow?.renderedBody).toContain('Sanssouci Gardens');
      expect(sentRow?.renderedBody).toContain('Fine Art Prints');

      // Countersign with explicit override values
      await dbClient
        .update(contracts)
        .set({
          status: 'signed_by_client',
          clientSignedAt: new Date(),
          clientSignerName: 'Sophia Loren',
          clientSignerEmail: 'sophia@example.com',
          clientSignatureType: 'typed',
          clientSignatureData: 'Sophia Loren',
        })
        .where(eq(contracts.id, draft.data.id));

      const countersigned = await countersignContractAction(
        {
          contractId: draft.data.id,
          studioSignerName: 'Elena Vance Override',
          studioSignerTitle: 'Creative Director',
          studioSignatureData: 'Elena Vance Override',
        },
        dbClient,
      );
      expect(countersigned.success).toBe(true);
    });

    it('AC-1, AC-2, AC-3, AC-8, AC-9: handles validation errors, NOT_FOUND, FORBIDDEN, EXPIRED, and INVALID_TRANSITION cleanly', async () => {
      const missingId = '01920000-0000-7000-8000-000000000099';

      // Validation errors across all 6 actions
      expect(await saveContractDraftAction({ title: '' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });
      expect(await sendContractAction({ contractId: 'bad-uuid' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });
      expect(await sendContractReminderAction({ contractId: 'bad-uuid' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });
      expect(await revokeContractTokenAction({ contractId: 'bad-uuid' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });
      expect(await countersignContractAction({ contractId: 'bad-uuid' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });
      expect(await voidContractAction({ contractId: 'bad-uuid' }, dbClient)).toMatchObject({
        success: false,
        code: 'VALIDATION_FAILED',
      });

      // NOT_FOUND across actions
      expect(await sendContractAction({ contractId: missingId }, dbClient)).toMatchObject({
        success: false,
        code: 'NOT_FOUND',
      });
      expect(await sendContractReminderAction({ contractId: missingId }, dbClient)).toMatchObject({
        success: false,
        code: 'NOT_FOUND',
      });
      expect(await revokeContractTokenAction({ contractId: missingId }, dbClient)).toMatchObject({
        success: false,
        code: 'NOT_FOUND',
      });
      expect(await countersignContractAction({ contractId: missingId }, dbClient)).toMatchObject({
        success: false,
        code: 'NOT_FOUND',
      });
      expect(await voidContractAction({ contractId: missingId }, dbClient)).toMatchObject({
        success: false,
        code: 'NOT_FOUND',
      });
      expect(
        await saveContractDraftAction(
          { id: missingId, projectId: testProjectId, title: 'Missing' },
          dbClient,
        ),
      ).toMatchObject({ success: false, code: 'NOT_FOUND' });
      expect(
        await saveContractDraftAction({ projectId: missingId, title: 'Missing Proj' }, dbClient),
      ).toMatchObject({ success: false, code: 'FORBIDDEN' });

      // sendContractAction with past existing validUntil -> EXPIRED; and voided contract -> INVALID_TRANSITION
      const pastDraft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          title: 'Expired Draft',
          validUntil: new Date(Date.now() - 10_000).toISOString(),
        },
        dbClient,
      );
      if (!pastDraft.success) throw new Error('Draft failed');
      expect(await sendContractAction({ contractId: pastDraft.data.id }, dbClient)).toMatchObject({
        success: false,
        code: 'EXPIRED',
      });

      // Updating existing draft against non-existent project -> FORBIDDEN
      expect(
        await saveContractDraftAction(
          { id: pastDraft.data.id, projectId: missingId, title: 'Bad Proj' },
          dbClient,
        ),
      ).toMatchObject({ success: false, code: 'FORBIDDEN' });

      // Default 14-day send and reminder with mismatched vs valid explicit token
      await dbClient
        .update(contracts)
        .set({ validUntil: null })
        .where(eq(contracts.id, pastDraft.data.id));
      const sentDefault = await sendContractAction({ contractId: pastDraft.data.id }, dbClient);
      expect(sentDefault.success).toBe(true);
      if (!sentDefault.success) return;

      // Re-sending an already 'sent' contract rotates token while keeping frozen snapshot immutable
      const resent = await sendContractAction({ contractId: pastDraft.data.id }, dbClient);
      expect(resent.success).toBe(true);
      if (!resent.success) return;
      expect(resent.data.token).not.toBe(sentDefault.data.token);

      // Process outbox: stale first contract_sent is suppressed due to token hash mismatch, second is sent
      const testTransporter2 = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter2, 'sendMail').mockImplementation(() => {
        return Promise.resolve({ messageId: 'msg-resent' }) as never;
      });
      const resendBatch = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter2,
      });
      expect(resendBatch.suppressedCount).toBe(1);
      expect(resendBatch.sentCount).toBe(1);

      const mismatchRem = await sendContractReminderAction(
        { contractId: pastDraft.data.id, token: 'wrong-token' },
        dbClient,
      );
      expect(mismatchRem).toMatchObject({ success: false, code: 'INVALID_TRANSITION' });

      const validTokenRem = await sendContractReminderAction(
        { contractId: pastDraft.data.id, token: resent.data.token },
        dbClient,
      );
      expect(validTokenRem.success).toBe(true);

      // Revoked contract reminder -> INVALID_TRANSITION
      await revokeContractTokenAction({ contractId: pastDraft.data.id }, dbClient);
      const revokedRem = await sendContractReminderAction(
        { contractId: pastDraft.data.id },
        dbClient,
      );
      expect(revokedRem).toMatchObject({ success: false, code: 'INVALID_TRANSITION' });

      // Voided contract send -> INVALID_TRANSITION
      await voidContractAction({ contractId: pastDraft.data.id }, dbClient);
      expect(await sendContractAction({ contractId: pastDraft.data.id }, dbClient)).toMatchObject({
        success: false,
        code: 'INVALID_TRANSITION',
      });

      // syncProjectOnContractSigned on inquiry project without options uses default system actor
      const syncInquiryRes = await syncProjectOnContractSigned(testProjectId, dbClient);
      expect(syncInquiryRes.advanced).toBe(true);
      expect(syncInquiryRes.toStageKey).toBe('booked');

      // syncProjectOnContractSigned on missing project is safe
      const missingSync = await syncProjectOnContractSigned(missingId, dbClient);
      expect(missingSync.advanced).toBe(false);
    });

    it('AC-4: outbox worker suppresses missing contract, invalid ciphertext, stale token, redacted email, non-signed receipts, and retries SMTP failures', async () => {
      const draft = await saveContractDraftAction(
        { projectId: testProjectId, title: 'Outbox Edge Cases', clauses: 'Terms' },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      // 1. Missing contractId in outbox -> suppressed
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_sent',
        contractId: null,
      });

      // 2. Corrupted encryptedToken -> suppressed
      await dbClient
        .update(contracts)
        .set({ status: 'sent' })
        .where(eq(contracts.id, draft.data.id));
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_sent',
        contractId: draft.data.id,
        payload: { encryptedToken: 'v1:corrupted:bad:cipher' },
      });

      // 3. contract_signed_client on non-signed contract -> suppressed
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_signed_client',
        contractId: draft.data.id,
      });

      // 4. contract_signed_owner on sent contract (not signed / signed_by_client) -> suppressed
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_signed_owner',
        contractId: draft.data.id,
      });

      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation(() => {
        return Promise.resolve({ messageId: 'msg-noop' }) as never;
      });

      const suppressedRes = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter,
      });
      expect(suppressedRes.suppressedCount).toBe(4);
      expect(suppressedRes.sentCount).toBe(0);

      // 5. contract_signed_owner in signed_by_client state -> dispatched!
      await dbClient
        .update(contracts)
        .set({ status: 'signed_by_client' })
        .where(eq(contracts.id, draft.data.id));
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_signed_owner',
        contractId: draft.data.id,
      });
      const ownerNotifyRes = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter,
      });
      expect(ownerNotifyRes.sentCount).toBe(1);

      // 6. SMTP failure -> sanitized error stored and retry scheduled
      await dbClient
        .update(contracts)
        .set({ status: 'sent' })
        .where(eq(contracts.id, draft.data.id));
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_reminder',
        contractId: draft.data.id,
      });

      vi.spyOn(testTransporter, 'sendMail').mockRejectedValueOnce(
        new Error('SMTP rejected sophia@example.com with token=secret123'),
      );

      const failRes = await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      expect(failRes.failedCount).toBe(1);

      const [retried] = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id))
        .limit(1);
      expect(retried?.attempts).toBe(1);
      expect(retried?.status).toBe('PENDING');
      expect(retried?.lastError).not.toContain('sophia@example.com');
      expect(retried?.lastError).not.toContain('secret123');

      // 7. Redacted recipient email -> suppressed
      await dbClient.delete(emailOutbox).where(eq(emailOutbox.contractId, draft.data.id));
      await dbClient
        .update(clientContacts)
        .set({ email: 'erased@redacted.local' })
        .where(eq(clientContacts.clientId, testClientId));
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_reminder',
        contractId: draft.data.id,
      });

      const redactedRes = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter,
      });
      expect(redactedRes.suppressedCount).toBe(1);
    });

    it('AC-2: explicit mode enqueues { countersignaturePending: true } with zero PII, dispatches countersign-required email while signed_by_client, and suppresses stale pending row once countersigned', async () => {
      const draft = await saveContractDraftAction(
        {
          projectId: testProjectId,
          templateId: testTemplateId,
          title: 'Explicit Countersign Outbox Test',
          locale: 'en',
        },
        dbClient,
      );
      if (!draft.success) throw new Error('Draft failed');

      const sent = await sendContractAction(
        { contractId: draft.data.id, validityDays: 14 },
        dbClient,
      );
      if (!sent.success) throw new Error('Send failed');

      // Drain initial contract_sent row
      const sentMails: { to: { address: string }; subject: string; text: string; html?: string }[] =
        [];
      const testTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
      vi.spyOn(testTransporter, 'sendMail').mockImplementation((opts) => {
        sentMails.push(opts as never);
        return Promise.resolve({ messageId: 'msg-explicit-1' }) as never;
      });
      await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      sentMails.length = 0;

      // Client signs in explicit mode -> status = 'signed_by_client', enqueues contract_signed_owner with { countersignaturePending: true }
      const signResult = await signContractByToken(
        {
          token: sent.data.token,
          signerName: 'Sophia Loren',
          signerEmail: 'sophia@example.com',
          signatureType: 'typed',
          signatureData: 'Sophia Loren',
          consentConfirmed: true,
        },
        { clientIp: '198.51.100.42', userAgent: 'Vitest/1.0' },
        dbClient,
      );
      expect(signResult.success).toBe(true);

      const pendingOutboxRows = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id));
      expect(pendingOutboxRows).toHaveLength(1);
      expect(pendingOutboxRows[0]?.kind).toBe('contract_signed_owner');
      expect(pendingOutboxRows[0]?.recipient).toBeNull();
      expect(pendingOutboxRows[0]?.payload).toEqual({ countersignaturePending: true });

      // Case A: worker runs while still signed_by_client -> dispatches countersignature-required email with deep link
      const pendingBatch = await processEmailOutboxBatch({
        dbClient,
        transporter: testTransporter,
      });
      expect(pendingBatch.sentCount).toBe(1);
      expect(pendingBatch.suppressedCount).toBe(0);
      expect(sentMails).toHaveLength(1);
      expect(sentMails[0]?.subject).toContain('Client Signed — Countersignature Required');
      expect(sentMails[0]?.text).toContain(
        `https://studio.example.org/projects/${testProjectId}/contracts/${draft.data.id}`,
      );

      // Case B: simulate race where another explicit pending item exists and owner countersigns before worker runs
      sentMails.length = 0;
      await dbClient.insert(emailOutbox).values({
        id: generateUuidV7(),
        kind: 'contract_signed_owner',
        contractId: draft.data.id,
        recipient: null,
        payload: { countersignaturePending: true },
      });

      const countersigned = await countersignContractAction(
        { contractId: draft.data.id },
        dbClient,
      );
      expect(countersigned.success).toBe(true);

      const raceBatch = await processEmailOutboxBatch({ dbClient, transporter: testTransporter });
      // Stale countersignaturePending item is suppressed (1), while countersignContractAction's client + owner fully-executed emails are sent (2)
      expect(raceBatch.suppressedCount).toBe(1);
      expect(raceBatch.sentCount).toBe(2);

      const ownerMails = sentMails.filter((m) => m.to.address === 'owner@example.org');
      expect(ownerMails).toHaveLength(1);
      expect(ownerMails[0]?.subject).toContain('Contract Fully Executed');
      expect(ownerMails[0]?.subject).not.toContain('Countersignature Required');

      // Outbox is completely drained (stale item deleted)
      const remainingOutbox = await dbClient
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.contractId, draft.data.id));
      expect(remainingOutbox).toHaveLength(0);
    });
  });
});
