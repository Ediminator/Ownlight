import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalSessions,
  portalMessages,
  unsubscribeTokens,
} from '@/server/db/schema/portal';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { collectExportData } from '@/server/privacy/export/registry';
import { generateJsonExport } from '@/server/privacy/export/json';
import { generateHtmlExport } from '@/server/privacy/export/html';
import { dsarExportSchema } from '@/server/privacy/export/schema';
import { eraseSubject, planErasure } from '@/server/privacy/erasure/service';
import {
  resetErasureProviders,
  resetErasureHoldProviders,
} from '@/server/privacy/erasure/registry';
import { findActiveClientIds, resetActivityProviders } from '@/server/clients/activity';
import { deleteProject } from '@/server/projects/service';
import { runRetentionSweep } from '@/server/retention/sweep';
import { resetPolicies } from '@/server/retention/policy';
import {
  portalExportProvider,
  portalErasureProvider,
  portalActivityProvider,
} from '@/server/portal/privacy';
import { buildRetention } from '../../scripts/build-retention.mjs';

describe('TASK-0108: Portal DSAR Export, Art. 17 Erasure, Retention & Worker Bundle (AC-2, AC-3, AC-5)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;

  let bookedStageId: string;
  let archivedStageId: string;
  let completedStageId: string;

  const ownerUserId = '01930000-0000-7000-8000-000000000001';

  beforeEach(async () => {
    resetErasureProviders();
    resetErasureHoldProviders();
    resetActivityProviders();
    resetPolicies();

    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;

    await seedDefaultPipelineStages(dbClient);
    await dbClient.insert(studioSettings).values({
      studio_name: 'Ownlight Studio',
      default_locale: 'en',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      mfa_required: false,
    });

    const stages = await dbClient.select().from(pipelineStages);
    const findStage = (cat: string): string => {
      const s = stages.find((st) => st.category === cat);
      if (!s) throw new Error(`Missing pipeline stage category ${cat}`);
      return s.id;
    };
    bookedStageId = findStage('booked');
    archivedStageId = findStage('archived');
    completedStageId = findStage('completed');
  });

  afterEach(async () => {
    resetErasureProviders();
    resetErasureHoldProviders();
    resetActivityProviders();
    resetPolicies();
    await testDb.destroy();
  });

  async function seedClientWithTwoContacts(opts: {
    displayName: string;
    stageId: string;
    lastActivityAt?: Date;
  }) {
    const now = opts.lastActivityAt ?? new Date();
    const [client] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: opts.displayName,
        preferredLocale: 'de',
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!client) throw new Error('Failed to create client');

    const [contactA] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: 'Clara',
        familyName: 'Meyer',
        email: `clara-${client.id}@example.org`,
        emailNormalized: `clara-${client.id}@example.org`,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!contactA) throw new Error('Failed to create contactA');

    const [contactB] = await dbClient
      .insert(clientContacts)
      .values({
        clientId: client.id,
        givenName: 'Lukas',
        familyName: 'Meyer',
        email: `lukas-${client.id}@example.org`,
        emailNormalized: `lukas-${client.id}@example.org`,
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!contactB) throw new Error('Failed to create contactB');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        stageId: opts.stageId,
        title: `${opts.displayName} Wedding`,
        projectTypeKey: 'wedding',
        currency: 'EUR',
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!project) throw new Error('Failed to create project');

    return { client, contactA, contactB, project };
  }

  it('AC-2: DSAR export renders EN/DE client_portal with Art. 15(4) notice, strict contact isolation, and zero secret/IP leaks; Art. 17 erasure deletes all 5 tables', async () => {
    const { client, contactA, contactB, project } = await seedClientWithTwoContacts({
      displayName: 'Clara & Lukas',
      stageId: bookedStageId,
    });

    const now = new Date('2026-11-15T12:00:00.000Z');
    const linkSecretHash = 'a'.repeat(64);
    const linkSecretEnc = 'enc:v1:portal-link-secret-ciphertext';
    const [link] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: project.id,
        clientId: client.id,
        isEnabled: true,
        magicLinkEnabled: true,
        tokenHash: linkSecretHash,
        tokenEncrypted: linkSecretEnc,
        expiresAt: new Date(now.getTime() + 30 * 86_400_000),
        revokedAt: null,
        lastAccessedAt: now,
        lastInvitedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!link) throw new Error('Failed to create portal_link');

    const magicHashA = 'b'.repeat(64);
    const magicEncA = 'enc:v1:magic-secret-A';
    const magicHashB = 'c'.repeat(64);
    const magicEncB = 'enc:v1:magic-secret-B';
    const reqIpA = '198.51.100.0/24';
    const reqIpB = '203.0.113.0/24';

    const [magicA, magicB] = await dbClient
      .insert(portalMagicLinkTokens)
      .values([
        {
          portalLinkId: link.id,
          clientId: client.id,
          contactId: contactA.id,
          tokenHash: magicHashA,
          tokenEncrypted: magicEncA,
          expiresAt: new Date(now.getTime() + 15 * 60_000),
          consumedAt: now,
          requestIpAnonymized: reqIpA,
          createdAt: now,
        },
        {
          portalLinkId: link.id,
          clientId: client.id,
          contactId: contactB.id,
          tokenHash: magicHashB,
          tokenEncrypted: magicEncB,
          expiresAt: new Date(now.getTime() + 15 * 60_000),
          requestIpAnonymized: reqIpB,
          createdAt: now,
        },
      ])
      .returning();
    if (!magicA || !magicB) throw new Error('Failed to create magic link tokens');

    const sessHashA = 'd'.repeat(64);
    const sessHashB = 'e'.repeat(64);
    const [sessA, sessB] = await dbClient
      .insert(portalSessions)
      .values([
        {
          portalLinkId: link.id,
          projectId: project.id,
          clientId: client.id,
          contactId: contactA.id,
          sessionTokenHash: sessHashA,
          expiresAt: new Date(now.getTime() + 7 * 86_400_000),
          maxExpiresAt: new Date(now.getTime() + 30 * 86_400_000),
          lastSeenAt: now,
          createdAt: now,
        },
        {
          portalLinkId: link.id,
          projectId: project.id,
          clientId: client.id,
          contactId: contactB.id,
          sessionTokenHash: sessHashB,
          expiresAt: new Date(now.getTime() + 7 * 86_400_000),
          maxExpiresAt: new Date(now.getTime() + 30 * 86_400_000),
          lastSeenAt: now,
          revokedAt: now,
          createdAt: now,
        },
      ])
      .returning();
    if (!sessA || !sessB) throw new Error('Failed to create portal sessions');

    const senderIpA = '192.0.2.0/24';
    const senderIpB = '198.18.0.0/24';
    const [msgA, msgB, msgOwner] = await dbClient
      .insert(portalMessages)
      .values([
        {
          projectId: project.id,
          clientId: client.id,
          authorRole: 'client',
          contactId: contactA.id,
          body: 'Clara private question about flowers',
          senderIpAnonymized: senderIpA,
          createdAt: now,
        },
        {
          projectId: project.id,
          clientId: client.id,
          authorRole: 'client',
          contactId: contactB.id,
          body: 'Lukas secret surprise message MUST NOT LEAK TO CLARA',
          senderIpAnonymized: senderIpB,
          createdAt: now,
        },
        {
          projectId: project.id,
          clientId: client.id,
          authorRole: 'owner',
          contactId: null,
          body: 'Studio reply visible in client-wide export',
          readByOwnerAt: now,
          readByClientAt: now,
          createdAt: now,
        },
      ])
      .returning();
    if (!msgA || !msgB || !msgOwner) throw new Error('Failed to create portal messages');

    const unsubHashA = 'f'.repeat(64);
    const unsubEncA = 'enc:v1:unsub-secret-A';
    const unsubHashB = '1'.repeat(64);
    const unsubEncB = 'enc:v1:unsub-secret-B';
    const [unsubA, unsubB] = await dbClient
      .insert(unsubscribeTokens)
      .values([
        {
          contactId: contactA.id,
          clientId: client.id,
          tokenHash: unsubHashA,
          tokenEncrypted: unsubEncA,
          lastUsedAt: now,
          createdAt: now,
        },
        {
          contactId: contactB.id,
          clientId: client.id,
          tokenHash: unsubHashB,
          tokenEncrypted: unsubEncB,
          createdAt: now,
        },
      ])
      .returning();
    if (!unsubA || !unsubB) throw new Error('Failed to create unsubscribe tokens');

    // 1. Contact-isolated DSAR export for Contact A
    const collectedContactA = await collectExportData({ contactId: contactA.id }, dbClient);
    expect(collectedContactA).not.toBeNull();
    if (!collectedContactA) throw new Error('Expected export for contactA');

    const portalItemsA = collectedContactA.exportData.categories.client_portal;
    expect(Array.isArray(portalItemsA)).toBe(true);
    expect(portalItemsA).toHaveLength(5); // 1 link + 1 msgA + 1 magicA + 1 sessA + 1 unsubA

    const jsonA = generateJsonExport(collectedContactA.exportData);
    expect(dsarExportSchema.safeParse(JSON.parse(jsonA)).success).toBe(true);

    // Contact A's own data included
    expect(jsonA).toContain('Clara private question about flowers');
    expect(jsonA).toContain('Art. 15(4)');
    expect(jsonA).toContain(magicA.id);
    expect(jsonA).toContain(sessA.id);
    expect(jsonA).toContain(unsubA.id);

    // Strict Contact B isolation (and no owner/unattributed messages)
    expect(jsonA).not.toContain('Lukas secret surprise message');
    expect(jsonA).not.toContain(magicB.id);
    expect(jsonA).not.toContain(sessB.id);
    expect(jsonA).not.toContain(unsubB.id);
    expect(jsonA).not.toContain('Studio reply visible in client-wide export');

    // Zero secret/hash/IP leakage
    const forbiddenSecrets = [
      linkSecretHash,
      linkSecretEnc,
      magicHashA,
      magicEncA,
      magicHashB,
      magicEncB,
      sessHashA,
      sessHashB,
      unsubHashA,
      unsubEncA,
      unsubHashB,
      unsubEncB,
      reqIpA,
      reqIpB,
      senderIpA,
      senderIpB,
    ];
    for (const secret of forbiddenSecrets) {
      expect(jsonA).not.toContain(secret);
    }

    // HTML export in EN and DE
    const htmlEn = generateHtmlExport(collectedContactA.exportData, 'en');
    expect(htmlEn).toContain('Client Portal, Messages &amp; Unsubscribe');
    expect(htmlEn).toContain('Clara private question about flowers');
    expect(htmlEn).toContain('Art. 15(4)');

    const htmlDe = generateHtmlExport(collectedContactA.exportData, 'de');
    expect(htmlDe).toContain('Kundenportal, Nachrichten &amp; Abmeldung');
    expect(htmlDe).toContain('Art. 15 Abs. 4 DSGVO');
    expect(htmlDe).toContain('Absenderrolle');
    expect(htmlDe).toContain('Nachricht');
    expect(htmlDe).toContain('Clara private question about flowers');
    for (const secret of forbiddenSecrets) {
      expect(htmlEn).not.toContain(secret);
      expect(htmlDe).not.toContain(secret);
    }

    // 2. Client-level DSAR export includes all records across the client
    const collectedClient = await collectExportData({ clientId: client.id }, dbClient);
    expect(collectedClient).not.toBeNull();
    const clientItems = collectedClient?.exportData.categories.client_portal;
    // Verify exact count: 1 link + 3 messages + 2 magic + 2 sessions + 2 unsub = 10
    expect(clientItems).toHaveLength(10);

    // 3. Lead subject safe no-op
    expect(
      await portalExportProvider.collect(
        { kind: 'lead', leadId: 'lead-1', lead: {} as never },
        dbClient,
      ),
    ).toEqual([]);
    expect(await portalErasureProvider.plan({ kind: 'lead', leadId: 'lead-1' }, dbClient)).toBe(0);
    expect(await portalErasureProvider.erase({ kind: 'lead', leadId: 'lead-1' }, dbClient)).toBe(0);

    // 4. Active project hold blocks client erasure; completed project allows erasure with zero 10-year hold on portal_messages
    const blocked = await eraseSubject(
      { kind: 'client', clientId: client.id },
      { actor: { actorType: 'owner', actorId: ownerUserId } },
      dbClient,
    );
    expect(blocked.success).toBe(false);
    if (!blocked.success) {
      expect(blocked.code).toBe('ERASURE_BLOCKED');
    }

    // Contact B single-contact erasure isolates and deletes only Contact B's rows
    const contactBPlan = await planErasure(
      { kind: 'contact', clientId: client.id, contactId: contactB.id },
      dbClient,
    );
    expect(contactBPlan?.categoryCounts.client_portal).toBe(4); // msgB + sessB + magicB + unsubB

    const erasedB = await eraseSubject(
      { kind: 'contact', clientId: client.id, contactId: contactB.id },
      { actor: { actorType: 'owner', actorId: ownerUserId } },
      dbClient,
    );
    expect(erasedB.success).toBe(true);
    if (erasedB.success) {
      expect(erasedB.categoryCounts.client_portal).toBe(4);
    }

    // Contact A's records and portal_link remain intact
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.clientId, client.id)),
    ).toHaveLength(1);
    expect(
      await dbClient.select().from(portalMessages).where(eq(portalMessages.clientId, client.id)),
    ).toHaveLength(2);

    // Move project to completed -> zero 10-year § 147 AO hold on portal_messages -> full client erasure succeeds
    await dbClient
      .update(projects)
      .set({ stageId: completedStageId })
      .where(eq(projects.id, project.id));

    const clientPlan = await planErasure({ kind: 'client', clientId: client.id }, dbClient);
    expect(clientPlan?.categoryCounts.client_portal).toBe(6); // 1 link + 2 msgs + 1 magic + 1 sess + 1 unsub

    const erasedClient = await eraseSubject(
      { kind: 'client', clientId: client.id },
      { actor: { actorType: 'owner', actorId: ownerUserId } },
      dbClient,
    );
    expect(erasedClient.success).toBe(true);
    if (erasedClient.success) {
      expect(erasedClient.categoryCounts.client_portal).toBe(6);
    }

    // All 5 tables completely empty for this client
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.clientId, client.id)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(portalMagicLinkTokens)
        .where(eq(portalMagicLinkTokens.clientId, client.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalSessions).where(eq(portalSessions.clientId, client.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalMessages).where(eq(portalMessages.clientId, client.id)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(unsubscribeTokens)
        .where(eq(unsubscribeTokens.clientId, client.id)),
    ).toHaveLength(0);

    // Empty export check after erasure
    expect(
      await portalExportProvider.collect(
        { kind: 'client', clientId: client.id, contactId: contactA.id, client, contact: contactA },
        dbClient,
      ),
    ).toEqual([]);
  });

  it('AC-2: deleteProject() purges queued portal email_outbox rows before cascading the project row', async () => {
    const { client, project } = await seedClientWithTwoContacts({
      displayName: 'Project Delete Portal',
      stageId: bookedStageId,
    });

    const [link] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: project.id,
        clientId: client.id,
        tokenHash: '9'.repeat(64),
      })
      .returning();
    if (!link) throw new Error('Failed to create portal link');

    const [outboxByLink] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        payload: { portalLinkId: link.id, source: 'portal_invite' },
        status: 'PENDING',
      })
      .returning();
    const [outboxByProject] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        payload: { projectId: project.id, source: 'portal_message_owner' },
        status: 'PENDING',
      })
      .returning();
    const [unrelatedOutbox] = await dbClient
      .insert(emailOutbox)
      .values({
        kind: 'automation_email',
        payload: { projectId: '01930000-0000-7000-8000-999999999999' },
        status: 'PENDING',
      })
      .returning();

    if (!outboxByLink || !outboxByProject || !unrelatedOutbox) {
      throw new Error('Failed to create outbox test rows');
    }

    const delRes = await deleteProject(project.id, ownerUserId, dbClient);
    expect(delRes.success).toBe(true);

    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, link.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(emailOutbox).where(eq(emailOutbox.id, outboxByLink.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(emailOutbox).where(eq(emailOutbox.id, outboxByProject.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(emailOutbox).where(eq(emailOutbox.id, unrelatedOutbox.id)),
    ).toHaveLength(1);
  });

  it('AC-3 & AC-5: retention policies (expired-portal-auth, stale-portal-messages), portalActivityProvider, and buildRetention() with zero next/headers', async () => {
    const now = new Date('2026-12-31T12:00:00.000Z');
    const twentyFiveHoursAgo = new Date(now.getTime() - 25 * 3600_000);
    const twoHoursAgo = new Date(now.getTime() - 2 * 3600_000);
    const futureDate = new Date(now.getTime() + 5 * 86_400_000);
    const thirtySevenMonthsAgo = new Date('2023-11-01T12:00:00.000Z');
    const thirteenMonthsAgo = new Date('2025-11-01T12:00:00.000Z');
    const twoMonthsAgo = new Date('2026-10-31T12:00:00.000Z');

    // Archived project + active booked project
    const archivedSeed = await seedClientWithTwoContacts({
      displayName: 'Archived Portal Client',
      stageId: archivedStageId,
      lastActivityAt: thirtySevenMonthsAgo,
    });
    await dbClient
      .update(projects)
      .set({ updatedAt: thirteenMonthsAgo })
      .where(eq(projects.id, archivedSeed.project.id));

    const bookedSeed = await seedClientWithTwoContacts({
      displayName: 'Booked Portal Client',
      stageId: bookedStageId,
      lastActivityAt: thirtySevenMonthsAgo,
    });

    // Links for stale-portal-messages testing
    const [linkArchivedOld] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: archivedSeed.project.id,
        clientId: archivedSeed.client.id,
        tokenHash: '1'.repeat(64),
        isEnabled: true,
        updatedAt: thirteenMonthsAgo,
        createdAt: thirtySevenMonthsAgo,
      })
      .returning();

    const extraClientRevoked = await seedClientWithTwoContacts({
      displayName: 'Old Revoked Link Client',
      stageId: bookedStageId,
    });
    const [linkRevokedOld] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: extraClientRevoked.project.id,
        clientId: extraClientRevoked.client.id,
        tokenHash: '2'.repeat(64),
        isEnabled: false,
        revokedAt: thirteenMonthsAgo,
        updatedAt: thirteenMonthsAgo,
        createdAt: thirteenMonthsAgo,
      })
      .returning();

    const extraClientExpired = await seedClientWithTwoContacts({
      displayName: 'Old Expired Link Client',
      stageId: bookedStageId,
    });
    const [linkExpiredOld] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: extraClientExpired.project.id,
        clientId: extraClientExpired.client.id,
        tokenHash: '3'.repeat(64),
        isEnabled: true,
        expiresAt: thirteenMonthsAgo,
        updatedAt: thirteenMonthsAgo,
        createdAt: thirteenMonthsAgo,
      })
      .returning();

    const extraClientRecentRevoked = await seedClientWithTwoContacts({
      displayName: 'Recent Revoked Link Client',
      stageId: bookedStageId,
    });
    const [linkRevokedRecent] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: extraClientRecentRevoked.project.id,
        clientId: extraClientRecentRevoked.client.id,
        tokenHash: '4'.repeat(64),
        isEnabled: false,
        revokedAt: twoMonthsAgo,
        updatedAt: twoMonthsAgo,
        createdAt: twoMonthsAgo,
      })
      .returning();

    const [linkActiveBooked] = await dbClient
      .insert(portalLinks)
      .values({
        projectId: bookedSeed.project.id,
        clientId: bookedSeed.client.id,
        tokenHash: '5'.repeat(64),
        isEnabled: true,
        lastAccessedAt: twoMonthsAgo,
        updatedAt: twoMonthsAgo,
        createdAt: thirtySevenMonthsAgo,
      })
      .returning();

    if (
      !linkArchivedOld ||
      !linkRevokedOld ||
      !linkExpiredOld ||
      !linkRevokedRecent ||
      !linkActiveBooked
    ) {
      throw new Error('Failed to create test portal links');
    }

    // Magic-link tokens & sessions for expired-portal-auth
    const [magicAgedExpired, magicAgedConsumed, magicFresh] = await dbClient
      .insert(portalMagicLinkTokens)
      .values([
        {
          portalLinkId: linkActiveBooked.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          tokenHash: '6'.repeat(64),
          expiresAt: twentyFiveHoursAgo,
          createdAt: twentyFiveHoursAgo,
        },
        {
          portalLinkId: linkActiveBooked.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          tokenHash: '7'.repeat(64),
          expiresAt: futureDate,
          consumedAt: twentyFiveHoursAgo,
          createdAt: twentyFiveHoursAgo,
        },
        {
          portalLinkId: linkActiveBooked.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          tokenHash: '8'.repeat(64),
          expiresAt: twoHoursAgo,
          createdAt: twoHoursAgo,
        },
      ])
      .returning();

    const [sessAgedExpired, sessAgedRevoked, sessFreshActive, sessRecentRevoked] = await dbClient
      .insert(portalSessions)
      .values([
        {
          portalLinkId: linkActiveBooked.id,
          projectId: bookedSeed.project.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          sessionTokenHash: 'a1'.repeat(32),
          expiresAt: twentyFiveHoursAgo,
          maxExpiresAt: futureDate,
          createdAt: twentyFiveHoursAgo,
        },
        {
          portalLinkId: linkActiveBooked.id,
          projectId: bookedSeed.project.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          sessionTokenHash: 'a2'.repeat(32),
          expiresAt: futureDate,
          maxExpiresAt: futureDate,
          revokedAt: twentyFiveHoursAgo,
          createdAt: twentyFiveHoursAgo,
        },
        {
          portalLinkId: linkActiveBooked.id,
          projectId: bookedSeed.project.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          sessionTokenHash: 'a3'.repeat(32),
          expiresAt: futureDate,
          maxExpiresAt: futureDate,
          createdAt: twoHoursAgo,
        },
        {
          portalLinkId: linkActiveBooked.id,
          projectId: bookedSeed.project.id,
          clientId: bookedSeed.client.id,
          contactId: bookedSeed.contactA.id,
          sessionTokenHash: 'a4'.repeat(32),
          expiresAt: futureDate,
          maxExpiresAt: futureDate,
          revokedAt: twoHoursAgo,
          createdAt: twoHoursAgo,
        },
      ])
      .returning();

    if (
      !magicAgedExpired ||
      !magicAgedConsumed ||
      !magicFresh ||
      !sessAgedExpired ||
      !sessAgedRevoked ||
      !sessFreshActive ||
      !sessRecentRevoked
    ) {
      throw new Error('Failed to create magic link tokens or sessions');
    }

    // Messages for stale-portal-messages
    const [msgArchivedStale, msgArchivedRecent, msgActiveOld] = await dbClient
      .insert(portalMessages)
      .values([
        {
          projectId: archivedSeed.project.id,
          clientId: archivedSeed.client.id,
          authorRole: 'client',
          contactId: archivedSeed.contactA.id,
          body: 'Archived >36m old message',
          createdAt: thirtySevenMonthsAgo,
        },
        {
          projectId: archivedSeed.project.id,
          clientId: archivedSeed.client.id,
          authorRole: 'client',
          contactId: archivedSeed.contactA.id,
          body: 'Archived <36m recent message',
          createdAt: twoMonthsAgo,
        },
        {
          projectId: bookedSeed.project.id,
          clientId: bookedSeed.client.id,
          authorRole: 'owner',
          contactId: null,
          body: 'Booked project old message',
          createdAt: thirtySevenMonthsAgo,
        },
      ])
      .returning();
    if (!msgArchivedStale || !msgArchivedRecent || !msgActiveOld) {
      throw new Error('Failed to create test portal messages');
    }

    // Run expired-portal-auth sweep
    const authSweep = await runRetentionSweep({
      client: dbClient,
      policyIds: ['expired-portal-auth'],
      now,
    });
    const authPolicyRes = authSweep.policies.find((p) => p.policyId === 'expired-portal-auth');
    expect(authPolicyRes?.deletedCount).toBe(4);

    expect(
      await dbClient
        .select()
        .from(portalMagicLinkTokens)
        .where(eq(portalMagicLinkTokens.id, magicAgedExpired.id)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(portalMagicLinkTokens)
        .where(eq(portalMagicLinkTokens.id, magicAgedConsumed.id)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(portalMagicLinkTokens)
        .where(eq(portalMagicLinkTokens.id, magicFresh.id)),
    ).toHaveLength(1);

    expect(
      await dbClient.select().from(portalSessions).where(eq(portalSessions.id, sessAgedExpired.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalSessions).where(eq(portalSessions.id, sessAgedRevoked.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalSessions).where(eq(portalSessions.id, sessFreshActive.id)),
    ).toHaveLength(1);
    expect(
      await dbClient
        .select()
        .from(portalSessions)
        .where(eq(portalSessions.id, sessRecentRevoked.id)),
    ).toHaveLength(1);

    // Run stale-portal-messages sweep
    const staleSweep = await runRetentionSweep({
      client: dbClient,
      policyIds: ['stale-portal-messages'],
      now,
    });
    const stalePolicyRes = staleSweep.policies.find((p) => p.policyId === 'stale-portal-messages');
    expect(stalePolicyRes?.deletedCount).toBe(4); // 1 stale msg + 3 stale links

    expect(
      await dbClient
        .select()
        .from(portalMessages)
        .where(eq(portalMessages.id, msgArchivedStale.id)),
    ).toHaveLength(0);
    expect(
      await dbClient
        .select()
        .from(portalMessages)
        .where(eq(portalMessages.id, msgArchivedRecent.id)),
    ).toHaveLength(1);
    expect(
      await dbClient.select().from(portalMessages).where(eq(portalMessages.id, msgActiveOld.id)),
    ).toHaveLength(1);

    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, linkArchivedOld.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, linkRevokedOld.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, linkExpiredOld.id)),
    ).toHaveLength(0);
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, linkRevokedRecent.id)),
    ).toHaveLength(1);
    expect(
      await dbClient.select().from(portalLinks).where(eq(portalLinks.id, linkActiveBooked.id)),
    ).toHaveLength(1);

    // Activity provider checks
    expect(await portalActivityProvider.activeClientIds(dbClient, twoMonthsAgo, [])).toEqual([]);
    const accessedOnlySeed = await seedClientWithTwoContacts({
      displayName: 'Accessed Only Client',
      stageId: archivedStageId,
      lastActivityAt: thirtySevenMonthsAgo,
    });
    await dbClient.insert(portalLinks).values({
      projectId: accessedOnlySeed.project.id,
      clientId: accessedOnlySeed.client.id,
      tokenHash: 'b1'.repeat(32),
      isEnabled: true,
      lastAccessedAt: twoMonthsAgo,
      createdAt: thirtySevenMonthsAgo,
      updatedAt: thirtySevenMonthsAgo,
    });

    const ownerOnlySeed = await seedClientWithTwoContacts({
      displayName: 'Owner Only Message Client',
      stageId: archivedStageId,
      lastActivityAt: thirtySevenMonthsAgo,
    });
    await dbClient.insert(portalMessages).values({
      projectId: ownerOnlySeed.project.id,
      clientId: ownerOnlySeed.client.id,
      authorRole: 'owner',
      contactId: null,
      body: 'Owner-only ping does not count as client engagement',
      createdAt: twoHoursAgo,
    });

    const activeIds = await findActiveClientIds(dbClient, new Date('2026-06-01T00:00:00.000Z'), [
      accessedOnlySeed.client.id, // active via portal_links.lastAccessedAt
      archivedSeed.client.id, // active via client-authored msgArchivedRecent
      ownerOnlySeed.client.id, // owner-only message, not active
    ]);
    expect(activeIds.has(accessedOnlySeed.client.id)).toBe(true);
    expect(activeIds.has(archivedSeed.client.id)).toBe(true);
    expect(activeIds.has(ownerOnlySeed.client.id)).toBe(false);

    // AC-5: buildRetention() builds cli.mjs and worker.mjs cleanly with zero next/headers
    await buildRetention();
    const cliCode = await fs.readFile(
      path.resolve(process.cwd(), 'dist/retention/cli.mjs'),
      'utf8',
    );
    const workerCode = await fs.readFile(
      path.resolve(process.cwd(), 'dist/retention/worker.mjs'),
      'utf8',
    );
    expect(cliCode).toContain('expired-portal-auth');
    expect(cliCode).toContain('stale-portal-messages');
    expect(cliCode).not.toContain('next/headers');
    expect(workerCode).toContain('expired-portal-auth');
    expect(workerCode).toContain('stale-portal-messages');
    expect(workerCode).not.toContain('next/headers');
  });
});
