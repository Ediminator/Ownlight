import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getTableConfig } from 'drizzle-orm/pg-core';

vi.mock('server-only', () => ({}));

import { emailMessages, automationRuns, workflowAutomations } from '@/server/db/schema/automations';
import { emailOutbox, EMAIL_OUTBOX_KINDS } from '@/server/db/schema/email-outbox';
import { ACTION_METADATA_ALLOWLIST, validateAndSanitizeMetadata } from '@/server/audit/allowlist';
import { getTimelineEventType, getAllTimelineEventTypes } from '@/server/timeline/registry';
import { getExportProviders } from '@/server/privacy/export/registry';
import { EXPORT_COVERAGE_ALLOWLIST } from '@/server/privacy/export/allowlist';
import { getErasureProviders } from '@/server/privacy/erasure/registry';
import { ERASURE_COVERAGE_ALLOWLIST } from '@/server/privacy/erasure/allowlist';
import { getCategoryDefinition } from '@/server/privacy/export/categories';
import { formatColumnHeader } from '@/server/privacy/export/html';
import {
  automationsExportProvider,
  automationsErasureProvider,
} from '@/server/automations/privacy';
import { validateServerEnv, EnvValidationError, resetEnvCache, env } from '@/env';
import type { DbClient } from '@/server/db/client';

