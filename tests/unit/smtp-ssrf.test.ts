import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { validateSmtpHostAndPort, SmtpSsrfError, type DnsLookupFn } from '@/server/email/smtp-ssrf';

describe('TASK-0096 AC-3: SMTP SSRF and Port Guard', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.SMTP_ALLOW_PRIVATE_HOSTS;
    Reflect.set(process.env, 'NODE_ENV', 'production');
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('AC-3: always rejects cloud metadata and link-local addresses even when SMTP_ALLOW_PRIVATE_HOSTS=true', async () => {
    process.env.SMTP_ALLOW_PRIVATE_HOSTS = 'true';

    const alwaysBlockedHosts = [
      '169.254.169.254',
      '169.254.0.1',
      'fe80::1',
      '[fe80::1]',
      'fe80::1%eth0',
      'febf::1234',
      '0.0.0.0',
      '0.1.2.3',
      '::',
      '[::]',
      '224.0.0.1',
      '239.255.255.250',
      '255.255.255.255',
      'ff02::1',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:a9fe:a9fe',
      '::ffff:0.0.0.0',
    ];

    for (const host of alwaysBlockedHosts) {
      await expect(
        validateSmtpHostAndPort(host, 587, { allowPrivateHosts: true, resolveDns: false }),
        `Expected ${host} to be rejected even with allowPrivateHosts=true`,
      ).rejects.toThrow(SmtpSsrfError);
    }
  });

  it('AC-3: rejects malformed host inputs containing schemes, paths, credentials, whitespace, ports, or control chars', async () => {
    const malformedHosts = [
      '',
      '   ',
      'smtp://smtp.example.com',
      'https://smtp.example.com',
      'smtp.example.com/relay',
      'smtp.example.com?foo=bar',
      'smtp.example.com#frag',
      'user:pass@smtp.example.com',
      'smtp.example.com:587',
      ' smtp.example.com',
      'smtp.example.com ',
      'smtp .example.com',
      'smtp.example.com\r\n',
      'smtp.example.com\n',
      'smtp.example.com\x00',
    ];

    for (const host of malformedHosts) {
      await expect(
        validateSmtpHostAndPort(host, 587, { allowPrivateHosts: true, resolveDns: false }),
        `Expected malformed host ${JSON.stringify(host)} to be rejected`,
      ).rejects.toThrow(SmtpSsrfError);
    }
  });

  it('AC-3: rejects loopback, RFC 1918, CGNAT, ULA, single-label, and internal suffixes when SMTP_ALLOW_PRIVATE_HOSTS !== true', async () => {
    const privateHosts = [
      'localhost',
      'localhost.',
      'mail.localhost',
      '127.0.0.1',
      '127.0.1.1',
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '10.0.0.5',
      '10.255.255.254',
      '::ffff:10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '100.64.0.1',
      'fc00::1',
      'fd12:3456:789a::1',
      'smtp.example.local',
      'smtp.example.local.',
      'mail.internal',
      'relay.lan',
      '1.0.0.127.in-addr.arpa',
      'mailpit',
    ];

    for (const host of privateHosts) {
      await expect(
        validateSmtpHostAndPort(host, 587, { resolveDns: false }),
        `Expected private host ${host} to be rejected by default`,
      ).rejects.toThrow(SmtpSsrfError);
    }
  });

  it('AC-3: rejects disallowed ports and restricts port 1025 in production unless private hosts allowed', async () => {
    const disallowedPorts = [0, -1, 22, 23, 80, 443, 3306, 5432, 6379, 8025, 65536, 587.5];

    for (const port of disallowedPorts) {
      await expect(
        validateSmtpHostAndPort('smtp.example.com', port, {
          allowPrivateHosts: true,
          resolveDns: false,
        }),
        `Expected port ${String(port)} to be rejected`,
      ).rejects.toThrow(SmtpSsrfError);
    }

    // Port 1025 rejected in production when SMTP_ALLOW_PRIVATE_HOSTS !== 'true'
    await expect(
      validateSmtpHostAndPort('smtp.example.com', 1025, {
        isProduction: true,
        allowPrivateHosts: false,
        resolveDns: false,
      }),
    ).rejects.toThrow(SmtpSsrfError);

    // Port 1025 allowed in non-production
    await expect(
      validateSmtpHostAndPort('smtp.example.com', 1025, {
        isProduction: false,
        allowPrivateHosts: false,
        resolveDns: false,
      }),
    ).resolves.toMatchObject({ host: 'smtp.example.com', port: 1025 });
  });

  it('AC-3: blocks hostnames whose DNS resolution points to loopback, private, or metadata IPs', async () => {
    const rebindToLoopback: DnsLookupFn = () =>
      Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
    await expect(
      validateSmtpHostAndPort('rebind.example.com', 587, { lookup: rebindToLoopback }),
    ).rejects.toThrow(SmtpSsrfError);

    const rebindToMetadata: DnsLookupFn = () =>
      Promise.resolve([{ address: '169.254.169.254', family: 4 }]);
    await expect(
      validateSmtpHostAndPort('metadata-rebind.example.com', 587, {
        allowPrivateHosts: true,
        lookup: rebindToMetadata,
      }),
    ).rejects.toThrow(SmtpSsrfError);

    const rebindToMappedPrivate: DnsLookupFn = () =>
      Promise.resolve([{ address: '::ffff:10.0.0.1', family: 6 }]);
    await expect(
      validateSmtpHostAndPort('mapped-rebind.example.com', 587, {
        lookup: rebindToMappedPrivate,
      }),
    ).rejects.toThrow(SmtpSsrfError);
  });

  it('AC-3: allows public SMTP hosts on allowed ports and allows loopback/1025 when SMTP_ALLOW_PRIVATE_HOSTS=true', async () => {
    const publicLookup: DnsLookupFn = () =>
      Promise.resolve([{ address: '93.184.216.34', family: 4 }]);

    for (const port of [25, 465, 587, 2525]) {
      const res = await validateSmtpHostAndPort('smtp.example.com', port, {
        lookup: publicLookup,
      });
      expect(res.host).toBe('smtp.example.com');
      expect(res.port).toBe(port);
      expect(res.resolvedAddresses).toEqual(['93.184.216.34']);
    }

    // Public IP literals
    await expect(
      validateSmtpHostAndPort('93.184.216.34', 587, { resolveDns: false }),
    ).resolves.toMatchObject({ host: '93.184.216.34', port: 587 });

    // Private/loopback with SMTP_ALLOW_PRIVATE_HOSTS=true
    process.env.SMTP_ALLOW_PRIVATE_HOSTS = 'true';
    await expect(
      validateSmtpHostAndPort('127.0.0.1', 1025, { isProduction: true, resolveDns: false }),
    ).resolves.toMatchObject({ host: '127.0.0.1', port: 1025 });

    await expect(
      validateSmtpHostAndPort('localhost', 1025, {
        isProduction: true,
        lookup: () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]),
      }),
    ).resolves.toMatchObject({ host: 'localhost', port: 1025 });

    await expect(
      validateSmtpHostAndPort('172.15.255.1', 587, { resolveDns: false }),
    ).resolves.toMatchObject({ host: '172.15.255.1', port: 587 });
  });

  it('AC-3 / I1-S02: fails closed on DNS lookup failures and empty DNS records by default', async () => {
    const failNotFound: DnsLookupFn = () => {
      const err = Object.assign(new Error('getaddrinfo ENOTFOUND missing.example.com'), {
        code: 'ENOTFOUND',
      });
      return Promise.reject(err);
    };

    await expect(
      validateSmtpHostAndPort('missing.example.com', 587, { lookup: failNotFound }),
    ).rejects.toThrow(SmtpSsrfError);

    const emptyRecords: DnsLookupFn = () => Promise.resolve([]);
    await expect(
      validateSmtpHostAndPort('empty.example.com', 587, { lookup: emptyRecords }),
    ).rejects.toThrow(SmtpSsrfError);
  });
});
