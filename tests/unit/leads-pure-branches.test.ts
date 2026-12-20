import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import type { DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { resolveActor } from '@/server/leads/service';
import { insertLeadRecord } from '@/server/leads/repo';
import { isAllowedLeadStatusTransition, type LeadStatus } from '@/server/leads/transitions';
import { getLeadRetentionMonths, getClientRetentionMonths } from '@/server/retention/policy';
import { insertForm, insertNoticeVersionRecord } from '@/server/inquiry-forms/repo';
import { serverSchema } from '@/env';

describe('TASK-0088: Leads, Retention, and Inquiry Forms Pure Unit Branch Coverage', () => {
  describe('Mocked DB client error branches', () => {
    it('covers insertLeadRecord throwing when insert returns empty', async () => {
      const mockClient = {
        insert: () => ({
          values: () => ({
            returning: () => Promise.resolve([]),
          }),
        }),
      } as unknown as DbClient;

      await expect(
        insertLeadRecord({} as unknown as Parameters<typeof insertLeadRecord>[0], mockClient),
      ).rejects.toThrow('Failed to insert lead record');
    });

    it('covers insertForm, insertNoticeVersionRecord, and insertLeadRecord error throwing branches', async () => {
      const mockEmptyClient = {
        insert: () => ({
          values: () => ({
            returning: () => Promise.resolve([]),
          }),
        }),
      } as unknown as DbClient;

      await expect(
        insertForm(
          {
            name: 'test',
            slug: 'test-form',
            status: 'draft',
            fields: [],
            eventTypes: [],
          },
          mockEmptyClient,
        ),
      ).rejects.toThrow('Failed to insert inquiry form record');

      await expect(
        insertNoticeVersionRecord(
          {
            formId: generateUuidV7(),
            version: 1,
            acknowledgementTextEn: 'a',
            acknowledgementTextDe: 'a',
            privacyPolicyUrl: 'https://example.com',
            createdByActorId: 'actor-1',
          },
          mockEmptyClient,
        ),
      ).rejects.toThrow('Failed to insert inquiry form notice version record');

      await expect(
        insertLeadRecord(
          {
            formId: generateUuidV7(),
            noticeVersionId: generateUuidV7(),
            noticeAcknowledgedAt: new Date(),
            status: 'new',
            verification: 'unverified',
            deliveryMode: 'hosted',
            locale: 'en',
            givenName: 'Test',
            familyName: null,
            email: 'test@example.com',
            emailNormalized: 'test@example.com',
            phone: null,
            eventTypeKey: null,
            eventDate: null,
            eventLocation: null,
            message: null,
            autoReplyStatus: 'not_applicable',
            receivedAt: new Date(),
            lastActivityAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          mockEmptyClient,
        ),
      ).rejects.toThrow('Failed to insert lead record');
    });
  });

  describe('Lead Transitions matrix branches', () => {
    it('covers default branch returning false for unknown status', () => {
      expect(isAllowedLeadStatusTransition('unknown' as LeadStatus, 'new')).toBe(false);
      expect(isAllowedLeadStatusTransition('new', 'unknown' as LeadStatus)).toBe(false);
    });

    it('covers all transition branches in isAllowedLeadStatusTransition', () => {
      // from === to
      expect(isAllowedLeadStatusTransition('new', 'new')).toBe(false);
      expect(isAllowedLeadStatusTransition('contacted', 'contacted')).toBe(false);
      expect(isAllowedLeadStatusTransition('archived', 'archived')).toBe(false);
      expect(isAllowedLeadStatusTransition('spam', 'spam')).toBe(false);
      expect(isAllowedLeadStatusTransition('converted', 'converted')).toBe(false);

      // from === 'converted' or to === 'converted'
      expect(isAllowedLeadStatusTransition('converted', 'new')).toBe(false);
      expect(isAllowedLeadStatusTransition('converted', 'contacted')).toBe(false);
      expect(isAllowedLeadStatusTransition('new', 'converted')).toBe(false);
      expect(isAllowedLeadStatusTransition('contacted', 'converted')).toBe(false);
      expect(isAllowedLeadStatusTransition('archived', 'converted')).toBe(false);
      expect(isAllowedLeadStatusTransition('spam', 'converted')).toBe(false);

      // from === 'new'
      expect(isAllowedLeadStatusTransition('new', 'contacted')).toBe(true);
      expect(isAllowedLeadStatusTransition('new', 'archived')).toBe(true);
      expect(isAllowedLeadStatusTransition('new', 'spam')).toBe(true);

      // from === 'contacted'
      expect(isAllowedLeadStatusTransition('contacted', 'archived')).toBe(true);
      expect(isAllowedLeadStatusTransition('contacted', 'spam')).toBe(true);
      expect(isAllowedLeadStatusTransition('contacted', 'new')).toBe(false);

      // from === 'archived'
      expect(isAllowedLeadStatusTransition('archived', 'new')).toBe(true);
      expect(isAllowedLeadStatusTransition('archived', 'contacted')).toBe(false);
      expect(isAllowedLeadStatusTransition('archived', 'spam')).toBe(false);

      // from === 'spam'
      expect(isAllowedLeadStatusTransition('spam', 'new')).toBe(true);
      expect(isAllowedLeadStatusTransition('spam', 'contacted')).toBe(false);
      expect(isAllowedLeadStatusTransition('spam', 'archived')).toBe(false);
    });
  });

  describe('resolveActor pure branches', () => {
    it('covers resolveActor with various inputs', () => {
      expect(resolveActor(undefined)).toEqual({
        actorType: 'system',
        actorId: 'lead-domain',
      });
      expect(resolveActor(null)).toEqual({
        actorType: 'system',
        actorId: 'lead-domain',
      });
      expect(resolveActor('user-123')).toEqual({
        actorType: 'owner',
        actorId: 'user-123',
      });
      expect(resolveActor({ actorId: 'user-456' })).toEqual({
        actorType: 'owner',
        actorId: 'user-456',
      });
      expect(resolveActor({ actorType: 'system', actorId: 'custom-actor' })).toEqual({
        actorType: 'system',
        actorId: 'custom-actor',
      });
    });

    it('covers resolveActor all branch paths', () => {
      // 1. undefined actor
      expect(resolveActor(undefined)).toEqual({
        actorType: 'system',
        actorId: 'lead-domain',
      });

      // 2. string actor
      expect(resolveActor('user-abc')).toEqual({
        actorType: 'owner',
        actorId: 'user-abc',
      });

      // 3. actor object with only actorType
      expect(resolveActor({ actorType: 'agent' })).toEqual({
        actorType: 'agent',
        actorId: null,
      });

      // 4. actor object with only actorId
      expect(resolveActor({ actorId: 'user-xyz' })).toEqual({
        actorType: 'owner',
        actorId: 'user-xyz',
      });

      // 5. empty actor object
      expect(resolveActor({})).toEqual({
        actorType: 'owner',
        actorId: null,
      });
    });
  });

  describe('LEAD_RETENTION_MONTHS environment validation branches', () => {
    const validServerEnvInput = {
      NODE_ENV: 'test',
      PORT: '3000',
      AUTH_URL: 'http://localhost:3000',
      AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
      DATABASE_URL: 'postgres://ownlight_app:password@127.0.0.1:5432/ownlight_dev',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1025',
      SMTP_FROM: 'noreply@example.com',
      STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
      STORAGE_PORT: '9000',
      STORAGE_REGION: 'us-east-1',
      STORAGE_ACCESS_KEY: 'valid_access_key_123',
      STORAGE_SECRET_KEY: '8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b',
      STORAGE_BUCKET_UPLOADS: 'ownlight-uploads',
      STORAGE_USE_SSL: 'false',
    };

    it('defaults to 12 when LEAD_RETENTION_MONTHS is unset or empty string', () => {
      const envUnset = { ...validServerEnvInput };
      delete (envUnset as Record<string, unknown>).LEAD_RETENTION_MONTHS;
      const parsedUnset = serverSchema.safeParse(envUnset);
      expect(parsedUnset.success).toBe(true);
      if (parsedUnset.success) {
        expect(parsedUnset.data.LEAD_RETENTION_MONTHS).toBe(12);
      }

      const envEmpty = { ...validServerEnvInput, LEAD_RETENTION_MONTHS: '' };
      const parsedEmpty = serverSchema.safeParse(envEmpty);
      expect(parsedEmpty.success).toBe(true);
      if (parsedEmpty.success) {
        expect(parsedEmpty.data.LEAD_RETENTION_MONTHS).toBe(12);
      }
    });

    it('parses valid LEAD_RETENTION_MONTHS and rejects out-of-range or non-numeric values', () => {
      // Valid
      const envValid = { ...validServerEnvInput, LEAD_RETENTION_MONTHS: '24' };
      const parsedValid = serverSchema.safeParse(envValid);
      expect(parsedValid.success).toBe(true);
      if (parsedValid.success) {
        expect(parsedValid.data.LEAD_RETENTION_MONTHS).toBe(24);
      }

      // Rejects 0 (< 1)
      const envZero = { ...validServerEnvInput, LEAD_RETENTION_MONTHS: '0' };
      const parsedZero = serverSchema.safeParse(envZero);
      expect(parsedZero.success).toBe(false);

      // Rejects 37 (> 36)
      const envHigh = { ...validServerEnvInput, LEAD_RETENTION_MONTHS: '37' };
      const parsedHigh = serverSchema.safeParse(envHigh);
      expect(parsedHigh.success).toBe(false);

      // Rejects non-numeric
      const envBad = { ...validServerEnvInput, LEAD_RETENTION_MONTHS: 'abc' };
      const parsedBad = serverSchema.safeParse(envBad);
      expect(parsedBad.success).toBe(false);
    });

    it('resolves getLeadRetentionMonths from environment', () => {
      const months = getLeadRetentionMonths();
      expect(typeof months).toBe('number');
      expect(months).toBeGreaterThanOrEqual(1);
      expect(months).toBeLessThanOrEqual(36);
    });

    it('resolves getLeadRetentionMonths and getClientRetentionMonths fallback branches', () => {
      const origLead = process.env.LEAD_RETENTION_MONTHS;
      try {
        // Out of range: <= 0
        process.env.LEAD_RETENTION_MONTHS = '0';
        expect(getLeadRetentionMonths()).toBe(12);

        // Out of range: > 36
        process.env.LEAD_RETENTION_MONTHS = '99';
        expect(getLeadRetentionMonths()).toBe(12);

        // In range: 24
        process.env.LEAD_RETENTION_MONTHS = '24';
        expect(getLeadRetentionMonths()).toBe(24);

        // Client retention months
        expect(getClientRetentionMonths()).toBeGreaterThanOrEqual(1);
      } finally {
        if (origLead !== undefined) {
          process.env.LEAD_RETENTION_MONTHS = origLead;
        } else {
          delete process.env.LEAD_RETENTION_MONTHS;
        }
      }
    });
  });
});
