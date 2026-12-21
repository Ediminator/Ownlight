import 'server-only';
import net from 'node:net';
import dns from 'node:dns/promises';
import { env } from '@/env';

export const SMTP_PUBLIC_PORTS = [25, 465, 587, 2525] as const;
export const SMTP_DEV_ONLY_PORT = 1025 as const;

const INTERNAL_HOST_SUFFIXES = ['.local', '.internal', '.lan', '.arpa'] as const;

export class SmtpSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmtpSsrfError';
  }
}

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string, options: { all: true }) => Promise<DnsLookupAddress[]>;

export interface ValidateSmtpHostAndPortOptions {
  allowPrivateHosts?: boolean;
  isProduction?: boolean;
  resolveDns?: boolean;
  requireDnsResolution?: boolean;
  lookup?: DnsLookupFn;
}

export interface ValidatedSmtpEndpoint {
  host: string;
  port: number;
  resolvedAddresses: string[];
}

/**
 * Reads whether private/loopback SMTP hosts are explicitly permitted via env.
 */
export function isSmtpPrivateHostsAllowed(): boolean {
  const raw = process.env.SMTP_ALLOW_PRIVATE_HOSTS;
  if (raw !== undefined) {
    return raw === 'true';
  }
  try {
    return env.SMTP_ALLOW_PRIVATE_HOSTS === 'true';
  } catch {
    return false;
  }
}

/**
 * Parses an IPv6 literal into 8 16-bit hextets (expanding `::` and embedded IPv4).
 */
export function parseIpv6ToHextets(ip: string): number[] | null {
  if (!ip || ip.includes('%')) {
    return null;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSection = (section: string): number[] | null => {
    if (section === '') return [];
    const tokens = section.split(':');
    const out: number[] = [];

    for (const [i, token] of tokens.entries()) {
      if (!token) return null;

      if (i === tokens.length - 1 && token.includes('.')) {
        if (net.isIP(token) !== 4) return null;
        const octets = token.split('.').map((part) => Number(part));
        const [b0, b1, b2, b3] = octets;
        if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) {
          return null;
        }
        out.push((b0 << 8) | b1, (b2 << 8) | b3);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }

    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSection(doubleColonParts[0] ?? '');
    const right = parseSection(doubleColonParts[1] ?? '');
    if (!left || !right) return null;

    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;

    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const groups = parseSection(ip);
  if (groups?.length !== 8) {
    return null;
  }
  return groups;
}

function assertSafeIpv4(ip: string, allowPrivateHosts: boolean): void {
  const octets = ip.split('.').map((part) => Number(part));
  const [b0, b1] = octets;
  if (
    octets.length !== 4 ||
    b0 === undefined ||
    b1 === undefined ||
    octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
  ) {
    throw new SmtpSsrfError('Invalid IPv4 SMTP host address.');
  }

  // Always blocked: 0.0.0.0/8 ("this network"), 169.254.0.0/16 (link-local / cloud metadata),
  // 224.0.0.0/4 (multicast), 255.255.255.255 (broadcast).
  if (b0 === 0) {
    throw new SmtpSsrfError('Unspecified IPv4 address range (0.0.0.0/8) is blocked.');
  }
  if (b0 === 169 && b1 === 254) {
    throw new SmtpSsrfError(
      'Link-local and cloud metadata addresses (169.254.0.0/16) are blocked.',
    );
  }
  if (b0 >= 224) {
    throw new SmtpSsrfError('Multicast and reserved IPv4 addresses are blocked.');
  }

  if (allowPrivateHosts) {
    return;
  }

  // Loopback: 127.0.0.0/8
  if (b0 === 127) {
    throw new SmtpSsrfError('Loopback IPv4 addresses (127.0.0.0/8) are blocked.');
  }

  // RFC 1918 private networks & CGNAT (100.64.0.0/10)
  if (b0 === 10) {
    throw new SmtpSsrfError('Private IPv4 addresses (10.0.0.0/8) are blocked.');
  }
  if (b0 === 172 && b1 >= 16 && b1 <= 31) {
    throw new SmtpSsrfError('Private IPv4 addresses (172.16.0.0/12) are blocked.');
  }
  if (b0 === 192 && b1 === 168) {
    throw new SmtpSsrfError('Private IPv4 addresses (192.168.0.0/16) are blocked.');
  }
  if (b0 === 100 && b1 >= 64 && b1 <= 127) {
    throw new SmtpSsrfError('Shared CGNAT IPv4 addresses (100.64.0.0/10) are blocked.');
  }
}

function assertSafeIpv6(ip: string, allowPrivateHosts: boolean): void {
  const hextets = parseIpv6ToHextets(ip);
  if (!hextets) {
    throw new SmtpSsrfError('Invalid IPv6 SMTP host address.');
  }

  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Unspecified ::
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 0
  ) {
    throw new SmtpSsrfError('Unspecified IPv6 address (::) is blocked.');
  }

  // Link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfe80) {
    throw new SmtpSsrfError('Link-local IPv6 addresses (fe80::/10) are blocked.');
  }

  // Multicast ff00::/8
  if ((h0 & 0xff00) === 0xff00) {
    throw new SmtpSsrfError('Multicast IPv6 addresses (ff00::/8) are blocked.');
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96) or IPv4-compatible IPv6 (::/96 excluding :: and ::1)
  const isIpv4Mapped = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff;
  const isIpv4Compatible =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && (h6 !== 0 || h7 > 1);
  if (isIpv4Mapped || isIpv4Compatible) {
    const mappedIpv4 = `${String((h6 >> 8) & 0xff)}.${String(h6 & 0xff)}.${String((h7 >> 8) & 0xff)}.${String(h7 & 0xff)}`;
    assertSafeIpv4(mappedIpv4, allowPrivateHosts);
    return;
  }

  if (allowPrivateHosts) {
    return;
  }

  // Loopback ::1
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 1
  ) {
    throw new SmtpSsrfError('Loopback IPv6 address (::1) is blocked.');
  }

  // Unique local address fc00::/7
  if ((h0 & 0xfe00) === 0xfc00) {
    throw new SmtpSsrfError('Unique local IPv6 addresses (fc00::/7) are blocked.');
  }
}

