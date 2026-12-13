import 'server-only';

export const MAX_QUESTIONNAIRE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB hard cap

export type QuestionnaireAllowedMimeType =
  'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export type QuestionnaireAllowedExtension = '.jpg' | '.png' | '.webp' | '.pdf';

export interface DetectedUploadType {
  mimeType: QuestionnaireAllowedMimeType;
  extension: QuestionnaireAllowedExtension;
}

export interface SanitizedUploadResult {
  sanitizedBuffer: Buffer;
  mimeType: QuestionnaireAllowedMimeType;
  extension: QuestionnaireAllowedExtension;
  exifStripped: boolean;
  byteSize: number;
}

export class QuestionnaireUploadValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code = 'UPLOAD_VALIDATION_ERROR', statusCode = 400) {
    super(message);
    this.name = 'QuestionnaireUploadValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class UnsupportedUploadTypeError extends QuestionnaireUploadValidationError {
  constructor(
    message = 'Unsupported upload file type: only JPEG, PNG, WebP, and PDF payloads are permitted',
  ) {
    super(message, 'UNSUPPORTED_UPLOAD_TYPE', 415);
    this.name = 'UnsupportedUploadTypeError';
  }
}

export class QuestionnaireFileTooLargeError extends QuestionnaireUploadValidationError {
  constructor(message = 'Uploaded file exceeds maximum allowed byte size') {
    super(message, 'FILE_TOO_LARGE', 413);
    this.name = 'QuestionnaireFileTooLargeError';
  }
}

export class MalformedUploadError extends QuestionnaireUploadValidationError {
  constructor(message = 'Uploaded file structure is malformed or truncated') {
    super(message, 'MALFORMED_UPLOAD', 400);
    this.name = 'MalformedUploadError';
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STRIPPED_PNG_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt']);
const WEBP_FLAG_EXIF = 0x08;
const WEBP_FLAG_XMP = 0x04;

/**
 * Inspects leading magic bytes strictly (ignoring client Content-Type and filename extension).
 * Returns null for SVG, HTML, XML, ZIP, executables, or unrecognized payloads.
 */
export function detectMagicMimeType(buffer: Uint8Array | Buffer): DetectedUploadType | null {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  if (
    buf.byteLength >= 3 &&
    buf.readUInt8(0) === 0xff &&
    buf.readUInt8(1) === 0xd8 &&
    buf.readUInt8(2) === 0xff
  ) {
    return { mimeType: 'image/jpeg', extension: '.jpg' };
  }

  if (buf.byteLength >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { mimeType: 'image/png', extension: '.png' };
  }

  if (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', extension: '.webp' };
  }

  if (buf.byteLength >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', extension: '.pdf' };
  }

  return null;
}

function shouldStripJpegMarker(marker: number): boolean {
  // APP1 (EXIF/XMP), APP2-APP13 (ICC/IPTC/Photoshop/etc.), and COM (comment)
  return marker === 0xe1 || (marker >= 0xe2 && marker <= 0xed) || marker === 0xfe;
}

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/**
 * Pure-TS JPEG metadata stripper: removes APP1 (EXIF/XMP), APP2-APP13, and COM segments
 * while preserving SOI, APP0, SOF*, DHT, DQT, DRI, SOS entropy streams, and EOI.
 */
function stripJpegMetadata(buf: Buffer): Buffer {
  if (buf.byteLength < 4 || buf.readUInt8(0) !== 0xff || buf.readUInt8(1) !== 0xd8) {
    throw new MalformedUploadError('Invalid JPEG SOI header');
  }

  const out: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  let foundEoi = false;

  while (offset < buf.byteLength) {
    if (buf.readUInt8(offset) !== 0xff) {
      throw new MalformedUploadError('Expected JPEG marker prefix 0xFF');
    }

    while (offset < buf.byteLength && buf.readUInt8(offset) === 0xff) {
      offset += 1;
    }

    if (offset >= buf.byteLength) {
      throw new MalformedUploadError('Truncated JPEG marker');
    }

    const marker = buf.readUInt8(offset);
    offset += 1;

    if (marker === 0x00) {
      throw new MalformedUploadError('Unexpected byte-stuffed marker outside JPEG entropy stream');
    }

    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      foundEoi = true;
      break;
    }

    if (isStandaloneJpegMarker(marker)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buf.byteLength) {
      throw new MalformedUploadError('Truncated JPEG segment length');
    }

    const segLength = buf.readUInt16BE(offset);
    if (segLength < 2 || offset + segLength > buf.byteLength) {
      throw new MalformedUploadError('Invalid JPEG segment length');
    }

    if (marker === 0xda) {
      // SOS segment followed by entropy-coded scan stream until the next non-stuffed/non-RST marker
      const scanHeaderEnd = offset + segLength;
      let scanPos = scanHeaderEnd;

      while (scanPos < buf.byteLength) {
        if (buf.readUInt8(scanPos) !== 0xff) {
          scanPos += 1;
          continue;
        }
        if (scanPos + 1 >= buf.byteLength) {
          throw new MalformedUploadError('Truncated JPEG entropy stream');
        }
        const nextByte = buf.readUInt8(scanPos + 1);
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          scanPos += 2;
          continue;
        }
        if (nextByte === 0xff) {
          scanPos += 1;
          continue;
        }
        break;
      }

      if (scanPos >= buf.byteLength) {
        throw new MalformedUploadError('JPEG entropy stream missing terminating marker');
      }

      out.push(Buffer.from([0xff, 0xda]), buf.subarray(offset, scanPos));
      offset = scanPos;
      continue;
    }

    if (!shouldStripJpegMarker(marker)) {
      out.push(Buffer.from([0xff, marker]), buf.subarray(offset, offset + segLength));
    }

    offset += segLength;
  }

