import { describe, it, expect } from 'vitest';
import {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_TOKENS_SET,
  resolveContractMergeFields,
} from '@/lib/contracts/merge-tokens';
import {
  createEmailTemplateSchema,
  updateEmailTemplateActionSchema,
  duplicateEmailTemplateActionSchema,
  archiveEmailTemplateActionSchema,
  previewEmailTemplateSchema,
} from '@/server/email/templates-schema';

describe('TASK-0097: Email Templates Schema & Merge Token Allowlist (AC-1, AC-6)', () => {
  it('AC-1: ALLOWLISTED_MERGE_TOKENS includes project.stage, questionnaire.title, and questionnaire.due_date without breaking contract merge', () => {
    expect(ALLOWLISTED_TOKENS_SET.has('project.stage')).toBe(true);
    expect(ALLOWLISTED_TOKENS_SET.has('questionnaire.title')).toBe(true);
    expect(ALLOWLISTED_TOKENS_SET.has('questionnaire.due_date')).toBe(true);
    expect(ALLOWLISTED_MERGE_TOKENS).toContain('project.stage');
    expect(ALLOWLISTED_MERGE_TOKENS).toContain('questionnaire.title');
    expect(ALLOWLISTED_MERGE_TOKENS).toContain('questionnaire.due_date');

    // Contract merge behavior remains HTML-escaped and unchanged
    const res = resolveContractMergeFields('Stage: {{project.stage}} — {{client.name}}', {
      project: { stage: 'Booked & Confirmed' },
      client: { name: 'Emma & Liam' },
    });
    expect(res.renderedText).toBe('Stage: Booked &amp; Confirmed — Emma &amp; Liam');
  });

  it('AC-6: rejects oversized body (> 20,000 chars), invalid category, invalid slug, blank bodies, and unknown extra properties', () => {
    const validPayload = {
      slug: 'welcome-email',
      name: 'Welcome Email',
      category: 'transactional' as const,
      description: 'Greeting sent after booking',
      subjectEn: 'Welcome {{client.name}}',
      subjectDe: 'Willkommen {{client.name}}',
      bodyEn: 'Hello {{client.name}}!',
      bodyDe: 'Hallo {{client.name}}!',
      includeHtmlPart: true,
    };

    expect(createEmailTemplateSchema.safeParse(validPayload).success).toBe(true);

    // Blank whitespace-only body fails
    expect(
      createEmailTemplateSchema.safeParse({
        ...validPayload,
        bodyEn: '   \n  ',
      }).success,
    ).toBe(false);

    // Oversized body > 20,000 chars
    const oversized = createEmailTemplateSchema.safeParse({
      ...validPayload,
      bodyEn: 'a'.repeat(20001),
    });
    expect(oversized.success).toBe(false);

    // Invalid category
    const badCategory = createEmailTemplateSchema.safeParse({
      ...validPayload,
      category: 'spam',
    });
    expect(badCategory.success).toBe(false);

    // Invalid slug (uppercase, spaces, double hyphens, leading hyphen)
    for (const badSlug of ['BadSlug', 'bad slug', '-bad', 'bad-', 'bad--slug', 'bad_slug']) {
      const res = createEmailTemplateSchema.safeParse({
        ...validPayload,
        slug: badSlug,
      });
      expect(res.success, `Expected slug "${badSlug}" to fail`).toBe(false);
    }

    // Strict mode rejects unknown keys (e.g. caller trying to inject isSystem: true)
    const injectedIsSystem = createEmailTemplateSchema.safeParse({
      ...validPayload,
      isSystem: true,
    });
    expect(injectedIsSystem.success).toBe(false);

    // Update schema rejects version or unknown fields
    const injectedVersion = updateEmailTemplateActionSchema.safeParse({
      id: '01920000-0000-7000-8000-000000000601',
      name: 'Updated',
      version: 99,
    });
    expect(injectedVersion.success).toBe(false);
  });

  it('AC-6: validates duplicate, archive, and preview schemas strictly', () => {
    expect(
      duplicateEmailTemplateActionSchema.safeParse({
        id: '01920000-0000-7000-8000-000000000601',
      }).success,
    ).toBe(true);

    expect(
      duplicateEmailTemplateActionSchema.safeParse({
        id: 'not-a-uuid',
      }).success,
    ).toBe(false);

    expect(
      archiveEmailTemplateActionSchema.safeParse({
        id: '01920000-0000-7000-8000-000000000601',
      }).success,
    ).toBe(true);

    expect(
      previewEmailTemplateSchema.safeParse({
        subjectEn: 'Subject EN',
        subjectDe: 'Betreff DE',
        bodyEn: 'Body EN',
        bodyDe: 'Text DE',
        includeHtmlPart: false,
        sampleData: {
          client: { name: 'Emma & Liam' },
          project: { title: 'Wedding', stage: 'Booked' },
          questionnaire: { title: 'Timeline', due_date: '2026-08-01' },
        },
      }).success,
    ).toBe(true);

    // TemplateId-only preview passes
    expect(
      previewEmailTemplateSchema.safeParse({
        templateId: '01920000-0000-7000-8000-000000000601',
      }).success,
    ).toBe(true);

    // Missing both templateId and inline subject/body fails validation on all 4 fields
    const missingInline = previewEmailTemplateSchema.safeParse({});
    expect(missingInline.success).toBe(false);
    if (!missingInline.success) {
      const paths = missingInline.error.issues.map((i) => i.path.join('.'));
      expect(paths).toContain('subjectEn');
      expect(paths).toContain('subjectDe');
      expect(paths).toContain('bodyEn');
      expect(paths).toContain('bodyDe');
    }

    // Oversized preview body > 20,000 fails
    expect(
      previewEmailTemplateSchema.safeParse({
        subjectEn: 'Sub',
        subjectDe: 'Sub',
        bodyEn: 'x'.repeat(20001),
        bodyDe: 'Text',
      }).success,
    ).toBe(false);
  });
});
