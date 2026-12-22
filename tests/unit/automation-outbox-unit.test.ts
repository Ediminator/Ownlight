import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  getAutomationEmailHeaders,
  renderAutomationEmailContent,
} from '@/server/email/automation-outbox';
import { sanitizeOutboxError } from '@/server/email/outbox-processor';
import {
  calculateNextAttemptDate,
  isTerminalRetry,
  MAX_RETRY_ATTEMPTS,
} from '@/server/jobs/backoff';

describe('TASK-0100: Automation Email Outbox Unit Tests (AC-1, AC-2)', () => {
  it('AC-1: getAutomationEmailHeaders returns RFC 3834 auto-submitted headers', () => {
    const headers = getAutomationEmailHeaders();
    expect(headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
    });
  });

  it('AC-1: renderAutomationEmailContent renders unescaped plain text and subject without HTML entities, plus optional tracking-free HTML', () => {
    const rendered = renderAutomationEmailContent({
      subjectTemplate: 'Hello {{client.name}} — {{project.title}}\r\nInjected',
      bodyTemplate:
        'Dear {{client.name}},\n\nSee details at [Client Info](https://example.com/info).\n- Item 1',
      data: {
        client: { name: 'Emma & Liam' },
        project: { title: "O'Connor Wedding" },
      },
      category: 'transactional',
      locale: 'en',
      studioName: 'Lumos & Co',
      includeHtmlPart: true,
    });

    expect(rendered.subject).toBe("Hello Emma & Liam — O'Connor Wedding Injected");
    expect(rendered.subject).not.toContain('&amp;');
    expect(rendered.subject).not.toContain('&#39;');
    expect(rendered.text).toContain('Dear Emma & Liam,');
    expect(rendered.text).not.toContain('&amp;');
    expect(rendered.text).not.toContain('reply to this email');
    expect(rendered.html).toBeDefined();
    expect(rendered.html).toContain('Emma &amp; Liam');
    expect(rendered.html).toContain('<a href="https://example.com/info"');
    expect(rendered.html).not.toContain('<img');
    expect(rendered.html).not.toContain('<script');

    const plainOnly = renderAutomationEmailContent({
      subjectTemplate: 'Plain {{client.name}}',
      bodyTemplate: 'Hello {{client.name}}',
      data: { client: { name: 'Emma & Liam' } },
      category: 'transactional',
      locale: 'en',
      studioName: 'Lumos & Co',
      includeHtmlPart: false,
    });
    expect(plainOnly.html).toBeUndefined();
    expect(plainOnly.text).toBe('Hello Emma & Liam');
  });

  it('AC-2: renderAutomationEmailContent appends localized EN and DE reply-to opt-out footer for marketing templates (A4)', () => {
    const enRendered = renderAutomationEmailContent({
      subjectTemplate: 'Mini Sessions for {{client.name}}',
      bodyTemplate: 'Book your autumn mini session!',
      data: { client: { name: 'Emma & Liam' } },
      category: 'marketing',
      locale: 'en',
      studioName: 'Lumos Studio',
      includeHtmlPart: true,
    });

    expect(enRendered.text).toContain('simply reply to this email');
    expect(enRendered.html).toContain('simply reply to this email');

    const deRendered = renderAutomationEmailContent({
      subjectTemplate: 'Herbst-Aktion für {{client.name}}',
      bodyTemplate: 'Sichere dir jetzt deinen Termin!',
      data: { client: { name: 'Emma & Liam' } },
      category: 'marketing',
      locale: 'de',
      studioName: 'Lumos Fotostudio',
      includeHtmlPart: true,
    });

    expect(deRendered.text).toContain('antworten Sie einfach auf diese E-Mail');
    expect(deRendered.html).toContain('antworten Sie einfach auf diese E-Mail');
  });

  it('AC-1: transient retry backoff respects MAX_RETRY_ATTEMPTS = 5 and sanitizeOutboxError redacts PII and secrets', () => {
    expect(MAX_RETRY_ATTEMPTS).toBe(5);
    expect(isTerminalRetry(1)).toBe(false);
    expect(isTerminalRetry(4)).toBe(false);
    expect(isTerminalRetry(5)).toBe(true);

    const baseNow = new Date('2026-12-22T10:00:00.000Z');
    const attempt1 = calculateNextAttemptDate(1, { now: baseNow, randomFn: () => 0 });
    const attempt3 = calculateNextAttemptDate(3, { now: baseNow, randomFn: () => 0 });
    expect(attempt1.getTime()).toBe(baseNow.getTime() + 1000);
    expect(attempt3.getTime()).toBe(baseNow.getTime() + 4000);

    const sanitized = sanitizeOutboxError(
      '550 relay rejected emma@example.com via https://smtp.example.com/auth password=supersecret',
      'SmtpTransportError',
    );
    expect(sanitized).not.toContain('emma@example.com');
    expect(sanitized).not.toContain('https://smtp.example.com/auth');
    expect(sanitized).not.toContain('supersecret');
    expect(sanitized).toContain('[REDACTED_EMAIL]');
    expect(sanitized).toContain('[REDACTED_URL]');
    expect(sanitizeOutboxError('', 'ECONNREFUSED')).toBe('ECONNREFUSED');
  });
});
