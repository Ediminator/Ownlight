import { describe, it, expect, vi } from 'vitest';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFArray } from 'pdf-lib';

vi.mock('server-only', () => ({}));

import type { AuthContext } from '@/server/auth/guards';
import { UnauthenticatedError } from '@/server/auth/repo-auth';
import {
  generateSignedContractPdf,
  ContractPdfValidationError,
  type ContractPdfInput,
  type StudioPdfSettingsInput,
} from '@/server/contracts/pdf-generator';
import { computeCanonicalBodySha256 } from '@/server/contracts/ses-engine';

function buildMinimalPngWithDimensions(width: number, height: number, chunkType = 'IHDR'): string {
  const buf = Buffer.alloc(24);
  // PNG magic signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk length (13) and chunk type
  buf.writeUInt32BE(13, 8);
  buf.write(chunkType, 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

const CP1252_MAP = new Map<number, string>([
  [0x80, '€'],
  [0x82, '‚'],
  [0x83, 'ƒ'],
  [0x84, '„'],
  [0x85, '…'],
  [0x86, '†'],
  [0x87, '‡'],
  [0x88, 'ˆ'],
  [0x89, '‰'],
  [0x8a, 'Š'],
  [0x8b, '‹'],
  [0x8c, 'Œ'],
  [0x8e, 'Ž'],
  [0x91, '‘'],
  [0x92, '’'],
  [0x93, '“'],
  [0x94, '”'],
  [0x95, '•'],
  [0x96, '–'],
  [0x97, '—'],
  [0x98, '˜'],
  [0x99, '™'],
  [0x9a, 'š'],
  [0x9b, '›'],
  [0x9c, 'œ'],
  [0x9e, 'ž'],
  [0x9f, 'Ÿ'],
]);

/**
 * Decodes WinAnsi (CP1252) byte values emitted by pdf-lib <hex> Tj operators back into UTF-8 strings.
 */
function decodeWinAnsiBytes(bytes: number[]): string {
  return bytes
    .map((b) => {
      if (b >= 0x80 && b <= 0x9f) {
        return CP1252_MAP.get(b) ?? '?';
      }
      return String.fromCharCode(b);
    })
    .join('');
}

/**
 * Extracts decoded text lines per page from a pdf-lib generated PDF buffer.
 */
async function extractPdfTextPerPage(pdfBuffer: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdfBuffer);
  const pages = doc.getPages();
  const pageTexts: string[] = [];

  for (const page of pages) {
    const contents = page.node.get(PDFName.of('Contents'));
    const streamRefs: unknown[] = [];

    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        streamRefs.push(contents.get(i));
      }
    } else if (contents) {
      streamRefs.push(contents);
    }

    let combinedStreamText = '';
    for (const ref of streamRefs) {
      const obj = doc.context.lookup(ref as never);
      if (obj instanceof PDFRawStream) {
        const inflated = zlib.inflateSync(obj.contents).toString('latin1');
        combinedStreamText += inflated + '\n';
      }
    }

    const decodedSegments: string[] = [];
    const hexTjRegex = /<([0-9A-Fa-f]+)>\s*Tj/g;
    let match: RegExpExecArray | null = hexTjRegex.exec(combinedStreamText);
    while (match !== null) {
      const hex = match[1] ?? '';
      const bytes: number[] = [];
      for (let i = 0; i < hex.length; i += 2) {
        bytes.push(parseInt(hex.slice(i, i + 2), 16));
      }
      decodedSegments.push(decodeWinAnsiBytes(bytes));
      match = hexTjRegex.exec(combinedStreamText);
    }

    pageTexts.push(decodedSegments.join('\n'));
  }

  return pageTexts;
}

