import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  MAX_QUESTIONNAIRE_FILE_BYTES,
  QuestionnaireUploadValidationError,
  UnsupportedUploadTypeError,
  QuestionnaireFileTooLargeError,
  MalformedUploadError,
  detectMagicMimeType,
  sanitizeAndStripMetadata,
} from '@/server/questionnaires/exif-strip';

function buildJpegSegment(markerByte: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt8(0xff, 0);
  header.writeUInt8(markerByte, 1);
  header.writeUInt16BE(payload.byteLength + 2, 2);
  return Buffer.concat([header, payload]);
}

function buildSyntheticJpeg(options: {
  includeApp0?: boolean;
  includeApp1ExifGps?: boolean;
  includeApp1Xmp?: boolean;
  includeApp2To13?: boolean;
  includeCom?: boolean;
  includeApp14?: boolean;
  progressiveMultiScan?: boolean;
}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]; // SOI

  if (options.includeApp0 ?? true) {
    parts.push(
      buildJpegSegment(
        0xe0,
        Buffer.from([
          0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
        ]),
      ),
    );
  }

  if (options.includeApp1ExifGps) {
    parts.push(
      buildJpegSegment(
        0xe1,
        Buffer.from('Exif\0\0MM\0*\0\0\0\x08GPS_LAT=52.520008,GPS_LON=13.404954', 'ascii'),
      ),
    );
  }

  if (options.includeApp1Xmp) {
    parts.push(
      buildJpegSegment(
        0xe1,
        Buffer.from(
          'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>PrivateStudioNote</x:xmpmeta>',
          'utf8',
        ),
      ),
    );
  }

  if (options.includeApp2To13) {
    parts.push(buildJpegSegment(0xe2, Buffer.from('ICC_PROFILE_TEST_APP2', 'ascii')));
    parts.push(buildJpegSegment(0xed, Buffer.from('Photoshop 3.0\0IPTC_APP13', 'ascii')));
  }

  if (options.includeCom) {
    parts.push(buildJpegSegment(0xfe, Buffer.from('Camera serial 99887766', 'ascii')));
  }

  if (options.includeApp14) {
    parts.push(buildJpegSegment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01', 'ascii')));
  }

  // DQT, SOF0, DRI, DHT
  parts.push(buildJpegSegment(0xdb, Buffer.alloc(65, 0x10)));
  parts.push(buildJpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])));
  parts.push(buildJpegSegment(0xdd, Buffer.from([0x00, 0x04])));
  parts.push(buildJpegSegment(0xc4, Buffer.from([0x00, 0x01, 0x00])));

  // SOS with byte-stuffed 0xFF 0x00 and restart marker 0xFF 0xD0
  parts.push(buildJpegSegment(0xda, Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00])));
  parts.push(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]));

  if (options.progressiveMultiScan) {
    parts.push(buildJpegSegment(0xc4, Buffer.from([0x10, 0x01, 0x00])));
    parts.push(buildJpegSegment(0xda, Buffer.from([0x01, 0x01, 0x11, 0x01, 0x3f, 0x10])));
    parts.push(Buffer.from([0xab, 0xcd, 0xff, 0x00, 0xef]));
  }

  parts.push(Buffer.from([0xff, 0xd9])); // EOI
  return Buffer.concat(parts);
}

function buildPngChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.byteLength, 0);
  header.write(type, 4, 4, 'ascii');
  const crc = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
  return Buffer.concat([header, data, crc]);
}

function buildSyntheticPng(options: {
  includeExif?: boolean;
  includeText?: boolean;
  includeZtxt?: boolean;
  includeItxt?: boolean;
  includeColorChunks?: boolean;
}): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = buildPngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
  const chunks: Buffer[] = [signature, ihdr];

  if (options.includeColorChunks ?? true) {
    chunks.push(buildPngChunk('sRGB', Buffer.from([0x00])));
    chunks.push(buildPngChunk('gAMA', Buffer.from([0x00, 0x00, 0xb1, 0x8f])));
  }
  if (options.includeExif) {
    chunks.push(buildPngChunk('eXIf', Buffer.from('MM\0*\0\0\0\x08GPS_HOME_ADDR', 'ascii')));
  }
  if (options.includeText) {
    chunks.push(buildPngChunk('tEXt', Buffer.from('Author\0Synthetic Photographer', 'latin1')));
  }
  if (options.includeZtxt) {
    chunks.push(buildPngChunk('zTXt', Buffer.from('Comment\0\0compressed_secret', 'latin1')));
  }
  if (options.includeItxt) {
    chunks.push(
      buildPngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<xmp>GPS</xmp>', 'utf8')),
    );
  }

  chunks.push(
    buildPngChunk(
      'IDAT',
      Buffer.from([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]),
    ),
  );
  chunks.push(buildPngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function buildRiffChunk(fourcc: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 4, 'ascii');
  header.writeUInt32LE(payload.byteLength, 4);
  const pad = payload.byteLength % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0);
  return Buffer.concat([header, payload, pad]);
}

