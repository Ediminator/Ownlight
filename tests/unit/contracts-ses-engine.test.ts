import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  computeCanonicalBodySha256,
  computePdfSha256,
  verifySha256Digest,
  anonymizeIpSubnet,
  truncateUserAgent,
  getLegalAdmissibilityClause,
  normalizeCanonicalBody,
} from '@/server/contracts/ses-engine';

describe('TASK-0067: SES Evidence & Hashing Engine (AC-1, AC-2, AC-7)', () => {
  it('AC-2: normalizes UTF-8 (NFC + LF) and computes deterministic canonical body SHA-256', () => {
    const crlfDecomposed = 'Vertrag fu\u0308r Studio\r\n§ 1 Leistung\r\n';
    const lfComposed = 'Vertrag für Studio\n§ 1 Leistung\n';

    expect(normalizeCanonicalBody(crlfDecomposed)).toBe(lfComposed);

    const hashA = computeCanonicalBodySha256(crlfDecomposed);
    const hashB = computeCanonicalBodySha256(lfComposed);

    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
    expect(computeCanonicalBodySha256(`${lfComposed}extra`)).not.toBe(hashA);
  });

  it('AC-2: computes deterministic SHA-256 digest for PDF binary buffers and verifies in constant time', () => {
    const bufA = Buffer.from('%PDF-1.7\ncontract-content\n', 'utf8');
    const bufB = new Uint8Array(bufA);
    const tampered = Buffer.from('%PDF-1.7\ncontract-contant\n', 'utf8');

    const digestA = computePdfSha256(bufA);
    const digestB = computePdfSha256(bufB);
    const digestTampered = computePdfSha256(tampered);

    expect(digestA).toMatch(/^[0-9a-f]{64}$/);
    expect(digestA).toBe(digestB);
    expect(digestTampered).not.toBe(digestA);

    expect(verifySha256Digest(digestA, digestB)).toBe(true);
    expect(verifySha256Digest(digestA, digestA.toUpperCase())).toBe(true);
    expect(verifySha256Digest(digestA, digestTampered)).toBe(false);
    expect(verifySha256Digest(digestA, 'not-a-valid-sha256')).toBe(false);
    expect(verifySha256Digest('short', digestA)).toBe(false);
  });

  it('AC-2: anonymizeIpSubnet masks IPv4 addresses to /24 and IPv6 addresses to /48', () => {
    // Standard IPv4
    expect(anonymizeIpSubnet('192.0.2.123')).toBe('192.0.2.0/24');
    expect(anonymizeIpSubnet(' 10.24.88.255 ')).toBe('10.24.88.0/24');

    // IPv4-mapped IPv6
    expect(anonymizeIpSubnet('::ffff:198.51.100.42')).toBe('198.51.100.0/24');

    // Standard & compressed IPv6
    expect(anonymizeIpSubnet('2001:db8:85a3::8a2e:370:7334')).toBe('2001:db8:85a3::/48');
    expect(anonymizeIpSubnet('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::/48');
    expect(anonymizeIpSubnet('2001:0db8:1234:0001:0002:0003:0004:0005')).toBe('2001:db8:1234::/48');
    expect(anonymizeIpSubnet('2001:db8:1234::192.0.2.128')).toBe('2001:db8:1234::/48');
    expect(anonymizeIpSubnet('2001:db8::1')).toBe('2001:db8::/48');
    expect(anonymizeIpSubnet('::1')).toBe('::/48');
    expect(anonymizeIpSubnet('fe80::1%eth0')).toBe('fe80::/48');

    // Invalid / missing inputs
    expect(anonymizeIpSubnet(null)).toBe('unknown');
    expect(anonymizeIpSubnet(undefined)).toBe('unknown');
    expect(anonymizeIpSubnet('')).toBe('unknown');
    expect(anonymizeIpSubnet('   ')).toBe('unknown');
    expect(anonymizeIpSubnet('not-an-ip')).toBe('unknown');
  });

  it('AC-2: truncateUserAgent strips control characters and caps length at 255', () => {
    expect(truncateUserAgent(null)).toBeNull();
    expect(truncateUserAgent('   ')).toBeNull();
    expect(truncateUserAgent('Mozilla/5.0\x00\x1b (Macintosh)')).toBe('Mozilla/5.0 (Macintosh)');

    const longUa = 'Mozilla/5.0 '.repeat(40);
    const truncated = truncateUserAgent(longUa);
    expect(truncated).not.toBeNull();
    expect(truncated?.length).toBe(255);
  });

  it('AC-2: provides localized legal admissibility clauses citing eIDAS Art. 3(10), Art. 25(1), and BGB § 126b / § 127(2)', () => {
    const enClause = getLegalAdmissibilityClause('en');
    expect(enClause).toContain('910/2014');
    expect(enClause).toContain('eIDAS');
    expect(enClause).toContain('Art. 3(10)');
    expect(enClause).toContain('Art. 25(1)');
    expect(enClause).toContain('BGB § 126b');
    expect(enClause).toContain('§ 127(2)');

    const deClause = getLegalAdmissibilityClause('de');
    expect(deClause).toContain('910/2014');
    expect(deClause).toContain('eIDAS');
    expect(deClause).toContain('Art. 3 Nr. 10');
    expect(deClause).toContain('Art. 25 Abs. 1');
    expect(deClause).toContain('BGB § 126b');
    expect(deClause).toContain('§ 127(2)');
  });
});
