const MAX_SIGNATURE_DATA_CHARS = 350_000;
const MAX_TYPED_SIGNATURE_CHARS = 200;
const MAX_PNG_WIDTH = 2048;
const MAX_PNG_HEIGHT = 2048;
const MAX_PNG_PIXELS = 2_000_000;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_DATA_URI_PREFIX = 'data:image/png;base64,';

export interface SignatureValidationResult {
  valid: boolean;
  reason?: string;
}

function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(base64, 'base64');
      return new Uint8Array(buf);
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  const b0 = bytes.at(offset) ?? 0;
  const b1 = bytes.at(offset + 1) ?? 0;
  const b2 = bytes.at(offset + 2) ?? 0;
  const b3 = bytes.at(offset + 3) ?? 0;
  return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

/**
 * Validates a drawn canvas signature payload:
 * - Strictly enforces `data:image/png;base64,` prefix (rejects SVG, HTML, javascript: XSS payloads)
 * - Verifies PNG magic bytes and IHDR chunk header
 * - Bounds image dimensions (`1..2048` px, `<= 2,000,000` pixels) to prevent pixel-flood OOM DoS
 * - Caps string length to 350,000 characters
 */
export function validateDrawnPngDataUri(dataUri: string): SignatureValidationResult {
  if (!dataUri || typeof dataUri !== 'string') {
    return { valid: false, reason: 'Drawn signature payload is required' };
  }
  if (dataUri.length > MAX_SIGNATURE_DATA_CHARS) {
    return { valid: false, reason: 'Drawn signature payload exceeds maximum allowed size' };
  }
  if (!dataUri.startsWith(PNG_DATA_URI_PREFIX)) {
    return { valid: false, reason: 'Drawn signature must be a PNG data URI' };
  }

  const b64 = dataUri.slice(PNG_DATA_URI_PREFIX.length).trim();
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
    return { valid: false, reason: 'Drawn signature contains invalid base64 data' };
  }

  const decoded = decodeBase64Bytes(b64);
  if (!decoded || decoded.length < 24) {
    return { valid: false, reason: 'Drawn signature is not a valid PNG image' };
  }

  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (decoded.at(i) !== PNG_MAGIC.at(i)) {
      return { valid: false, reason: 'Invalid PNG magic header' };
    }
  }

  const ihdrTag = String.fromCharCode(
    decoded[12] ?? 0,
    decoded[13] ?? 0,
    decoded[14] ?? 0,
    decoded[15] ?? 0,
  );
  if (ihdrTag !== 'IHDR') {
    return { valid: false, reason: 'Invalid PNG signature image: missing IHDR header' };
  }

  const width = readUint32BE(decoded, 16);
  const height = readUint32BE(decoded, 20);
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_PNG_WIDTH ||
    height > MAX_PNG_HEIGHT ||
    width * height > MAX_PNG_PIXELS
  ) {
    return { valid: false, reason: 'Signature PNG dimensions exceed maximum permitted bounds' };
  }

  return { valid: true };
}

/**
 * Validates a typed signature string:
 * - Non-empty after trimming, max 200 characters
 * - Rejects ASCII control characters and angle brackets (`<`, `>`) to prevent XSS injection
 */
export function validateTypedSignatureText(text: string): SignatureValidationResult {
  if (!text || typeof text !== 'string') {
    return { valid: false, reason: 'Typed signature is required' };
  }
  if (/[\x00-\x1F\x7F]/.test(text)) {
    return { valid: false, reason: 'Typed signature contains invalid control characters' };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { valid: false, reason: 'Typed signature is required' };
  }
  if (trimmed.length > MAX_TYPED_SIGNATURE_CHARS) {
    return { valid: false, reason: 'Typed signature must not exceed 200 characters' };
  }
  if (trimmed.includes('<') || trimmed.includes('>')) {
    return { valid: false, reason: 'Typed signature contains disallowed characters' };
  }
  return { valid: true };
}
