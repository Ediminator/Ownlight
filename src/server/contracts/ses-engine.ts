import { createHash, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { normalizeRenderedBody, computeCanonicalSha256 } from './merge-engine';

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Normalizes contract body text into canonical UTF-8 (NFC + LF line endings).
 */
export function normalizeCanonicalBody(body: string): string {
  return normalizeRenderedBody(body);
}

/**
 * Computes the deterministic SHA-256 hex digest of canonical UTF-8 contract body text.
 */
export function computeCanonicalBodySha256(body: string): string {
  return computeCanonicalSha256(body);
}

/**
 * Computes the SHA-256 hex digest of a compiled PDF binary buffer.
 */
export function computePdfSha256(pdfBuffer: Uint8Array | Buffer): string {
  return createHash('sha256').update(pdfBuffer).digest('hex');
}

/**
 * Constant-time verification of two 64-character SHA-256 hex digests.
 */
export function verifySha256Digest(actualHex: string, expectedHex: string): boolean {
  if (!SHA256_HEX_REGEX.test(actualHex) || !SHA256_HEX_REGEX.test(expectedHex)) {
    return false;
  }

  const actualBuf = Buffer.from(actualHex.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  return timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Expands a valid IPv6 address string (pre-validated by `net.isIP === 6`) into 8 16-bit hextets.
 */
function parseIpv6Hextets(ipWithoutZone: string): number[] {
  const doubleColonParts = ipWithoutZone.split('::');

  const parseSegment = (segment: string): number[] => {
    if (segment === '') return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens.at(i) ?? '';
      if (token.includes('.') && i === tokens.length - 1) {
        const octets = token.split('.').map((o) => Number.parseInt(o, 10));
        const [a = 0, b = 0, c = 0, d = 0] = octets;
        out.push((a << 8) | b, (c << 8) | d);
      } else {
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    return parseSegment(doubleColonParts[0] ?? '');
  }

  const left = parseSegment(doubleColonParts[0] ?? '');
  const right = parseSegment(doubleColonParts[1] ?? '');
  const missing = Math.max(0, 8 - (left.length + right.length));

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Anonymizes an IP address to its subnet prefix per GDPR Art. 5(1)(c) data minimization:
 * - IPv4 (and IPv4-mapped IPv6 ::ffff:a.b.c.d): masked to /24 (e.g., 192.0.2.0/24)
 * - IPv6: masked to /48 (e.g., 2001:db8:85a3::/48)
 * - Missing or unparseable values: 'unknown'
 */
export function anonymizeIpSubnet(ip: string | null | undefined): string {
  if (!ip || typeof ip !== 'string') {
    return 'unknown';
  }

  const trimmed = ip.trim();
  if (!trimmed) {
    return 'unknown';
  }

  // Strip optional IPv6 zone identifier (e.g. %eth0)
  const zoneIdx = trimmed.indexOf('%');
  const withoutZone = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed;

  const ipVersion = net.isIP(withoutZone);
  if (ipVersion === 4) {
    const octets = withoutZone.split('.');
    return `${octets[0] ?? '0'}.${octets[1] ?? '0'}.${octets[2] ?? '0'}.0/24`;
  }

  if (ipVersion === 6) {
    // Check IPv4-mapped IPv6 (::ffff:a.b.c.d)
    const lower = withoutZone.toLowerCase();
    if (lower.startsWith('::ffff:')) {
      const candidateV4 = lower.slice('::ffff:'.length);
      if (net.isIPv4(candidateV4)) {
        const octets = candidateV4.split('.');
        return `${octets[0] ?? '0'}.${octets[1] ?? '0'}.${octets[2] ?? '0'}.0/24`;
      }
    }

    const hextets = parseIpv6Hextets(withoutZone);

    // Take first 3 hextets (48-bit prefix) and trim trailing zero groups per RFC 5952
    const prefix = hextets.slice(0, 3);
    while (prefix.length > 0 && prefix[prefix.length - 1] === 0) {
      prefix.pop();
    }

    if (prefix.length === 0) {
      return '::/48';
    }

    return `${prefix.map((h) => h.toString(16)).join(':')}::/48`;
  }

  return 'unknown';
}

/**
 * Strips control characters and caps User-Agent length to 255 characters for audit storage and PDF display.
 */
export function truncateUserAgent(
  userAgent: string | null | undefined,
  maxLength = 255,
): string | null {
  if (!userAgent || typeof userAgent !== 'string') {
    return null;
  }

  const cleaned = userAgent.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned) {
    return null;
  }

  return cleaned.slice(0, maxLength);
}

/**
 * Returns the localized legal admissibility statement for the Certificate of Signature page
 * citing Regulation (EU) No 910/2014 (eIDAS) Art. 3(10) & Art. 25(1) and BGB § 126b / § 127(2).
 */
export function getLegalAdmissibilityClause(locale: 'en' | 'de' = 'en'): string {
  if (locale === 'de') {
    return (
      'Rechtliche Wirksamkeit und Beweiskraft: Dieses Dokument wurde mittels einer einfachen ' +
      'elektronischen Signatur (SES) gemäß Art. 3 Nr. 10 der Verordnung (EU) Nr. 910/2014 (eIDAS) ' +
      'unterzeichnet. Gemäß Art. 25 Abs. 1 eIDAS darf einer elektronischen Signatur die Rechtswirkung ' +
      'und die Zulässigkeit als Beweismittel in Gerichtsverfahren nicht allein deshalb abgesprochen ' +
      'werden, weil sie in elektronischer Form vorliegt oder nicht die Anforderungen an qualifizierte ' +
      'elektronische Signaturen erfüllt. Die elektronische Unterzeichnung erfüllt die gesetzlichen ' +
      'Anforderungen an die Textform nach BGB § 126b sowie die vertraglich vereinbarte elektronische ' +
      'Form nach BGB § 127(2). Die kanonische SHA-256-Prüfsumme gewährleistet die Integrität und ' +
      'Unveränderlichkeit des vereinbarten Vertragstextes.'
    );
  }

  return (
    'Legal Admissibility & Evidentiary Notice: This agreement was executed using a Simple Electronic ' +
    'Signature (SES) in accordance with Regulation (EU) No 910/2014 (eIDAS) Art. 3(10). Pursuant to ' +
    'eIDAS Art. 25(1), an electronic signature shall not be denied legal effect and admissibility as ' +
    'evidence in legal proceedings solely on the grounds that it is in electronic form or does not ' +
    'meet the requirements for qualified electronic signatures. Execution satisfies text form under ' +
    'German Civil Code BGB § 126b and agreed electronic form under BGB § 127(2). The canonical ' +
    'UTF-8 SHA-256 digest seals the integrity of the contractual text at the time of execution.'
  );
}