function assertSafeIpAddress(ip: string, allowPrivateHosts: boolean): void {
  const family = net.isIP(ip);
  if (family === 4) {
    assertSafeIpv4(ip, allowPrivateHosts);
    return;
  }
  if (family === 6) {
    assertSafeIpv6(ip, allowPrivateHosts);
    return;
  }
  throw new SmtpSsrfError('Invalid IP address.');
}

function normalizeAndValidateHostFormat(rawHost: string): { host: string; ipFamily: 0 | 4 | 6 } {
  if (!rawHost || typeof rawHost !== 'string') {
    throw new SmtpSsrfError('SMTP host is required.');
  }

  // Reject whitespace or ASCII control characters anywhere in host
  if (/[\s\x00-\x1f\x7f]/.test(rawHost)) {
    throw new SmtpSsrfError('SMTP host must not contain whitespace or control characters.');
  }

  if (
    rawHost.includes('://') ||
    rawHost.includes('/') ||
    rawHost.includes('?') ||
    rawHost.includes('#') ||
    rawHost.includes('@') ||
    rawHost.includes('%')
  ) {
    throw new SmtpSsrfError(
      'SMTP host must be a bare hostname or IP address without schemes, paths, or credentials.',
    );
  }

  let normalized = rawHost.toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
    if (net.isIP(normalized) !== 6) {
      throw new SmtpSsrfError('Invalid bracketed IPv6 SMTP host.');
    }
    return { host: normalized, ipFamily: 6 };
  }

  const family = net.isIP(normalized);
  if (family === 4 || family === 6) {
    return { host: normalized, ipFamily: family };
  }

  // Reject embedded ports like "smtp.example.com:587"
  if (normalized.includes(':')) {
    throw new SmtpSsrfError('SMTP host must not include a port suffix.');
  }

  // Strip trailing DNS root dot for suffix classification while keeping canonical check
  const stripped = normalized.endsWith('.') ? normalized.slice(0, -1) : normalized;
  if (!stripped || stripped.length > 253) {
    throw new SmtpSsrfError('Invalid SMTP hostname length.');
  }

  if (!/^[a-z0-9.-]+$/.test(stripped) || stripped.includes('..')) {
    throw new SmtpSsrfError('SMTP host contains invalid hostname characters.');
  }

  return { host: stripped, ipFamily: 0 };
}