  if (!foundEoi) {
    throw new MalformedUploadError('JPEG stream missing EOI marker');
  }

  return Buffer.concat(out);
}

/**
 * Pure-TS PNG metadata stripper: removes `eXIf`, `tEXt`, `zTXt`, and `iTXt` ancillary chunks
 * while preserving `IHDR`, `PLTE`, `IDAT`, `IEND`, and color/gamma chunks verbatim.
 */
function stripPngMetadata(buf: Buffer): Buffer {
  if (buf.byteLength < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new MalformedUploadError('Invalid PNG signature');
  }

  const out: Buffer[] = [buf.subarray(0, 8)];
  let offset = 8;
  let seenIhdr = false;
  let seenIdat = false;
  let seenIend = false;

  while (offset < buf.byteLength) {
    if (offset + 12 > buf.byteLength) {
      throw new MalformedUploadError('Truncated PNG chunk header');
    }

    const length = buf.readUInt32BE(offset);
    if (length > 0x7fffffff || offset + 12 + length > buf.byteLength) {
      throw new MalformedUploadError('Invalid PNG chunk length');
    }

    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (!/^[A-Za-z]{4}$/.test(chunkType)) {
      throw new MalformedUploadError('Invalid PNG chunk type');
    }

    if (!seenIhdr) {
      if (chunkType !== 'IHDR' || length !== 13) {
        throw new MalformedUploadError('PNG must start with valid IHDR chunk');
      }
      seenIhdr = true;
    }

    if (chunkType === 'IDAT') {
      seenIdat = true;
    }

    const totalChunkLength = 12 + length;

    if (!STRIPPED_PNG_CHUNKS.has(chunkType)) {
      out.push(buf.subarray(offset, offset + totalChunkLength));
    }

    offset += totalChunkLength;

    if (chunkType === 'IEND') {
      if (length !== 0) {
        throw new MalformedUploadError('PNG IEND chunk must have zero length');
      }
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIdat || !seenIend) {
    throw new MalformedUploadError('PNG missing required IHDR, IDAT, or IEND chunk');
  }

  return Buffer.concat(out);
}

/**
 * Pure-TS WebP metadata stripper: removes `EXIF` and `XMP ` RIFF chunks, clears EXIF/XMP
 * feature bits inside `VP8X` if present, and recalculates the RIFF container length header.
 */
function stripWebpMetadata(buf: Buffer): Buffer {
  if (
    buf.byteLength < 12 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    throw new MalformedUploadError('Invalid WebP RIFF header');
  }

  const declaredRiffSize = buf.readUInt32LE(4);
  if (declaredRiffSize < 4 || 8 + declaredRiffSize > buf.byteLength) {
    throw new MalformedUploadError('Invalid WebP RIFF container size');
  }

  const riffEnd = 8 + declaredRiffSize;
  const keptChunks: Buffer[] = [];
  let offset = 12;
  let hasBitstreamChunk = false;

  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) {
      throw new MalformedUploadError('Truncated WebP chunk header');
    }

    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (offset + 8 + chunkSize > riffEnd) {
      throw new MalformedUploadError('WebP chunk exceeds RIFF container bounds');
    }

    const padSize = chunkSize % 2;
    const actualPad = offset + 8 + chunkSize + padSize <= riffEnd ? padSize : 0;

    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      if (fourcc === 'VP8 ' || fourcc === 'VP8L' || fourcc === 'ANMF') {
        hasBitstreamChunk = true;
      }

      if (fourcc === 'VP8X') {
        if (chunkSize < 10) {
          throw new MalformedUploadError('Invalid WebP VP8X chunk length');
        }
        const vp8xChunk = Buffer.from(buf.subarray(offset, offset + 8 + chunkSize));
        const flags = vp8xChunk.readUInt8(8);
        vp8xChunk.writeUInt8(flags & ~(WEBP_FLAG_EXIF | WEBP_FLAG_XMP), 8);
        keptChunks.push(vp8xChunk);
      } else {
        keptChunks.push(buf.subarray(offset, offset + 8 + chunkSize));
      }

      if (padSize === 1) {
        keptChunks.push(Buffer.from([0x00]));
      }
    }

    offset += 8 + chunkSize + actualPad;
  }

  if (!hasBitstreamChunk) {
    throw new MalformedUploadError('WebP container missing image bitstream chunk');
  }

  const body = Buffer.concat(keptChunks);
  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(4 + body.byteLength, 4);
  riffHeader.write('WEBP', 8, 4, 'ascii');

  return Buffer.concat([riffHeader, body]);
}