function buildSyntheticWebP(options: {
  vp8xFlags?: number;
  includeExif?: boolean;
  includeXmp?: boolean;
  oddSizedExif?: boolean;
}): Buffer {
  const chunks: Buffer[] = [];

  if (options.vp8xFlags !== undefined) {
    const vp8xPayload = Buffer.alloc(10, 0);
    vp8xPayload.writeUInt8(options.vp8xFlags, 0);
    vp8xPayload.writeUInt8(0x00, 4); // width - 1 = 0
    vp8xPayload.writeUInt8(0x00, 7); // height - 1 = 0
    chunks.push(buildRiffChunk('VP8X', vp8xPayload));
  }

  chunks.push(
    buildRiffChunk(
      'VP8 ',
      Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00]),
    ),
  );

  if (options.includeExif) {
    const payload = options.oddSizedExif
      ? Buffer.from('Exif\0\0GPS=52.5,13.4!', 'ascii') // odd length (19)
      : Buffer.from('Exif\0\0GPS=52.5,13.4', 'ascii');
    chunks.push(buildRiffChunk('EXIF', payload));
  }

  if (options.includeXmp) {
    chunks.push(buildRiffChunk('XMP ', Buffer.from('<x:xmpmeta>PrivateXMP</x:xmpmeta>', 'utf8')));
  }

  const body = Buffer.concat(chunks);
  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(4 + body.byteLength, 4);
  riffHeader.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([riffHeader, body]);
}

function listJpegMarkerBytes(buf: Buffer): number[] {
  const markers: number[] = [];
  let offset = 2;
  while (offset + 1 < buf.byteLength) {
    while (offset < buf.byteLength && buf.readUInt8(offset) === 0xff) {
      offset += 1;
    }
    if (offset >= buf.byteLength) break;
    const marker = buf.readUInt8(offset);
    offset += 1;
    markers.push(marker);
    if (marker === 0xd9) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const segLen = buf.readUInt16BE(offset);
    offset += segLen;
    if (marker === 0xda) {
      while (offset + 1 < buf.byteLength) {
        if (buf.readUInt8(offset) === 0xff) {
          const next = buf.readUInt8(offset + 1);
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            offset += 2;
            continue;
          }
          if (next === 0xff) {
            offset += 1;
            continue;
          }
          break;
        }
        offset += 1;
      }
    }
  }
  return markers;
}

function listPngChunkTypes(buf: Buffer): string[] {
  const types: string[] = [];
  let offset = 8;
  while (offset + 12 <= buf.byteLength) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    types.push(type);
    offset += 12 + len;
    if (type === 'IEND') break;
  }
  return types;
}

function listWebpChunks(buf: Buffer): { fourcc: string; payload: Buffer }[] {
  const items: { fourcc: string; payload: Buffer }[] = [];
  let offset = 12;
  while (offset + 8 <= buf.byteLength) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const payload = buf.subarray(offset + 8, offset + 8 + size);
    items.push({ fourcc, payload });
    offset += 8 + size + (size % 2);
  }
  return items;
}