/**
 * Synchronous pure validation of SMTP host syntax, private/metadata ranges, and port allowlist.
 */
export function validateSmtpHostAndPortSync(
  host: string,
  port: number,
  options: ValidateSmtpHostAndPortOptions = {},
): { host: string; port: number; ipFamily: 0 | 4 | 6; allowPrivateHosts: boolean } {
  const allowPrivateHosts = options.allowPrivateHosts ?? isSmtpPrivateHostsAllowed();
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';

  if (!Number.isInteger(port)) {
    throw new SmtpSsrfError('SMTP port must be an integer.');
  }

  const isPublicPort = (SMTP_PUBLIC_PORTS as readonly number[]).includes(port);
  const isAllowedDevPort = port === SMTP_DEV_ONLY_PORT && (!isProduction || allowPrivateHosts);
  if (!isPublicPort && !isAllowedDevPort) {
    throw new SmtpSsrfError(`SMTP port ${String(port)} is not permitted.`);
  }

  const { host: normalizedHost, ipFamily } = normalizeAndValidateHostFormat(host);

  if (ipFamily === 4 || ipFamily === 6) {
    assertSafeIpAddress(normalizedHost, allowPrivateHosts);
    return { host: normalizedHost, port, ipFamily, allowPrivateHosts };
  }

  if (!allowPrivateHosts) {
    if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost')) {
      throw new SmtpSsrfError('Loopback hostnames (localhost) are blocked.');
    }

    for (const suffix of INTERNAL_HOST_SUFFIXES) {
      if (normalizedHost.endsWith(suffix) || normalizedHost === suffix.slice(1)) {
        throw new SmtpSsrfError('Internal and local SMTP host suffixes are blocked.');
      }
    }

    // Require an FQDN (at least one dot) for public hosts so single-label container names (e.g. "redis") are blocked
    if (!normalizedHost.includes('.')) {
      throw new SmtpSsrfError(
        'Single-label internal hostnames are blocked unless SMTP_ALLOW_PRIVATE_HOSTS=true.',
      );
    }
  }

  return { host: normalizedHost, port, ipFamily, allowPrivateHosts };
}

/**
 * Validates SMTP host and port (pure rules + DNS resolution SSRF check).
 * Fails closed by default when DNS resolution fails or returns empty records unless
 * `resolveDns: false` or `requireDnsResolution: false` is explicitly specified.
 */
export async function validateSmtpHostAndPort(
  host: string,
  port: number,
  options: ValidateSmtpHostAndPortOptions = {},
): Promise<ValidatedSmtpEndpoint> {
  const {
    host: normalizedHost,
    ipFamily,
    allowPrivateHosts,
  } = validateSmtpHostAndPortSync(host, port, options);

  if (ipFamily !== 0) {
    return {
      host: normalizedHost,
      port,
      resolvedAddresses: [normalizedHost],
    };
  }

  if (options.resolveDns === false) {
    return {
      host: normalizedHost,
      port,
      resolvedAddresses: [],
    };
  }

  const requireDnsResolution = options.requireDnsResolution ?? true;
  const lookupFn: DnsLookupFn = options.lookup ?? ((hostname, opts) => dns.lookup(hostname, opts));

  let records: DnsLookupAddress[];
  try {
    records = await lookupFn(normalizedHost, { all: true });
  } catch (err) {
    if (requireDnsResolution) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code?: unknown }).code) : 'ERR';
      throw new SmtpSsrfError(`SMTP host DNS resolution failed (${code}).`);
    }
    return {
      host: normalizedHost,
      port,
      resolvedAddresses: [],
    };
  }

  if (records.length === 0) {
    if (requireDnsResolution) {
      throw new SmtpSsrfError('SMTP host DNS resolution returned no addresses.');
    }
    return {
      host: normalizedHost,
      port,
      resolvedAddresses: [],
    };
  }

  const resolvedAddresses: string[] = [];
  for (const record of records) {
    assertSafeIpAddress(record.address, allowPrivateHosts);
    resolvedAddresses.push(record.address);
  }

  return {
    host: normalizedHost,
    port,
    resolvedAddresses,
  };
}