describe('TASK-0098: Automations schemas, registries, env parity, and privacy metadata (AC-1, AC-2, AC-3, AC-6)', () => {
  const originalEnv = { ...process.env };

  const validBaseEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    AUTH_URL: 'http://localhost:3000',
    AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
    DATABASE_URL: 'postgres://ownlight_app:password@127.0.0.1:5432/ownlight_dev',
    STORAGE_ACCESS_KEY: 'valid_access_key_123',
    STORAGE_SECRET_KEY: '8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b',
  };

  beforeEach(() => {
    resetEnvCache();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('AC-1: email_messages contains zero body or plaintext recipient email columns, and email_outbox supports automation_email', () => {
    const emailMessagesConfig = getTableConfig(emailMessages);
    const colNames = emailMessagesConfig.columns.map((c) => c.name);

    expect(colNames).not.toContain('body');
    expect(colNames).not.toContain('body_en');
    expect(colNames).not.toContain('body_de');
    expect(colNames).not.toContain('html_body');
    expect(colNames).not.toContain('text_body');
    expect(colNames).not.toContain('recipient');
    expect(colNames).not.toContain('recipient_email');
    expect(colNames).not.toContain('to_email');

    expect(colNames).toEqual(
      expect.arrayContaining([
        'id',
        'client_id',
        'contact_id',
        'project_id',
        'email_template_id',
        'template_version',
        'automation_run_id',
        'recipient_role',
        'category',
        'locale',
        'subject_preview',
        'status',
        'suppression_reason',
        'error_class',
        'provider_message_id',
        'sent_at',
        'created_at',
      ]),
    );

    const workflowConfig = getTableConfig(workflowAutomations);
    expect(workflowConfig.columns.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'is_enabled',
        'trigger_type',
        'trigger_config',
        'actions_json',
      ]),
    );

    const runsConfig = getTableConfig(automationRuns);
    expect(runsConfig.columns.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'id',
        'automation_id',
        'dedupe_key',
        'status',
        'chain_id',
        'chain_depth',
        'visited_automation_ids',
        'actions_result',
      ]),
    );

    expect(EMAIL_OUTBOX_KINDS).toContain('automation_email');
    const outboxColNames = getTableConfig(emailOutbox).columns.map((c) => c.name);
    expect(outboxColNames).toContain('automation_run_id');
    expect(outboxColNames).toContain('email_template_id');
  });

  it('AC-2: automationsExportProvider and automationsErasureProvider register cleanly with zero allowlist debt', async () => {
    const exportProviders = getExportProviders();
    const exp = exportProviders.find((p) => p.id === 'automations');
    expect(exp).toBeDefined();
    expect(exp?.category).toBe('emails_automations');
    expect(exp?.coveredTables).toEqual(['automation_runs', 'email_messages']);

    const erasureProviders = getErasureProviders();
    const er = erasureProviders.find((p) => p.id === 'automations');
    expect(er).toBeDefined();
    expect(er?.category).toBe('emails_automations');
    expect(er?.coveredTables).toEqual(['automation_runs', 'email_messages']);

    // Registered before projectsErasureProvider
    const ids = erasureProviders.map((p) => p.id);
    expect(ids.indexOf('automations')).toBeLessThan(ids.indexOf('projects'));

    // Zero allowlist exemptions
    expect(
      EXPORT_COVERAGE_ALLOWLIST.filter(
        (e) => e.tableName === 'automation_runs' || e.tableName === 'email_messages',
      ),
    ).toHaveLength(0);
    expect(
      ERASURE_COVERAGE_ALLOWLIST.filter(
        (e) => e.tableName === 'automation_runs' || e.tableName === 'email_messages',
      ),
    ).toHaveLength(0);

    // Lead subject kind is a safe no-op
    const dummyDb = {} as unknown as DbClient;
    await expect(
      automationsExportProvider.collect(
        { kind: 'lead', leadId: 'lead-1', lead: {} as never },
        dummyDb,
      ),
    ).resolves.toEqual([]);
    await expect(
      automationsErasureProvider.plan({ kind: 'lead', leadId: 'lead-1' }, dummyDb),
    ).resolves.toBe(0);
    await expect(
      automationsErasureProvider.erase({ kind: 'lead', leadId: 'lead-1' }, dummyDb),
    ).resolves.toBe(0);
  });

  it('AC-3: registers emails_automations bilingual Art. 15(1) disclosure category and German HTML headers', () => {
    const cat = getCategoryDefinition('emails_automations');
    expect(cat).toBeDefined();
    expect(cat?.title.en).toBe('Emails & Workflow Automations');
    expect(cat?.title.de).toBe('E-Mails & Workflow-Automatisierungen');
    expect(cat?.purpose.en.length).toBeGreaterThan(20);
    expect(cat?.purpose.de.length).toBeGreaterThan(20);
    expect(cat?.lawfulBasis.en).toContain('Art. 6(1)');
    expect(cat?.lawfulBasis.de).toContain('Art. 6 Abs. 1');
    expect(cat?.retention.en).toContain('EMAIL_LOG_RETENTION_MONTHS');
    expect(cat?.retention.de).toContain('EMAIL_LOG_RETENTION_MONTHS');

    // German column labels in html.ts
    expect(formatColumnHeader('record_type', 'de')).toBe('Eintragstyp');
    expect(formatColumnHeader('template_name', 'de')).toBe('E-Mail-Vorlage');
    expect(formatColumnHeader('template_version', 'de')).toBe('Vorlagenversion');
    expect(formatColumnHeader('recipient_role', 'de')).toBe('Empfängerrolle');
    expect(formatColumnHeader('category', 'de')).toBe('Kategorie');
    expect(formatColumnHeader('subject_preview', 'de')).toBe('Betreff-Vorschau');
    expect(formatColumnHeader('suppression_reason', 'de')).toBe('Unterdrückungsgrund');
    expect(formatColumnHeader('automation_name', 'de')).toBe('Automatisierung');
    expect(formatColumnHeader('trigger_type', 'de')).toBe('Auslöser');
    expect(formatColumnHeader('scheduled_for', 'de')).toBe('Geplant für');
    expect(formatColumnHeader('executed_at', 'de')).toBe('Ausgeführt am');
    expect(formatColumnHeader('skip_reason', 'de')).toBe('Übersprungsgrund');
  });

  it('AC-4: validates EMAIL_LOG_RETENTION_MONTHS (1..36, default 24) and resolves safely under SKIP_ENV_VALIDATION=true', async () => {
    const omitted = validateServerEnv(validBaseEnv);
    expect(omitted.EMAIL_LOG_RETENTION_MONTHS).toBe(24);

    const empty = validateServerEnv({ ...validBaseEnv, EMAIL_LOG_RETENTION_MONTHS: '   ' });
    expect(empty.EMAIL_LOG_RETENTION_MONTHS).toBe(24);

    for (const valid of ['1', '12', '24', '36']) {
      const parsed = validateServerEnv({ ...validBaseEnv, EMAIL_LOG_RETENTION_MONTHS: valid });
      expect(parsed.EMAIL_LOG_RETENTION_MONTHS).toBe(Number(valid));
    }

    for (const invalid of ['0', '37', '-1', '12.5', 'abc']) {
      expect(() =>
        validateServerEnv({ ...validBaseEnv, EMAIL_LOG_RETENTION_MONTHS: invalid }),
      ).toThrow(EnvValidationError);
    }

    // SKIP_ENV_VALIDATION=true proxy parity
    process.env.SKIP_ENV_VALIDATION = 'true';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/ownlight_test';
    delete process.env.EMAIL_LOG_RETENTION_MONTHS;
    expect(env.EMAIL_LOG_RETENTION_MONTHS).toBe(24);

    process.env.EMAIL_LOG_RETENTION_MONTHS = '18';
    expect(env.EMAIL_LOG_RETENTION_MONTHS).toBe(18);

    process.env.EMAIL_LOG_RETENTION_MONTHS = '12.5';
    expect(env.EMAIL_LOG_RETENTION_MONTHS).toBe(24);

    process.env.EMAIL_LOG_RETENTION_MONTHS = '99';
    expect(env.EMAIL_LOG_RETENTION_MONTHS).toBe(24);

    // .env.example parity
    const envExample = await fs.readFile(path.resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toContain('EMAIL_LOG_RETENTION_MONTHS=24');
  });

  it('AC-6: registers all 13 E8 audit actions without PII keys, 3 timeline event types with i18n keys, and §14 data inventory', async () => {
    const expectedActions = [
      'automation.created',
      'automation.updated',
      'automation.enabled',
      'automation.paused',
      'automation.deleted',
      'automation.executed',
      'automation.skipped',
      'automation.failed',
      'automation.run_cancelled',
      'automation.run_retried',
      'email.sent',
      'email.suppressed',
      'email.failed',
    ] as const;

    const forbiddenPiiKeys = [
      'email',
      'recipient_email',
      'to_email',
      'subject_preview',
      'body',
      'error_summary',
      'password',
      'signer_name',
    ];

    for (const action of expectedActions) {
      const allowed = ACTION_METADATA_ALLOWLIST.get(action);
      expect(allowed, `Missing audit action ${action}`).toBeDefined();
      for (const forbidden of forbiddenPiiKeys) {
        expect(allowed).not.toContain(forbidden);
      }

      // Verify validation rejects PII key in dev/test
      expect(() =>
        validateAndSanitizeMetadata(action, 'owner', { recipient_email: 'client@example.com' }),
      ).toThrow();
    }

    expect(
      validateAndSanitizeMetadata('email.sent', 'system', {
        email_message_id: '01920000-0000-7000-8000-000000000901',
        email_template_id: '01920000-0000-7000-8000-000000000601',
        template_version: 1,
        recipient_role: 'primary_contact',
        category: 'transactional',
        locale: 'en',
      }),
    ).toEqual({
      email_message_id: '01920000-0000-7000-8000-000000000901',
      email_template_id: '01920000-0000-7000-8000-000000000601',
      template_version: 1,
      recipient_role: 'primary_contact',
      category: 'transactional',
      locale: 'en',
    });

    // Timeline registry
    const timelineTypes = getAllTimelineEventTypes().map((t) => t.type);
    expect(timelineTypes).toContain('email.sent');
    expect(timelineTypes).toContain('automation.executed');
    expect(timelineTypes).toContain('automation.failed');

    expect(getTimelineEventType('email.sent')?.dataKeys).toEqual([
      'email_message_id',
      'template_id',
      'category',
    ]);
    expect(getTimelineEventType('automation.executed')?.dataKeys).toEqual([
      'automation_id',
      'automation_run_id',
      'trigger_type',
    ]);
    expect(getTimelineEventType('automation.failed')?.dataKeys).toEqual([
      'automation_id',
      'automation_run_id',
      'trigger_type',
    ]);

    // Check EN/DE message keys exist
    const enMessages = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'messages/en.json'), 'utf8'),
    ) as { clients: { timeline: { events: Record<string, string> } } };
    const deMessages = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'messages/de.json'), 'utf8'),
    ) as { clients: { timeline: { events: Record<string, string> } } };

    const enEvents = new Map(Object.entries(enMessages.clients.timeline.events));
    const deEvents = new Map(Object.entries(deMessages.clients.timeline.events));

    for (const key of ['email_sent', 'automation_executed', 'automation_failed']) {
      expect(enEvents.get(key)).toBeTruthy();
      expect(deEvents.get(key)).toBeTruthy();
    }

    // Check data-inventory.md
    const inventory = await fs.readFile(
      path.resolve(process.cwd(), 'docs/privacy/data-inventory.md'),
      'utf8',
    );
    expect(inventory).toContain('smtp_settings');
    expect(inventory).toContain('email_templates');
    expect(inventory).toContain('workflow_automations');
    expect(inventory).toContain('automation_runs');
    expect(inventory).toContain('email_messages');
  });
});
