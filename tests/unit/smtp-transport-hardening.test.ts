import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type net from 'node:net';
import type { Transporter, SendMailOptions } from 'nodemailer';

vi.mock('server-only', () => ({}));

import {
  getMailTransporter,
  resetMailTransporter,
  setTestTransporter,
  sendEmail,
  validateHeaderValue,
  buildNodemailerTransportOptions,
  computeSmtpConfigFingerprint,
  type SendEmailOptions,
} from '@/server/auth/email';
import { resolveEnvSmtpConfig } from '@/server/email/smtp-resolver';
import { sanitizeSmtpError } from '@/server/email/smtp-config';
import { SmtpSsrfError } from '@/server/email/smtp-ssrf';
import { env, resetEnvCache } from '@/env';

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

  it('AC-1 / I3-CI-01 & I3-CI-02: resolveEnvSmtpConfig and sendEmail handle SKIP_ENV_VALIDATION=true with unset SMTP_FROM and string SMTP_PORT=465', async () => {
    process.env.SKIP_ENV_VALIDATION = 'true';
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
    delete process.env.SMTP_SECURE;
    process.env.SMTP_PORT = '465';

    expect(env.SMTP_PORT).toBe(465);
    expect(typeof env.SMTP_PORT).toBe('number');

    const resolved = resolveEnvSmtpConfig();
    expect(resolved.host).toBe('127.0.0.1');
    expect(resolved.port).toBe(465);
    expect(resolved.securityMode).toBe('tls');
    expect(resolved.fromEmail).toBe('noreply@example.com');

    const sent: SendMailOptions[] = [];
    const mockTransporter = {
      sendMail: (opts: SendMailOptions) => {
        sent.push(opts);
        return Promise.resolve({ messageId: 'ci-skip-env-msg' });
      },
    } as unknown as Transporter;

    await sendEmail({
      to: 'client@example.com',
      subject: 'CI Env Fallback Test',
      text: 'Body',
      transporter: mockTransporter,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.from).toBe('noreply@example.com');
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

  it('AC-1 / CodeQL-56: changing SMTP_PASSWORD invalidates and rebuilds getMailTransporter() without hashing passwords in computeSmtpConfigFingerprint()', async () => {
    process.env.SMTP_USER = 'studio-user';
    process.env.SMTP_PASSWORD = 'initial-smtp-password-1';

    const fp1 = computeSmtpConfigFingerprint(resolveEnvSmtpConfig(), false, false);
    const t1 = await getMailTransporter();
    const t1Cached = await getMailTransporter();
    expect(t1Cached).toBe(t1);

    process.env.SMTP_PASSWORD = 'rotated-smtp-password-2';
    const fp2 = computeSmtpConfigFingerprint(resolveEnvSmtpConfig(), false, false);
    expect(fp2).toBe(fp1);

    const t2 = await getMailTransporter();
    expect(t2).not.toBe(t1);

    delete process.env.SMTP_PASSWORD;
    const t3 = await getMailTransporter();
    expect(t3).not.toBe(t2);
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
    expect(tlsOpts.tls).toEqual({ rejectUnauthorized: true, servername: 'smtp.example.com' });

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
    expect(starttlsOpts.tls).toEqual({ rejectUnauthorized: true, servername: 'smtp.example.com' });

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

  it('AC-3 / I1-S02: pins DB transport to validated IP with tls.servername and blocks DNS-rebinding TOCTOU in getSocket before net.connect', async () => {
    let currentResolvedIp = '93.184.216.34';
    const connectCalls: { host: string; port: number }[] = [];

    const mockConnect = (opts: { host: string; port: number }) => {
      connectCalls.push(opts);
      const fakeSocket = new EventEmitter() as unknown as net.Socket & { destroy: () => void };
      fakeSocket.destroy = vi.fn();
      setImmediate(() => {
        (fakeSocket as unknown as EventEmitter).emit('connect');
      });
      return fakeSocket;
    };

    const transportOpts = buildNodemailerTransportOptions(
      {
        source: 'db',
        host: 'smtp.example.com',
        resolvedAddresses: ['93.184.216.34'],
        port: 587,
        securityMode: 'starttls',
        fromEmail: 'studio@example.com',
      },
      true,
      false,
      {
        lookup: () => Promise.resolve([{ address: currentResolvedIp, family: 4 }]),
        connect: mockConnect,
      },
    );

    // Pinned IP + preserved SNI servername
    expect(transportOpts.host).toBe('93.184.216.34');
    expect(transportOpts.tls?.servername).toBe('smtp.example.com');
    expect(typeof transportOpts.getSocket).toBe('function');

    const invokeGetSocket = () =>
      new Promise<{ connection?: unknown }>((resolve, reject) => {
        transportOpts.getSocket?.(transportOpts, (err, socketOpts) => {
          if (err) {
            reject(err);
          } else {
            resolve(socketOpts as { connection?: unknown });
          }
        });
      });

    // 1. Happy path connects strictly to validated IP, never hostname
    const happyResult = await invokeGetSocket();
    expect(happyResult.connection).toBeDefined();
    expect(connectCalls).toEqual([{ host: '93.184.216.34', port: 587 }]);

    // 2. DNS rebinding switches to cloud metadata 169.254.169.254 -> fails closed BEFORE connect
    currentResolvedIp = '169.254.169.254';
    await expect(invokeGetSocket()).rejects.toThrow(SmtpSsrfError);
    expect(connectCalls).toHaveLength(1);

    // 3. DNS rebinding switches to loopback 127.0.0.1 -> fails closed BEFORE connect
    currentResolvedIp = '127.0.0.1';
    await expect(invokeGetSocket()).rejects.toThrow(SmtpSsrfError);
    expect(connectCalls).toHaveLength(1);

    // 4. DNS lookup failure at socket connect time -> fails closed BEFORE connect
    const failingDnsOpts = buildNodemailerTransportOptions(
      {
        source: 'db',
        host: 'smtp.example.com',
        resolvedAddresses: ['93.184.216.34'],
        port: 587,
        securityMode: 'starttls',
        fromEmail: 'studio@example.com',
      },
      true,
      false,
      {
        lookup: () => Promise.reject(new Error('ENOTFOUND')),
        connect: mockConnect,
      },
    );
    await expect(
      new Promise((resolve, reject) => {
        failingDnsOpts.getSocket?.(failingDnsOpts, (err, res) => {
          if (err) reject(err);
          else resolve(res);
        });
      }),
    ).rejects.toThrow(SmtpSsrfError);
    expect(connectCalls).toHaveLength(1);
  });

  it('I1-S03: sanitizeSmtpError uses capturing group and emits matched keyword instead of literal $1', () => {
    const res = sanitizeSmtpError(
      new Error(
        'SMTP auth failed: password=my_secret_pw token:tok_12345 user=owner@example.com at https://internal.example.com/path',
      ),
    );
    expect(res.summary).not.toContain('$1');
    expect(res.summary).not.toContain('my_secret_pw');
    expect(res.summary).not.toContain('tok_12345');
    expect(res.summary).not.toContain('owner@example.com');
    expect(res.summary).not.toContain('https://internal.example.com');
    expect(res.summary).toContain('password=[REDACTED]');
    expect(res.summary).toContain('token=[REDACTED]');
    expect(res.summary).toContain('[REDACTED_EMAIL]');
    expect(res.summary).toContain('[REDACTED_URL]');
  });
});