// Minimal valid 1x1 transparent PNG (67 bytes)
const TINY_VALID_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('TASK-0067: Pure-JS Deterministic Signed PDF Generator (AC-1, AC-2, AC-3, AC-8)', () => {
  const ownerAuth: AuthContext = {
    user: {
      id: '01920000-0000-7000-8000-000000000001',
      name: 'Studio Owner',
      email: 'owner@example.org',
      emailVerified: true,
      image: null,
      role: 'owner',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    authType: 'session',
    scopes: ['*'],
  };

  const clientAuth: AuthContext = {
    ...ownerAuth,
    user: {
      ...ownerAuth.user,
      id: '01920000-0000-7000-8000-000000000002',
      role: 'client',
    },
  };

  const studioSettings: StudioPdfSettingsInput = {
    studio_name: 'Lichtwerk Fotografie Studio',
    contract_signatory_name: 'Jane Doe',
    contract_signatory_title: 'Studio Owner & Lead Photographer',
    studio_address_line1: 'Torstraße 100',
    studio_postal_code: '10119',
    studio_city: 'Berlin',
    studio_country_code: 'DE',
    studio_email: 'hello@example.com',
    studio_phone: '+49 30 000000',
    tax_number: '12/345/67890',
    vat_id: 'DE123456789',
    currency: 'EUR',
  };

  function makeSampleContract(overrides: Partial<ContractPdfInput> = {}): ContractPdfInput {
    const longParagraphs = Array.from(
      { length: 12 },
      (_, idx) =>
        `## Clause ${String(idx + 1)}: Scope of Photography Services\n` +
        `The Photographer agrees to capture high-resolution wedding photographs on the scheduled shoot date. ` +
        `Deliverables include curated digital galleries, commercial print release, and archival backup for 12 months. ` +
        `Cancellation terms apply in accordance with German civil law (§ 611 BGB).`,
    ).join('\n\n');

    return {
      contractNumber: 'CTR-2026-0042',
      title: 'Wedding Photography Agreement — Emma & Liam',
      locale: 'en',
      renderedBody: longParagraphs,
      canonicalBodySha256: computeCanonicalBodySha256(longParagraphs),
      mergeValuesSnapshot: {
        'client.name': 'Emma Watson',
        'client.email': 'emma@example.com',
        'package.name': 'Full Day Wedding Coverage',
        'package.deliverables': '• 10h coverage\n• 500 edited images\n• Online gallery',
        'package.addons': '• Second Photographer (1x): €400.00',
        'package.subtotal': '€2,100.84',
        'package.tax': '€399.16',
        'package.total': '€2,500.00',
      },
      clientSignedAt: new Date('2026-11-06T14:22:30.000Z'),
      clientSignerName: 'Emma Watson',
      clientSignerEmail: 'emma@example.com',
      clientSignatureType: 'drawn',
      clientSignatureData: TINY_VALID_PNG_DATA_URI,
      clientIpAnonymized: '192.0.2.0/24',
      clientUserAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36',
      studioSignedAt: new Date('2026-11-06T14:22:30.000Z'),
      studioSignerName: 'Jane Doe',
      studioSignerTitle: 'Studio Owner & Lead Photographer',
      studioSignatureData: 'Jane Doe',
      createdAt: new Date('2026-11-06T12:00:00.000Z'),
      ...overrides,
    };
  }

  it('AC-1: compiles a deterministic multi-page PDF with running headers, page numbering, pricing summary, signature blocks, and audit certificate in under 100 ms', async () => {
    const contract = makeSampleContract();
    const fixedDate = new Date('2026-11-06T14:22:30.000Z');

    // First call warms @pdf-lib/standard-fonts static tables; measure steady-state execution (min of 3 runs
    // avoids single-sample noise during heavy parallel test-suite worker contention).
    const pdfA = await generateSignedContractPdf(contract, studioSettings, {
      auth: ownerAuth,
      generatedAt: fixedDate,
    });

    let pdfB: Buffer = pdfA;
    let minElapsedMs = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      pdfB = await generateSignedContractPdf(contract, studioSettings, {
        auth: ownerAuth,
        generatedAt: fixedDate,
      });
      minElapsedMs = Math.min(minElapsedMs, performance.now() - t0);
    }

    expect(Buffer.isBuffer(pdfA)).toBe(true);
    expect(pdfA.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(minElapsedMs).toBeLessThan(100);
    // Byte-for-byte determinism check
    expect(pdfA.equals(pdfB)).toBe(true);

    const pageTexts = await extractPdfTextPerPage(pdfA);
    expect(pageTexts.length).toBeGreaterThanOrEqual(3);

    const totalPages = pageTexts.length;
    pageTexts.forEach((text, index) => {
      // Running header & footer with Page X of Y
      expect(text).toContain('Lichtwerk Fotografie Studio');
      expect(text).toContain('CTR-2026-0042');
      expect(text).toContain(`Page ${String(index + 1)} of ${String(totalPages)}`);
      expect(text).toContain('Confidential');
    });

    const fullText = pageTexts.join('\n');
    expect(fullText).toContain('Commission & Pricing Summary');
    expect(fullText).toContain('Full Day Wedding Coverage');
    expect(fullText).toContain('€2,500.00');
    expect(fullText).toContain('Jane Doe');
    expect(fullText).toContain('Emma Watson');
  });

  it('AC-2: Certificate of Signature page includes canonical SHA-256 hash, client signatory metadata, anonymised IP subnet, UTC timestamp, and eIDAS/BGB legal citations', async () => {
    const contract = makeSampleContract({
      clientSignatureType: 'typed',
      clientSignatureData: 'Emma Watson',
      clientIpAnonymized: '2001:db8:85a3::/48',
    });

    const pdf = await generateSignedContractPdf(contract, studioSettings, {
      auth: ownerAuth,
      generatedAt: new Date('2026-11-06T15:00:00.000Z'),
    });

    const pageTexts = await extractPdfTextPerPage(pdf);
    const certPage = pageTexts[pageTexts.length - 1] ?? '';

    expect(certPage).toContain('Certificate of Signature & Audit Trail');
    expect(certPage).toContain(contract.canonicalBodySha256);
    expect(certPage).toContain('2026-11-06T15:00:00.000Z');
    expect(certPage).toContain('Emma Watson');
    expect(certPage).toContain('emma@example.com');
    expect(certPage).toContain('typed');
    expect(certPage).toContain('2026-11-06T14:22:30.000Z');
    expect(certPage).toContain('2001:db8:85a3::/48');
    expect(certPage).toContain('Mozilla/5.0');
    expect(certPage).toContain('Jane Doe');
    expect(certPage).toContain('Studio Owner & Lead Photographer');
    expect(certPage).toContain('910/2014');
    expect(certPage).toContain('eIDAS');
    expect(certPage).toContain('Art. 25(1)');
    expect(certPage).toContain('BGB § 126b');
  });

  it('AC-3: renders German special characters (ä, ö, ü, ß, €) and normalizes narrow non-breaking spaces cleanly without encoding corruption', async () => {
    const germanBody =
      '# Hochzeitsfotografie-Vertrag\n\n' +
      'Straße: Torstraße 100, Größe der Galerie: 500 Bilder.\n' +
      'Vergütung für ganztägige Begleitung: 2.500,00 € inkl. 19 % MwSt.\n' +
      'Besondere Wünsche: Schöne Paarfotos bei Sonnenuntergang in München & Köln.\n' +
      'Narrow space test: 1.234,56\u202f€ and emoji fallback 📸.';

    const contract = makeSampleContract({
      locale: 'de',
      title: 'Hochzeitsvertrag — Müller & Weiß (€)',
      renderedBody: germanBody,
      canonicalBodySha256: computeCanonicalBodySha256(germanBody),
      pricingSummary: {
        packageName: 'Ganztägige Hochzeitsbegleitung',
        deliverables: ['10 Stunden Begleitung', '500 bearbeitete Fotos', 'Online-Galerie'],
        subtotalMinor: 210084,
        taxMinor: 39916,
        totalMinor: 250000,
        currency: 'EUR',
      },
      clientSignerName: 'Jürgen Weiß',
      clientSignerEmail: 'juergen@example.de',
      clientSignatureType: 'typed',
      clientSignatureData: 'Jürgen Weiß',
    });

    const pdf = await generateSignedContractPdf(contract, studioSettings, {
      auth: ownerAuth,
      generatedAt: new Date('2026-11-06T16:00:00.000Z'),
    });

    const pageTexts = await extractPdfTextPerPage(pdf);
    const fullText = pageTexts.join('\n');

    expect(fullText).toContain('Seite 1 von');
    expect(fullText).toContain('Signaturprotokoll');
    expect(fullText).toContain('Torstraße 100');
    expect(fullText).toContain('Größe');
    expect(fullText).toContain('Vergütung für ganztägige Begleitung');
    expect(fullText).toContain('2.500,00 €');
    expect(fullText).toContain('München & Köln');
    expect(fullText).toContain('1.234,56 €');
    expect(fullText).toContain('Jürgen Weiß');
    expect(fullText).toContain('Ganztägige Hochzeitsbegleitung');
  });

  it('AC-8 & Security: denies unauthenticated or non-owner callers and rejects OOM/oversized or invalid inputs', async () => {
    const contract = makeSampleContract();

    // Unauthenticated (no auth context / no HTTP session)
    await expect(generateSignedContractPdf(contract, studioSettings)).rejects.toThrow(
      UnauthenticatedError,
    );

    // Non-owner role
    await expect(
      generateSignedContractPdf(contract, studioSettings, { auth: clientAuth }),
    ).rejects.toThrow(UnauthenticatedError);

    // Oversized body (OOM protection)
    const oversizedContract = makeSampleContract({
      renderedBody: 'A'.repeat(600_000),
    });
    await expect(
      generateSignedContractPdf(oversizedContract, studioSettings, { auth: ownerAuth }),
    ).rejects.toThrow(ContractPdfValidationError);

    // Oversized signature PNG data URI
    const oversizedSig = makeSampleContract({
      clientSignatureType: 'drawn',
      clientSignatureData: 'data:image/png;base64,' + 'A'.repeat(400_000),
    });
    await expect(
      generateSignedContractPdf(oversizedSig, studioSettings, { auth: ownerAuth }),
    ).rejects.toThrow(ContractPdfValidationError);

    // Malformed / PDF operator injection attempt must not inject raw operators into stream
    const injectionContract = makeSampleContract({
      renderedBody: 'Clause 1: Normal text ) Tj BT /F1 18 Tf (INJECTED) Tj ET',
      clientSignerName: 'Attacker ) Tj (Fake',
      clientSignatureType: 'typed',
      clientSignatureData: 'Attacker ) Tj (Fake',
    });
    const safePdf = await generateSignedContractPdf(injectionContract, studioSettings, {
      auth: ownerAuth,
      generatedAt: new Date('2026-11-06T12:00:00.000Z'),
    });
    const decoded = await extractPdfTextPerPage(safePdf);
    expect(decoded.join('\n')).toContain('Normal text ) Tj BT /F1 18 Tf (INJECTED) Tj ET');

    // Additional input validation bounds
    await expect(
      generateSignedContractPdf(makeSampleContract({ contractNumber: '   ' }), studioSettings, {
        auth: ownerAuth,
      }),
    ).rejects.toThrow(ContractPdfValidationError);
    await expect(
      generateSignedContractPdf(makeSampleContract({ title: '' }), studioSettings, {
        auth: ownerAuth,
      }),
    ).rejects.toThrow(ContractPdfValidationError);
    await expect(
      generateSignedContractPdf(
        makeSampleContract(),
        { ...studioSettings, studio_name: '' },
        {
          auth: ownerAuth,
        },
      ),
    ).rejects.toThrow(ContractPdfValidationError);
    await expect(
      generateSignedContractPdf(
        makeSampleContract({ studioSignatureData: 'A'.repeat(400_000) }),
        studioSettings,
        { auth: ownerAuth },
      ),
    ).rejects.toThrow(ContractPdfValidationError);
  });

  it('AC-1 & AC-3: supports lineItems, Kleinunternehmer notice, nested snapshots, long-token wrapping, studio PNG signature, and pending timestamps', async () => {
    const richBody = [
      '# Main Agreement Heading',
      '',
      '### Subsection 1.1',
      '- Bullet one with hyphen',
      '* Bullet two with asterisk',
      `LongVerificationToken_${'x'.repeat(110)}_End`,
    ].join('\n');

    const pdf = await generateSignedContractPdf(
      {
        contractNumber: 'CTR-2026-0301',
        title: 'Kleinunternehmer Portrait Agreement',
        locale: 'en',
        renderedBody: richBody,
        mergeValuesSnapshot: {
          client: { name: 'Nested Client', email: 'nested@example.com' },
        },
        pricingSummary: {
          packageName: 'Mini Session',
          lineItems: [{ description: 'Fine Art Print 30x40', quantity: 2, totalMinor: 12000 }],
          totalMinor: 35000,
          currency: 'EUR',
          isKleinunternehmer: true,
          kleinunternehmerNotice: 'No VAT charged pursuant to § 19 UStG.',
        },
        clientSignedAt: null,
        clientSignerName: null,
        clientSignerEmail: null,
        clientSignatureType: 'drawn',
        // Invalid PNG data URI should safely fall back without crashing
        clientSignatureData: 'data:image/png;base64,not-valid-png-bytes',
        clientIpAnonymized: '192.0.2.55',
        clientUserAgent: null,
        studioSignedAt: null,
        studioSignatureData: TINY_VALID_PNG_DATA_URI,
      },
      {
        studio_name: 'Solo Studio',
        studio_address_line1: null,
        currency: 'EUR',
      },
      { auth: ownerAuth },
    );

    const pages = await extractPdfTextPerPage(pdf);
    const fullText = pages.join('\n');
    expect(fullText).toContain('Main Agreement Heading');
    expect(fullText).toContain('Subsection 1.1');
    expect(fullText).toContain('Fine Art Print 30x40 (2x)');
    expect(fullText).toContain('No VAT charged pursuant to § 19 UStG.');
    expect(fullText).toContain('Pending');
    expect(fullText).toContain('192.0.2.0/24');
    expect(fullText).toContain('LongVerificationToken_');
  });

  it('I1-S02: rejects pixel-flood OOM PNG dimensions (50000x50000) and invalid IHDR headers before pdfDoc.embedPng', async () => {
    const embedPngSpy = vi.spyOn(PDFDocument.prototype, 'embedPng');

    const pixelFloodPng = buildMinimalPngWithDimensions(50_000, 50_000);
    await expect(
      generateSignedContractPdf(
        makeSampleContract({
          clientSignatureType: 'drawn',
          clientSignatureData: pixelFloodPng,
        }),
        studioSettings,
        { auth: ownerAuth },
      ),
    ).rejects.toThrow(ContractPdfValidationError);

    const zeroDimPng = buildMinimalPngWithDimensions(0, 100);
    await expect(
      generateSignedContractPdf(
        makeSampleContract({
          clientSignatureType: 'drawn',
          clientSignatureData: zeroDimPng,
        }),
        studioSettings,
        { auth: ownerAuth },
      ),
    ).rejects.toThrow(ContractPdfValidationError);

    const badIhdrPng = buildMinimalPngWithDimensions(100, 100, 'XXXX');
    await expect(
      generateSignedContractPdf(
        makeSampleContract({
          clientSignatureType: 'drawn',
          clientSignatureData: badIhdrPng,
        }),
        studioSettings,
        { auth: ownerAuth },
      ),
    ).rejects.toThrow(ContractPdfValidationError);

    expect(embedPngSpy).not.toHaveBeenCalled();
    embedPngSpy.mockRestore();
  });

  it('I1-V02 & I1-S04: strips /24 and /48 suffixes and always masks host bits on Certificate of Signature', async () => {
    const ipv4LeakAttempt = makeSampleContract({
      clientSignatureType: 'typed',
      clientSignatureData: 'Emma Watson',
      clientIpAnonymized: '192.0.2.123/24',
    });
    const pdfV4 = await generateSignedContractPdf(ipv4LeakAttempt, studioSettings, {
      auth: ownerAuth,
      generatedAt: new Date('2026-11-06T12:00:00.000Z'),
    });
    const certV4 = (await extractPdfTextPerPage(pdfV4)).at(-1) ?? '';
    expect(certV4).toContain('192.0.2.0/24');
    expect(certV4).not.toContain('192.0.2.123');

    const ipv6LeakAttempt = makeSampleContract({
      clientSignatureType: 'typed',
      clientSignatureData: 'Emma Watson',
      clientIpAnonymized: '2001:db8:85a3:1234::1/48',
    });
    const pdfV6 = await generateSignedContractPdf(ipv6LeakAttempt, studioSettings, {
      auth: ownerAuth,
      generatedAt: new Date('2026-11-06T12:00:00.000Z'),
    });
    const certV6 = (await extractPdfTextPerPage(pdfV6)).at(-1) ?? '';
    expect(certV6).toContain('2001:db8:85a3::/48');
    expect(certV6).not.toContain('1234');
  });
});
