import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Transporter, SendMailOptions } from 'nodemailer';

vi.mock('server-only', () => ({}));

import {
  getMailTransporter,
  resetMailTransporter,
  setTestTransporter,
  sendEmail,
  validateHeaderValue,
  buildNodemailerTransportOptions,
  type SendEmailOptions,
} from '@/server/auth/email';
import { resolveEnvSmtpConfig } from '@/server/email/smtp-resolver';
import { resetEnvCache } from '@/env';

describe('TASK-0096 AC-1 & AC-4: Hardened Mail Transport, Fingerprint Cache & Header Injection Guards', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetEnvCache();
    setTestTransporter(null);
    resetMailTransporter();
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_FROM = 'studio@example.com';
    delete process.env.SMTP_SECURE;
    delete process.env.SMTP_ALLOW_PRIVATE_HOSTS;
    delete process.env.DATABASE_URL;
    delete process.env.USE_PGLITE;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
    setTestTransporter(null);
    resetMailTransporter();
  });

  it('AC-1: resolveEnvSmtpConfig honours SMTP_SECURE=true and SMTP_SECURE=false', () => {
    process.env.SMTP_SECURE = 'true';
    process.env.SMTP_PORT = '587';
    expect(resolveEnvSmtpConfig().securityMode).toBe('tls');

    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_PORT = '465';
    expect(resolveEnvSmtpConfig().securityMode).toBe('starttls');

    delete process.env.SMTP_SECURE;
    process.env.SMTP_PORT = '465';
    expect(resolveEnvSmtpConfig().securityMode).toBe('tls');

    process.env.SMTP_PORT = '1025';
    expect(resolveEnvSmtpConfig().securityMode).toBe('none');
  });

  it('AC-1: getMailTransporter caches by config fingerprint and rebuilds on config change or resetMailTransporter()', async () => {
    const t1 = await getMailTransporter();
    const t2 = await getMailTransporter();
    expect(t1).toBe(t2);

    // Changing env config changes the fingerprint and rebuilds immediately
    process.env.SMTP_PORT = '2525';
    const t3 = await getMailTransporter();
    expect(t3).not.toBe(t1);

    // Explicit reset forces fresh transporter even with identical config
    resetMailTransporter();
    const t4 = await getMailTransporter();
    expect(t4).not.toBe(t3);
  });

  it('AC-4: buildNodemailerTransportOptions enforces timeouts, TLS policy, and rejects none mode in production', () => {
    const tlsOpts = buildNodemailerTransportOptions(
      {
        source: 'db',
        host: 'smtp.example.com',
        port: 465,
        securityMode: 'tls',
        fromEmail: 'studio@example.com',
      },
      true,
      false,
    );
    expect(tlsOpts.secure).toBe(true);
    expect(tlsOpts.connectionTimeout).toBe(10_000);
    expect(tlsOpts.greetingTimeout).toBe(10_000);
    expect(tlsOpts.socketTimeout).toBe(15_000);
    expect(tlsOpts.tls).toEqual({ rejectUnauthorized: true });

    const starttlsOpts = buildNodemailerTransportOptions(
      {
        source: 'db',
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        fromEmail: 'studio@example.com',
      },
      true,
      false,
    );
    expect(starttlsOpts.secure).toBe(false);
    expect(starttlsOpts.requireTLS).toBe(true);
    expect(starttlsOpts.tls).toEqual({ rejectUnauthorized: true });

    expect(() =>
      buildNodemailerTransportOptions(
        {
          source: 'db',
          host: 'smtp.example.com',
          port: 25,
          securityMode: 'none',
          fromEmail: 'studio@example.com',
        },
        true,
        false,
      ),
    ).toThrow(/not permitted in production/i);

    const allowedPrivateNone = buildNodemailerTransportOptions(
      {
        source: 'db',
        host: '127.0.0.1',
        port: 1025,
        securityMode: 'none',
        fromEmail: 'studio@example.com',
      },
      true,
      true,
    );
    expect(allowedPrivateNone.secure).toBe(false);
    expect(allowedPrivateNone.ignoreTLS).toBe(true);
  });

  it('AC-4: sendEmail rejects CR, LF, and null bytes across from, replyTo, to, subject, and headers before calling Nodemailer', async () => {
    const sendMailSpy = vi.fn().mockResolvedValue({ messageId: 'ok' });
    const spyTransporter = { sendMail: sendMailSpy } as unknown as Transporter;

    const payloads: SendEmailOptions[] = [
      {
        from: 'studio@example.com\r\nBcc: attacker@example.org',
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        replyTo: 'reply@example.com\nCc: attacker@example.org',
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        replyTo: { address: 'reply@example.com', name: 'Studio\x00Evil' },
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        to: { address: 'client@example.com', name: 'Client\r\nEvil' },
        subject: 'Hello',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        to: 'client@example.com',
        subject: 'Hello\r\nBcc: attacker@example.org',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        to: 'client@example.com',
        subject: 'Hello\x00World',
        text: 'Body',
        transporter: spyTransporter,
      },
      {
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        headers: { 'X-Custom\r\nInjected': 'value' },
        transporter: spyTransporter,
      },
      {
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        headers: { 'X-Custom': 'ok\nBcc: evil@example.org' },
        transporter: spyTransporter,
      },
      {
        to: 'client@example.com',
        subject: 'Hello',
        text: 'Body',
        headers: { 'X-Custom': 'ok\x00null' },
        transporter: spyTransporter,
      },
    ];

    for (const payload of payloads) {
      await expect(sendEmail(payload)).rejects.toThrow();
    }

    expect(sendMailSpy).not.toHaveBeenCalled();
    expect(() => validateHeaderValue('Bad\rValue', 'test')).toThrow();
  });

  it('AC-4: sendEmail forwards valid from, replyTo, subject, and headers to Nodemailer', async () => {
    const sent: SendMailOptions[] = [];
    const spyTransporter = {
      sendMail: (opts: SendMailOptions) => {
        sent.push(opts);
        return Promise.resolve({ messageId: 'msg-1' });
      },
    } as unknown as Transporter;

    await sendEmail({
      from: 'Studio Lumos <studio@example.com>',
      replyTo: { address: 'reply@example.com', name: 'Studio Lumos' },
      to: 'client@example.com',
      subject: 'Shoot Confirmation',
      text: 'See you soon.',
      html: '<p>See you soon.</p>',
      headers: {
        'Auto-Submitted': 'auto-generated',
        'X-Auto-Response-Suppress': 'All',
      },
      transporter: spyTransporter,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.replyTo).toEqual({ address: 'reply@example.com', name: 'Studio Lumos' });
    expect(sent[0]?.html).toBe('<p>See you soon.</p>');
    expect(sent[0]?.headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      'X-Auto-Response-Suppress': 'All',
    });

    await sendEmail({
      replyTo: 'plain-reply@example.com',
      to: { address: 'client2@example.com', name: 'Client Two' },
      subject: 'Second Test',
      text: 'Body',
      transporter: spyTransporter,
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.replyTo).toBe('plain-reply@example.com');
  });

  it('AC-4: validateHeaderValue and sendEmail reject non-string values, empty header names, and oversized/malformed recipients', async () => {
    const spyTransporter = {
      sendMail: vi.fn().mockResolvedValue({ messageId: 'ok' }),
    } as unknown as Transporter;

    expect(() => validateHeaderValue(123 as unknown as string, 'subject')).toThrow(
      /must be a string/,
    );

    await expect(
      sendEmail({
        to: 'not-an-email',
        subject: 'Hi',
        text: 'Body',
        transporter: spyTransporter,
      }),
    ).rejects.toThrow(/format/);

    await expect(
      sendEmail({
        to: `${'a'.repeat(250)}@example.com`,
        subject: 'Hi',
        text: 'Body',
        transporter: spyTransporter,
      }),
    ).rejects.toThrow(/254/);

    await expect(
      sendEmail({
        to: 'client@example.com',
        subject: 'Hi',
        text: 'Body',
        headers: { 'Bad:Header': 'val' },
        transporter: spyTransporter,
      }),
    ).rejects.toThrow(/header name/);

    await expect(
      sendEmail({
        to: '',
        subject: 'Hi',
        text: 'Body',
        transporter: spyTransporter,
      }),
    ).rejects.toThrow(/missing or not a string/);
  });

  it('AC-1 & AC-4: sendEmail uses getMailTransporter() when no transporter override is given and honours test override', async () => {
    const captured: SendMailOptions[] = [];
    setTestTransporter({
      sendMail: (opts: SendMailOptions) => {
        captured.push(opts);
        return Promise.resolve({ messageId: 'via-override' });
      },
    } as unknown as Transporter);

    await sendEmail({
      to: { address: 'client@example.com' },
      subject: 'Auto Transport',
      text: 'Delivered via test override',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.from).toBe('studio@example.com');
  });
});
