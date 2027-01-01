import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

vi.mock('server-only', () => ({}));

import { ACTION_METADATA_ALLOWLIST, validateAndSanitizeMetadata } from '@/server/audit/allowlist';
import { AuditMetadataValidationError } from '@/server/audit/types';
import { getTimelineEventType, getAllTimelineEventTypes } from '@/server/timeline/registry';
import { getCategoryDefinition } from '@/server/privacy/export/categories';
import { formatColumnHeader } from '@/server/privacy/export/html';
import { portalExportProvider, portalErasureProvider } from '@/server/portal/privacy';
import type { DbClient } from '@/server/db/client';
import {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_TOKENS_SET,
  resolveContractMergeFields,
  resolveContractMergePreview,
  resolveMergeToken,
  type ContractMergeData,
} from '@/lib/contracts/merge-tokens';

describe('TASK-0108: Portal Registries, Bilingual Categories & Merge Tokens (AC-2, AC-4)', () => {
  it('AC-4: registers all 9 E9 lifecycle audit actions with IDs, enums, booleans, and body_length only (zero body/tokens/email)', () => {
    const expectedActions = [
      'portal.link_created',
      'portal.link_rotated',
      'portal.link_revoked',
      'portal.link_invited',
      'portal.magic_link_requested',
      'portal.session_created',
      'portal.session_revoked',
      'portal.message_sent',
      'portal.message_received',
    ] as const;

    const forbiddenKeys = [
      'body',
      'message',
      'message_body',
      'token',
      'raw_token',
      'token_hash',
      'token_encrypted',
      'session_token',
      'session_token_hash',
      'email',
      'recipient_email',
      'contact_email',
      'ip',
      'ip_address',
      'request_ip_anonymized',
      'sender_ip_anonymized',
    ];

    for (const action of expectedActions) {
      const allowed = ACTION_METADATA_ALLOWLIST.get(action);
      expect(allowed, `Missing audit allowlist entry for ${action}`).toBeDefined();
      expect(allowed?.length).toBeGreaterThan(0);

      for (const forbidden of forbiddenKeys) {
        expect(allowed).not.toContain(forbidden);
      }

      // Verify dev/test mode rejects forbidden PII/secret keys
      expect(() =>
        validateAndSanitizeMetadata(action, 'owner', { body: 'secret chat text' }),
      ).toThrow(AuditMetadataValidationError);
      expect(() =>
        validateAndSanitizeMetadata(action, 'owner', { token: 'raw-bearer-token' }),
      ).toThrow(AuditMetadataValidationError);
      expect(() =>
        validateAndSanitizeMetadata(action, 'owner', { email: 'client@example.org' }),
      ).toThrow(AuditMetadataValidationError);
    }

    expect(
      validateAndSanitizeMetadata('portal.message_received', 'token', {
        portal_message_id: '01930000-0000-7000-8000-000000000001',
        project_id: '01930000-0000-7000-8000-000000000002',
        client_id: '01930000-0000-7000-8000-000000000003',
        contact_id: '01930000-0000-7000-8000-000000000004',
        author_role: 'client',
        access_mode: 'session',
        body_length: 142,
      }),
    ).toEqual({
      portal_message_id: '01930000-0000-7000-8000-000000000001',
      project_id: '01930000-0000-7000-8000-000000000002',
      client_id: '01930000-0000-7000-8000-000000000003',
      contact_id: '01930000-0000-7000-8000-000000000004',
      author_role: 'client',
      access_mode: 'session',
      body_length: 142,
    });
  });

  it('AC-4: registers all 4 E9 timeline event types with exact dataKeys and bilingual i18n keys', async () => {
    const allTypes = getAllTimelineEventTypes().map((t) => t.type);
    expect(allTypes).toContain('portal.access_sent');
    expect(allTypes).toContain('portal.link_revoked');
    expect(allTypes).toContain('portal.message_received');
    expect(allTypes).toContain('portal.message_sent');

    expect(getTimelineEventType('portal.access_sent')?.dataKeys).toEqual(['portal_link_id']);
    expect(getTimelineEventType('portal.link_revoked')?.dataKeys).toEqual(['portal_link_id']);
    expect(getTimelineEventType('portal.message_received')?.dataKeys).toEqual([
      'portal_message_id',
      'project_id',
    ]);
    expect(getTimelineEventType('portal.message_sent')?.dataKeys).toEqual([
      'portal_message_id',
      'project_id',
    ]);

    const enMessages = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'messages/en.json'), 'utf8'),
    ) as { clients: { timeline: { events: Record<string, string> } } };
    const deMessages = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'messages/de.json'), 'utf8'),
    ) as { clients: { timeline: { events: Record<string, string> } } };

    const enEvents = new Map(Object.entries(enMessages.clients.timeline.events));
    const deEvents = new Map(Object.entries(deMessages.clients.timeline.events));

    for (const key of [
      'portal_access_sent',
      'portal_link_revoked',
      'portal_message_received',
      'portal_message_sent',
    ]) {
      expect(enEvents.get(key)).toBeTruthy();
      expect(deEvents.get(key)).toBeTruthy();
    }
  });

  it('AC-4: supports portal.url in ALLOWLISTED_MERGE_TOKENS, ContractMergeData, and resolveMergeToken()', () => {
    expect(ALLOWLISTED_MERGE_TOKENS).toContain('portal.url');
    expect(ALLOWLISTED_TOKENS_SET.has('portal.url')).toBe(true);

    const mergeData: ContractMergeData = {
      client: { name: 'Clara & Lukas' },
      portal: { url: 'https://studio.example.org/portal/tok-123' },
    };

    expect(resolveMergeToken('portal.url', mergeData)).toBe(
      'https://studio.example.org/portal/tok-123',
    );
    expect(resolveMergeToken('{{ portal.url }}', mergeData)).toBe(
      'https://studio.example.org/portal/tok-123',
    );
    expect(resolveMergeToken('portal.url', { portal: { url: null } })).toBe('');
    expect(resolveMergeToken('portal.url', { portal: { url: '' } })).toBe('');
    expect(resolveMergeToken('portal.url', null)).toBe('');
    expect(resolveMergeToken('portal.url', undefined)).toBe('');
    expect(resolveMergeToken('portal.secret', mergeData)).toBe('');

    const merged = resolveContractMergeFields('Open your portal: {{portal.url}}', mergeData);
    expect(merged.renderedText).toBe('Open your portal: https://studio.example.org/portal/tok-123');
    expect(merged.unmappedTokens).toEqual([]);

    const preview = resolveContractMergePreview('Open your portal: {{portal.url}}', mergeData);
    expect(preview.renderedText).toBe(
      'Open your portal: https://studio.example.org/portal/tok-123',
    );
    const previewMissing = resolveContractMergePreview(
      'Open your portal: {{portal.url}}',
      undefined,
    );
    expect(previewMissing.renderedText).toBe('Open your portal: {{portal.url}}');
  });

  it('AC-2: registers client_portal EN/DE Art. 15(1) disclosures with Art. 15(4) notice and German HTML headers', () => {
    const cat = getCategoryDefinition('client_portal');
    expect(cat).toBeDefined();
    expect(cat?.title.en).toBeTruthy();
    expect(cat?.title.de).toBeTruthy();
    expect(cat?.purpose.en).toContain('Art. 15(4)');
    expect(cat?.purpose.de).toContain('Art. 15 Abs. 4');
    expect(cat?.lawfulBasis.en).toContain('Art. 6(1)(b)');
    expect(cat?.lawfulBasis.de).toContain('Art. 6 Abs. 1 lit. b');
    expect(cat?.retention.en).toContain('24 hours');
    expect(cat?.retention.de).toContain('24 Stunden');

    const germanKeys = [
      'portal_link_id',
      'is_enabled',
      'magic_link_enabled',
      'expires_at',
      'revoked_at',
      'last_accessed_at',
      'last_invited_at',
      'author_role',
      'body',
      'read_by_owner_at',
      'read_by_client_at',
      'third_party_rights_notice',
      'consumed_at',
      'max_expires_at',
      'last_seen_at',
      'last_used_at',
    ] as const;

    for (const key of germanKeys) {
      const enHeader = formatColumnHeader(key, 'en');
      const deHeader = formatColumnHeader(key, 'de');
      expect(deHeader).toBeTruthy();
      expect(deHeader).not.toBe(key);
      expect(deHeader).not.toBe(enHeader);
    }
  });

  it('AC-2: portalExportProvider and portalErasureProvider handle empty/missing-project edge branches cleanly', async () => {
    const emptyPlanTx = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
        }),
      }),
    } as unknown as DbClient;

    expect(
      await portalErasureProvider.plan(
        { kind: 'contact', clientId: 'c1', contactId: 'ct1' },
        emptyPlanTx,
      ),
    ).toBe(0);

    const now = new Date('2026-12-01T00:00:00.000Z');
    let selectCall = 0;
    const missingProjectTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectCall++;
            if (selectCall === 6) {
              // projects lookup returns empty
              return Promise.resolve([]);
            }
            return {
              orderBy: () => {
                if (selectCall === 1) {
                  return Promise.resolve([
                    {
                      id: 'l1',
                      projectId: 'p-missing',
                      isEnabled: true,
                      magicLinkEnabled: true,
                      expiresAt: null,
                      revokedAt: null,
                      lastAccessedAt: null,
                      lastInvitedAt: null,
                      createdAt: now,
                      updatedAt: now,
                    },
                  ]);
                }
                if (selectCall === 2) {
                  return Promise.resolve([
                    {
                      id: 'm1',
                      projectId: 'p-missing',
                      authorRole: 'client',
                      body: 'Hello',
                      readByOwnerAt: null,
                      readByClientAt: null,
                      createdAt: now,
                    },
                  ]);
                }
                if (selectCall === 3) {
                  return Promise.resolve([
                    {
                      id: 'ml1',
                      portalLinkId: 'l-missing',
                      expiresAt: now,
                      consumedAt: null,
                      createdAt: now,
                    },
                  ]);
                }
                if (selectCall === 4) {
                  return Promise.resolve([
                    {
                      id: 's1',
                      portalLinkId: 'l1',
                      projectId: 'p-missing',
                      expiresAt: now,
                      maxExpiresAt: now,
                      lastSeenAt: now,
                      revokedAt: null,
                      createdAt: now,
                    },
                  ]);
                }
                return Promise.resolve([]);
              },
            };
          },
        }),
      }),
    } as unknown as DbClient;

    const exported = await portalExportProvider.collect(
      {
        kind: 'client',
        clientId: 'c1',
        contactId: 'ct1',
        client: {} as never,
        contact: {} as never,
      },
      missingProjectTx,
    );
    expect(Array.isArray(exported)).toBe(true);
    expect(exported).toHaveLength(4);
  });
});