describe('TASK-0078: Pure-TS Magic-Byte Validation & EXIF/GPS Metadata Stripping (AC-1, AC-2)', () => {
  it('AC-1: strips JPEG APP1 (EXIF/GPS/XMP), APP2-APP13, and COM while preserving APP0, SOF, DHT, DQT, DRI, SOS, and EOI', () => {
    const raw = buildSyntheticJpeg({
      includeApp0: true,
      includeApp1ExifGps: true,
      includeApp1Xmp: true,
      includeApp2To13: true,
      includeCom: true,
      includeApp14: true,
      progressiveMultiScan: true,
    });

    expect(detectMagicMimeType(raw)).toEqual({ mimeType: 'image/jpeg', extension: '.jpg' });

    const res = sanitizeAndStripMetadata(raw);
    expect(res.mimeType).toBe('image/jpeg');
    expect(res.extension).toBe('.jpg');
    expect(res.exifStripped).toBe(true);
    expect(res.byteSize).toBe(res.sanitizedBuffer.byteLength);
    expect(res.byteSize).toBeLessThan(raw.byteLength);
    expect(detectMagicMimeType(res.sanitizedBuffer)).toEqual({
      mimeType: 'image/jpeg',
      extension: '.jpg',
    });

    const markers = listJpegMarkerBytes(res.sanitizedBuffer);
    expect(markers).not.toContain(0xe1); // APP1
    expect(markers).not.toContain(0xe2); // APP2
    expect(markers).not.toContain(0xed); // APP13
    expect(markers).not.toContain(0xfe); // COM

    expect(markers).toContain(0xe0); // APP0
    expect(markers).toContain(0xee); // APP14
    expect(markers).toContain(0xdb); // DQT
    expect(markers).toContain(0xc0); // SOF0
    expect(markers).toContain(0xdd); // DRI
    expect(markers).toContain(0xc4); // DHT
    expect(markers).toContain(0xda); // SOS
    expect(markers[markers.length - 1]).toBe(0xd9); // EOI

    const textView = res.sanitizedBuffer.toString('latin1');
    expect(textView).not.toContain('GPS_LAT=52.520008');
    expect(textView).not.toContain('PrivateStudioNote');
    expect(textView).not.toContain('Camera serial');
    expect(textView).not.toContain('ICC_PROFILE_TEST_APP2');
  });

  it('AC-1: strips PNG eXIf, tEXt, zTXt, and iTXt chunks while preserving IHDR, color/gamma, IDAT, and IEND', () => {
    const raw = buildSyntheticPng({
      includeExif: true,
      includeText: true,
      includeZtxt: true,
      includeItxt: true,
      includeColorChunks: true,
    });

    expect(detectMagicMimeType(raw)).toEqual({ mimeType: 'image/png', extension: '.png' });

    const res = sanitizeAndStripMetadata(raw);
    expect(res.mimeType).toBe('image/png');
    expect(res.extension).toBe('.png');
    expect(res.exifStripped).toBe(true);
    expect(res.byteSize).toBe(res.sanitizedBuffer.byteLength);
    expect(detectMagicMimeType(res.sanitizedBuffer)).toEqual({
      mimeType: 'image/png',
      extension: '.png',
    });

    const chunkTypes = listPngChunkTypes(res.sanitizedBuffer);
    expect(chunkTypes).toEqual(['IHDR', 'sRGB', 'gAMA', 'IDAT', 'IEND']);
    expect(res.sanitizedBuffer.toString('latin1')).not.toContain('GPS_HOME_ADDR');
    expect(res.sanitizedBuffer.toString('latin1')).not.toContain('Synthetic Photographer');
  });

  it('AC-1: strips WebP EXIF and XMP chunks (including odd-size padding), clears VP8X EXIF/XMP flags while preserving ICC/Alpha/Animation, and updates RIFF size', () => {
    // VP8X flags: ICC (0x20) | Alpha (0x10) | EXIF (0x08) | XMP (0x04) | Anim (0x02) = 0x3e
    const raw = buildSyntheticWebP({
      vp8xFlags: 0x3e,
      includeExif: true,
      includeXmp: true,
      oddSizedExif: true,
    });

    expect(detectMagicMimeType(raw)).toEqual({ mimeType: 'image/webp', extension: '.webp' });

    const res = sanitizeAndStripMetadata(raw);
    expect(res.mimeType).toBe('image/webp');
    expect(res.extension).toBe('.webp');
    expect(res.exifStripped).toBe(true);
    expect(res.byteSize).toBe(res.sanitizedBuffer.byteLength);

    // RIFF header size must equal total byte length - 8
    expect(res.sanitizedBuffer.readUInt32LE(4)).toBe(res.sanitizedBuffer.byteLength - 8);

    const chunks = listWebpChunks(res.sanitizedBuffer);
    expect(chunks.map((c) => c.fourcc)).toEqual(['VP8X', 'VP8 ']);
    const vp8x = chunks[0];
    expect(vp8x).toBeDefined();
    // EXIF (0x08) and XMP (0x04) cleared; ICC (0x20) | Alpha (0x10) | Anim (0x02) = 0x32 preserved
    expect(vp8x?.payload.readUInt8(0)).toBe(0x32);
    expect(res.sanitizedBuffer.toString('utf8')).not.toContain('PrivateXMP');
    expect(res.sanitizedBuffer.toString('ascii')).not.toContain('GPS=52.5');
  });

  it('AC-1: validates %PDF- magic header and returns exifStripped === false for PDFs', () => {
    const pdf = Buffer.from('%PDF-1.7\n%Venue floorplan\n%%EOF\n', 'utf8');
    const res = sanitizeAndStripMetadata(pdf);
    expect(res.mimeType).toBe('application/pdf');
    expect(res.extension).toBe('.pdf');
    expect(res.exifStripped).toBe(false);
    expect(res.byteSize).toBe(pdf.byteLength);
    expect(res.sanitizedBuffer.equals(pdf)).toBe(true);
  });

  it('AC-2: rejects SVG, HTML, XML, ZIP, executable payloads, and spoofed non-image bytes with UnsupportedUploadTypeError', () => {
    const rejectedPayloads: Buffer[] = [
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        'utf8',
      ),
      Buffer.from('  <?xml version="1.0"?><svg onload="alert(1)"/>', 'utf8'),
      Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>', 'utf8'),
      Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
      Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), // ZIP
      Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), // PE/EXE
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), // ELF
      Buffer.from('not actually a jpg file even if named photo.jpg', 'utf8'),
      Buffer.alloc(0),
    ];

    for (const payload of rejectedPayloads) {
      expect(detectMagicMimeType(payload)).toBeNull();
      expect(() => sanitizeAndStripMetadata(payload)).toThrow(UnsupportedUploadTypeError);
    }

    // Allowed MIME subset restriction also rejects valid PDF when only images are allowed
    const pdf = Buffer.from('%PDF-1.7\n%%EOF\n', 'utf8');
    expect(() =>
      sanitizeAndStripMetadata(pdf, MAX_QUESTIONNAIRE_FILE_BYTES, ['image/jpeg', 'image/png']),
    ).toThrow(UnsupportedUploadTypeError);
  });

  it('AC-2: enforces size cap (hard cap 10 MiB) and rejects malformed/truncated containers', () => {
    const smallPdf = Buffer.from('%PDF-1.7\n1234567890\n%%EOF\n', 'utf8');
    expect(() => sanitizeAndStripMetadata(smallPdf, 10)).toThrow(QuestionnaireFileTooLargeError);

    const oversizedBuffer = Buffer.alloc(MAX_QUESTIONNAIRE_FILE_BYTES + 1);
    oversizedBuffer.write('%PDF-', 0, 5, 'ascii');
    expect(() => sanitizeAndStripMetadata(oversizedBuffer)).toThrow(QuestionnaireFileTooLargeError);

    // Truncated JPEG without EOI
    const truncatedJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    expect(() => sanitizeAndStripMetadata(truncatedJpeg)).toThrow(MalformedUploadError);

    // Truncated PNG without IEND
    const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(() => sanitizeAndStripMetadata(truncatedPng)).toThrow(MalformedUploadError);

    // Truncated WebP RIFF container
    const truncatedWebp = Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8 ', 'ascii');
    expect(() => sanitizeAndStripMetadata(truncatedWebp)).toThrow(MalformedUploadError);

    // Invalid maxBytes
    expect(() => sanitizeAndStripMetadata(smallPdf, 0)).toThrow(QuestionnaireUploadValidationError);
    expect(() => sanitizeAndStripMetadata(smallPdf, Number.NaN)).toThrow(
      QuestionnaireUploadValidationError,
    );
  });

  it('AC-1 & AC-2: handles JPEG fill bytes, standalone markers, WebP VP8L/odd-size chunks, and rejects every malformed container branch', () => {
    // JPEG with extra 0xFF padding, TEM (0x01) standalone marker, and 0xFF 0xFF inside SOS entropy
    const complexJpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xff, 0x01]), // SOI + fill FF + TEM
      buildJpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
      buildJpegSegment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
      Buffer.from([0x11, 0xff, 0xff, 0x00, 0xff, 0xd9]), // SOS with FF FF 00 stuffing + EOI
    ]);
    const jpegRes = sanitizeAndStripMetadata(new Uint8Array(complexJpeg));
    expect(jpegRes.mimeType).toBe('image/jpeg');
    expect(jpegRes.exifStripped).toBe(true);

    // WebP with odd-sized VP8L chunk (no VP8X) + odd-sized trailing EXIF without EOF pad
    const vp8lOddPayload = Buffer.from([0x2f, 0x00, 0x00, 0x00, 0x10]); // 5 bytes (odd)
    const vp8lChunk = buildRiffChunk('VP8L', vp8lOddPayload);
    const body = Buffer.concat([vp8lChunk]);
    const webpHeader = Buffer.alloc(12);
    webpHeader.write('RIFF', 0, 4, 'ascii');
    webpHeader.writeUInt32LE(4 + body.byteLength, 4);
    webpHeader.write('WEBP', 8, 4, 'ascii');
    const webpRes = sanitizeAndStripMetadata(Buffer.concat([webpHeader, body]));
    expect(webpRes.mimeType).toBe('image/webp');
    expect(webpRes.sanitizedBuffer.readUInt32LE(4)).toBe(webpRes.sanitizedBuffer.byteLength - 8);

    // Malformed JPEG variants
    const badJpegs: Buffer[] = [
      Buffer.from([0xff, 0xd8, 0xff]), // truncated marker
      Buffer.from([0xff, 0xd8, 0xff, 0x01, 0x00, 0x00]), // expected 0xFF marker prefix after TEM
      Buffer.from([0xff, 0xd8, 0xff, 0x00]), // unexpected 0x00 marker outside SOS
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]), // truncated segment length
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]), // invalid segment length < 2
      Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xff]), // truncated SOS entropy stream
      Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0x12, 0x34]), // SOS missing terminating marker
    ];
    for (const bad of badJpegs) {
      expect(() => sanitizeAndStripMetadata(bad)).toThrow(MalformedUploadError);
    }

    // Malformed PNG variants
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const badPngs: Buffer[] = [
      Buffer.concat([pngSig, buildPngChunk('IHDR', Buffer.alloc(12))]), // bad IHDR len
      Buffer.concat([pngSig, buildPngChunk('1234', Buffer.alloc(13))]), // non-alpha chunk type
      Buffer.concat([pngSig, buildPngChunk('IDAT', Buffer.from([1, 2]))]), // missing leading IHDR
      Buffer.concat([
        pngSig,
        buildPngChunk('IHDR', Buffer.alloc(13)),
        buildPngChunk('IEND', Buffer.from([0x01])), // non-zero IEND
      ]),
      Buffer.concat([pngSig, buildPngChunk('IHDR', Buffer.alloc(13))]), // missing IDAT & IEND
      Buffer.concat([
        pngSig,
        Buffer.from([0x00, 0x00, 0x00, 0xff, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x00]),
      ]), // chunk length overflows buffer
    ];
    for (const bad of badPngs) {
      expect(() => sanitizeAndStripMetadata(bad)).toThrow(MalformedUploadError);
    }

    // Malformed WebP variants
    const badWebps: Buffer[] = [
      Buffer.from('RIFF\x02\x00\x00\x00WEBP', 'ascii'), // riffSize < 4
      Buffer.from('RIFF\xff\x00\x00\x00WEBP', 'ascii'), // riffSize > buffer
      Buffer.from('RIFF\x08\x00\x00\x00WEBPVP8 ', 'ascii'), // truncated chunk header
      Buffer.from('RIFF\x0c\x00\x00\x00WEBPVP8 \xff\x00\x00\x00', 'ascii'), // chunk overflows RIFF
      Buffer.concat([
        Buffer.from('RIFF\x0f\x00\x00\x00WEBP', 'ascii'),
        buildRiffChunk('VP8X', Buffer.from([0x00, 0x00, 0x00])), // VP8X len < 10
      ]),
      Buffer.concat([
        Buffer.from('RIFF\x0e\x00\x00\x00WEBP', 'ascii'),
        buildRiffChunk('ICCP', Buffer.from([0x01, 0x02])), // missing bitstream chunk
      ]),
    ];
    for (const bad of badWebps) {
      expect(() => sanitizeAndStripMetadata(bad)).toThrow(MalformedUploadError);
    }
  });
});
