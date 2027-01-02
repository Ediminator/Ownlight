import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

vi.mock('server-only', () => ({}));

import { AUTOMATION_TRIGGER_TYPES } from '@/server/db/schema/automations';
import { EMAIL_OUTBOX_KINDS } from '@/server/db/schema/email-outbox';
import {
  automationTriggerSpecSchema,
  createAutomationSchema,
  parseTriggerConfigForType,
} from '@/server/automations/schema';
import {
  createDefaultTriggerConfig,
  formatTriggerSummary,
  initialAutomationRuleFormData,
  buildCreateAutomationPayload,
} from '@/components/automations/automations-helpers';
import { EXPORT_COVERAGE_ALLOWLIST } from '@/server/privacy/export/allowlist';
import { ERASURE_COVERAGE_ALLOWLIST } from '@/server/privacy/erasure/allowlist';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, keyPath: string): unknown {
  let current: unknown = obj;
  for (const part of keyPath.split('.')) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

function makeTranslator(locale: 'en' | 'de') {
  const messages = locale === 'de' ? deMessages : enMessages;
  return (key: string, values?: Record<string, string | number | Date>): string => {
    const raw = getNestedValue(messages, `automations.${key}`);
    if (typeof raw !== 'string') {
      throw new Error(`Missing translation key: automations.${key} in locale ${locale}`);
    }
    let out = raw;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  };
}

describe('TASK-0117: Gallery Foundation Registries, Allowlists, Automations & Docs (AC-1, AC-3, AC-4, AC-5)', () => {
  it('AC-1: extends AUTOMATION_TRIGGER_TYPES and EMAIL_OUTBOX_KINDS with gallery members', () => {
    expect(AUTOMATION_TRIGGER_TYPES).toContain('gallery_delivery_ready');
    expect(EMAIL_OUTBOX_KINDS).toContain('gallery_ready');
    expect(EMAIL_OUTBOX_KINDS).toContain('gallery_proofing_submitted');
    expect(EMAIL_OUTBOX_KINDS).toContain('gallery_comment_owner');
  });

  it('AC-3: temporarily allowlists all 5 client-scoped E10 tables with TASK-0121 references', () => {
    const expectedTables = [
      'galleries',
      'gallery_assets',
      'gallery_selections',
      'gallery_comments',
      'gallery_access_sessions',
    ] as const;

    for (const table of expectedTables) {
      const exportEntry = EXPORT_COVERAGE_ALLOWLIST.find((e) => e.tableName === table);
      expect(exportEntry, `Missing export allowlist for ${table}`).toBeDefined();
      expect(exportEntry?.reason).toContain('TASK-0121');

      const erasureEntry = ERASURE_COVERAGE_ALLOWLIST.find((e) => e.tableName === table);
      expect(erasureEntry, `Missing erasure allowlist for ${table}`).toBeDefined();
      expect(erasureEntry?.reason).toContain('TASK-0121');
    }
  });

  it('AC-4: supports gallery_delivery_ready across automations schema, helpers, and EN/DE i18n', () => {
    expect(
      automationTriggerSpecSchema.safeParse({
        triggerType: 'gallery_delivery_ready',
        triggerConfig: {},
      }).success,
    ).toBe(true);

    expect(
      automationTriggerSpecSchema.safeParse({
        triggerType: 'gallery_delivery_ready',
        triggerConfig: { unexpectedField: true },
      }).success,
    ).toBe(false);

    expect(
      createAutomationSchema.safeParse({
        name: 'Gallery Ready Email',
        triggerType: 'gallery_delivery_ready',
        triggerConfig: {},
        actionsJson: [
          {
            type: 'send_email',
            templateId: '01920000-0000-7000-8000-000000000601',
            recipientMode: 'primary_contact',
          },
        ],
      }).success,
    ).toBe(true);

    expect(parseTriggerConfigForType('gallery_delivery_ready', {})).toEqual({});

    expect(createDefaultTriggerConfig('gallery_delivery_ready', [])).toEqual({});

    const tEn = makeTranslator('en');
    const tDe = makeTranslator('de');
    expect(tEn('triggers.gallery_delivery_ready')).toBeTruthy();
    expect(tDe('triggers.gallery_delivery_ready')).toBeTruthy();
    expect(
      formatTriggerSummary(
        { triggerType: 'gallery_delivery_ready', triggerConfig: {} },
        { stagesById: new Map(), t: tEn },
      ),
    ).toBe(tEn('triggers.summary.galleryDeliveryReady'));
    expect(
      formatTriggerSummary(
        { triggerType: 'gallery_delivery_ready', triggerConfig: {} },
        { stagesById: new Map(), t: tDe },
      ),
    ).toBe(tDe('triggers.summary.galleryDeliveryReady'));

    const form = initialAutomationRuleFormData(
      {
        id: '01920000-0000-7000-8000-000000000703',
        name: 'Gallery Delivery',
        description: null,
        isEnabled: false,
        triggerType: 'gallery_delivery_ready',
        triggerConfig: {},
        projectTypeFilter: null,
        actionsJson: [
          {
            type: 'send_email',
            templateId: '01920000-0000-7000-8000-000000000601',
            recipientMode: 'primary_contact',
          },
        ],
        isSystem: true,
        pausedAt: null,
        lastTriggeredAt: null,
        createdAt: new Date('2027-01-01T00:00:00Z'),
        updatedAt: new Date('2027-01-01T00:00:00Z'),
      },
      { stages: [], emailTemplates: [] },
    );
    expect(form.triggerType).toBe('gallery_delivery_ready');
    expect(buildCreateAutomationPayload(form)).toMatchObject({
      triggerType: 'gallery_delivery_ready',
      triggerConfig: {},
    });
  });

  it('AC-5: commits ADR-0023 as Accepted, updates ADR-0009 cross-reference, and adds data-inventory.md §16', async () => {
    const adr0023 = await fs.readFile(
      path.resolve(
        process.cwd(),
        'docs/architecture/adr/0023-gallery-video-delivery-and-proofing.md',
      ),
      'utf8',
    );
    expect(adr0023).toContain('Status: Accepted');
    expect(adr0023).toContain('D1(a)');
    expect(adr0023).toContain('D8(c)');
    expect(adr0023).toContain('D10(a)');

    const adr0009 = await fs.readFile(
      path.resolve(process.cwd(), 'docs/architecture/adr/0009-object-storage-dev.md'),
      'utf8',
    );
    expect(adr0009).toContain('ADR-0023');
    expect(adr0009).toContain('src/server/storage/driver.ts');

    const inventory = await fs.readFile(
      path.resolve(process.cwd(), 'docs/privacy/data-inventory.md'),
      'utf8',
    );
    expect(inventory).toContain('## 16.');
    for (const table of [
      'galleries',
      'gallery_collections',
      'gallery_assets',
      'gallery_upload_sessions',
      'gallery_selections',
      'gallery_comments',
      'gallery_access_sessions',
      'storage_deletion_outbox',
      'email_outbox.gallery_id',
    ]) {
      expect(inventory).toContain(table);
    }
    expect(inventory).toContain('Art. 15(4)');
    expect(inventory).toContain('KUG § 22');
  });
});
