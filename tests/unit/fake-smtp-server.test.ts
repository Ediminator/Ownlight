import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHeaderBlock, parseRawSmtpMessage } from '../helpers/fake-smtp-server';

describe('FakeSmtpServer MIME parser security regression (TASK-0105 / I1-CI01)', () => {
  it('I1-CI01: parseHeaderBlock returns a Map and ignores prototype-pollution keys on Object.prototype', () => {
    const rawHeaderBlock = [
      'Subject: Update for Emma & Liam',
      '__proto__: polluted-value',
      'constructor: polluted-ctor',
      'prototype: polluted-proto',
      'Auto-Submitted: auto-generated',
    ].join('\r\n');

    const headers = parseHeaderBlock(rawHeaderBlock);

    expect(headers).toBeInstanceOf(Map);
    expect(headers.get('subject')).toBe('Update for Emma & Liam');
    expect(headers.get('auto-submitted')).toBe('auto-generated');
    expect(headers.get('__proto__')).toBe('polluted-value');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  it('I1-CI01: parseRawSmtpMessage parses multipart MIME using Map headers without Object.assign property injection', () => {
    const rawMessage = [
      'Subject: =?UTF-8?Q?Emma_=26_Liam?=',
      'Auto-Submitted: auto-generated',
      '__proto__: ignored-on-prototype',
      'Content-Type: multipart/alternative; boundary="e8-boundary"',
      '',
      '--e8-boundary',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hello Emma & Liam',
      '--e8-boundary',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello Emma &amp; Liam</p>',
      '--e8-boundary--',
    ].join('\r\n');

    const parsed = parseRawSmtpMessage('studio@example.org', ['client@example.com'], rawMessage);
    expect(parsed.headers).toBeInstanceOf(Map);
    expect(parsed.headers.get('auto-submitted')).toBe('auto-generated');
    expect(parsed.subject).toBe('Emma & Liam');
    expect(parsed.text).toBe('Hello Emma & Liam');
    expect(parsed.html).toBe('<p>Hello Emma &amp; Liam</p>');

    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, '../helpers/fake-smtp-server.ts'),
      'utf8',
    );
    expect(source).not.toContain('Object.assign(');
  });
});