/**
 * Validates magic bytes (ignoring client Content-Type/filename), enforces the bounded size cap
 * (max 10 MiB), and strips EXIF/GPS/XMP/comment metadata chunks from JPEG, PNG, and WebP images.
 */
export function sanitizeAndStripMetadata(
  rawBuffer: Uint8Array | Buffer,
  maxBytes: number = MAX_QUESTIONNAIRE_FILE_BYTES,
  allowedMimeTypes?: readonly QuestionnaireAllowedMimeType[],
): SanitizedUploadResult {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new QuestionnaireUploadValidationError(
      'Maximum upload size must be a positive byte count',
    );
  }

  const effectiveMaxBytes = Math.min(maxBytes, MAX_QUESTIONNAIRE_FILE_BYTES);
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);

  if (buf.byteLength > effectiveMaxBytes) {
    throw new QuestionnaireFileTooLargeError(
      `Uploaded file exceeds maximum allowed size of ${String(effectiveMaxBytes)} bytes`,
    );
  }

  const detected = detectMagicMimeType(buf);
  if (!detected) {
    throw new UnsupportedUploadTypeError();
  }

  if (allowedMimeTypes && !allowedMimeTypes.includes(detected.mimeType)) {
    throw new UnsupportedUploadTypeError(
      `MIME type ${detected.mimeType} is not permitted for this questionnaire field`,
    );
  }

  if (detected.mimeType === 'application/pdf') {
    const pdfCopy = Buffer.from(buf);
    return {
      sanitizedBuffer: pdfCopy,
      mimeType: 'application/pdf',
      extension: '.pdf',
      exifStripped: false,
      byteSize: pdfCopy.byteLength,
    };
  }

  let sanitizedBuffer: Buffer;
  if (detected.mimeType === 'image/jpeg') {
    sanitizedBuffer = stripJpegMetadata(buf);
  } else if (detected.mimeType === 'image/png') {
    sanitizedBuffer = stripPngMetadata(buf);
  } else {
    sanitizedBuffer = stripWebpMetadata(buf);
  }

  return {
    sanitizedBuffer,
    mimeType: detected.mimeType,
    extension: detected.extension,
    exifStripped: true,
    byteSize: sanitizedBuffer.byteLength,
  };
}
