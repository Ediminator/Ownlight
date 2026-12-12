import { describe, it, expect } from 'vitest';
import { signContractSchema } from '@/server/contracts/schema';
import {
  validateDrawnPngDataUri,
  validateTypedSignatureText,
} from '@/server/contracts/signature-validation';

/**
 * Generates a minimal valid 1x1 PNG buffer (with valid PNG signature and IHDR chunk).
 */
function createValidPngDataUri(width = 120, height = 40): string {
  const buf = Buffer.alloc(33);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length = 13
  buf.writeUInt32BE(13, 8);
  // Chunk type = IHDR
  buf.write('IHDR', 12, 'ascii');
  // Width & Height
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  // Bit depth 8, color type 6 (RGBA), compression 0, filter 0, interlace 0
  buf[24] = 8;
  buf[25] = 6;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

const VALID_SIGNING_FIXTURE = 'valid-256-bit-fixture-value-123456';
const SHORT_SIGNING_FIXTURE = 'valid-fixture-123456';

describe('TASK-0070: Client Signing Schema & Signature Validation', () => {
  const validPngUri = createValidPngDataUri();

  it('AC-2: accepts valid drawn PNG signature payload with eIDAS consent', () => {
    const res = signContractSchema.safeParse({
      token: VALID_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma.watson@example.com',
      signatureType: 'drawn',
      signatureData: validPngUri,
      consentConfirmed: true,
    });

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.signerName).toBe('Emma Watson');
      expect(res.data.signerEmail).toBe('emma.watson@example.com');
      expect(res.data.signatureType).toBe('drawn');
    }
  });

  it('AC-2: accepts valid typed signature payload with eIDAS consent', () => {
    const res = signContractSchema.safeParse({
      token: VALID_SIGNING_FIXTURE,
      signerName: 'Liam Müller',
      signerEmail: 'liam@example.org',
      signatureType: 'typed',
      signatureData: 'Liam Müller',
      consentConfirmed: true,
    });

    expect(res.success).toBe(true);
  });

  it('AC-2: rejects submission when eIDAS/BGB consent checkbox is false or missing', () => {
    const resFalse = signContractSchema.safeParse({
      token: VALID_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: false,
    });
    expect(resFalse.success).toBe(false);

    const resMissing = signContractSchema.safeParse({
      token: VALID_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
    });
    expect(resMissing.success).toBe(false);
  });

  it('AC-2 / Security: rejects SVG, HTML, or javascript: XSS payloads disguised as drawn signatures', () => {
    const svgXss = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';
    const htmlInPngPrefix = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;

    expect(validateDrawnPngDataUri(svgXss).valid).toBe(false);
    expect(validateDrawnPngDataUri(htmlInPngPrefix).valid).toBe(false);

    const schemaSvg = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'drawn',
      signatureData: svgXss,
      consentConfirmed: true,
    });
    expect(schemaSvg.success).toBe(false);

    const schemaFakePng = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'drawn',
      signatureData: htmlInPngPrefix,
      consentConfirmed: true,
    });
    expect(schemaFakePng.success).toBe(false);
  });

  it('AC-2 / Security: rejects oversized PNG dimensions (pixel-flood DoS defense)', () => {
    const hugePng = createValidPngDataUri(4096, 4096);
    expect(validateDrawnPngDataUri(hugePng).valid).toBe(false);

    const res = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'drawn',
      signatureData: hugePng,
      consentConfirmed: true,
    });
    expect(res.success).toBe(false);
  });

  it('AC-2 / Security: rejects typed signatures with HTML tags, control chars, or > 200 chars', () => {
    expect(validateTypedSignatureText('<script>alert(1)</script>').valid).toBe(false);
    expect(validateTypedSignatureText('Emma\x00Watson').valid).toBe(false);
    expect(validateTypedSignatureText('A'.repeat(201)).valid).toBe(false);
    expect(validateTypedSignatureText('   ').valid).toBe(false);

    const res = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: '<img src=x onerror=alert(1)>',
      consentConfirmed: true,
    });
    expect(res.success).toBe(false);
  });

  it('AC-2 / Security: rejects oversized signature payloads (> 350,000 chars) and unknown extra fields (.strict)', () => {
    const oversized = `data:image/png;base64,${'A'.repeat(360_000)}`;
    const resOversized = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'drawn',
      signatureData: oversized,
      consentConfirmed: true,
    });
    expect(resOversized.success).toBe(false);

    const resExtra = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: true,
      status: 'signed',
    });
    expect(resExtra.success).toBe(false);
  });

  it('AC-5: rejects invalid email format and empty signerName or token', () => {
    const badEmail = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: 'Emma Watson',
      signerEmail: 'not-an-email',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: true,
    });
    expect(badEmail.success).toBe(false);

    const emptyName = signContractSchema.safeParse({
      token: SHORT_SIGNING_FIXTURE,
      signerName: '   ',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: true,
    });
    expect(emptyName.success).toBe(false);

    const emptyToken = signContractSchema.safeParse({
      token: '',
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: true,
    });
    expect(emptyToken.success).toBe(false);
  });

  it('AC-2 / Security: validates edge cases in validateDrawnPngDataUri and validateTypedSignatureText', () => {
    expect(validateDrawnPngDataUri('').valid).toBe(false);
    expect(validateDrawnPngDataUri('data:image/png;base64,').valid).toBe(false);
    expect(validateDrawnPngDataUri('data:image/png;base64,not!valid*b64').valid).toBe(false);
    expect(validateDrawnPngDataUri('data:image/png;base64,AQID').valid).toBe(false);

    // Valid PNG magic but missing IHDR tag
    const noIhdr = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(noIhdr, 0);
    noIhdr.write('XXXX', 12, 'ascii');
    expect(
      validateDrawnPngDataUri(`data:image/png;base64,${noIhdr.toString('base64')}`).valid,
    ).toBe(false);

    expect(validateTypedSignatureText('').valid).toBe(false);
    expect(validateTypedSignatureText('Emma > Liam').valid).toBe(false);
  });
});
