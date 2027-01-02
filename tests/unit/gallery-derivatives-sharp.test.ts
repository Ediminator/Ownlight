import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';

vi.mock('server-only', () => ({}));

import {
  buildWatermarkSvg,
  detectGalleryImageMimeType,
  detectGalleryVideoMimeType,
  escapeXmlEntities,
  extractVideoPosterWithFfmpeg,
  generateImageDerivatives,
  isGalleryFfmpegEnabled,
  sanitizeWatermarkText,
  GalleryDerivativeProcessingError,
  GalleryImagePixelLimitError,
  UnsupportedGalleryMediaError,
} from '@/server/galleries/derivatives';

/**
 * Patches a valid 1x1 PNG's IHDR dimensions (and CRC32) to simulate an oversized pixel-bomb
 * header without allocating a large pixel buffer.
 */
async function buildCraftedPngWithDimensions(width: number, height: number): Promise<Buffer> {
  const basePng = await sharp({
    create: { width: 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  const patched = Buffer.from(basePng);
  patched.writeUInt32BE(width, 16);
  patched.writeUInt32BE(height, 20);
  patched.writeUInt32BE(crc32(patched.subarray(12, 29)) >>> 0, 29);
  return patched;
}

describe('TASK-0119 AC-1 & AC-2: Image Derivatives, EXIF/GPS Stripping & Watermarking', () => {
  const originalFfmpegEnv = process.env.GALLERY_ENABLE_FFMPEG;

  beforeEach(() => {
    delete process.env.GALLERY_ENABLE_FFMPEG;
  });

  afterEach(() => {
    if (originalFfmpegEnv === undefined) {
      delete process.env.GALLERY_ENABLE_FFMPEG;
    } else {
      process.env.GALLERY_ENABLE_FFMPEG = originalFfmpegEnv;
    }
  });

  it('AC-1: generates 400/1600/2560 WebP derivatives, preserves EXIF orientation, strips all EXIF/GPS/XMP tags, and applies watermark to web/preview only', async () => {
    // Create a synthetic 2800x1800 landscape buffer with EXIF Orientation 6 (90 deg CW -> portrait 1800x2800)
    // and synthetic GPS + camera ExifIFD metadata.
    const jpegWithExif = await sharp({
      create: {
        width: 2800,
        height: 1800,
        channels: 3,
        background: { r: 30, g: 90, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .withMetadata({ orientation: 6 })
      .withExif({
        IFD0: { Make: 'OwnlightSynthCam', Model: 'ModelX' },
        IFD2: { DateTimeOriginal: '2026:06:15 14:30:00' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '52/1 31/1 12/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '13/1 24/1 18/1',
        },
      })
      .toBuffer();

    // Confirm input fixture indeed contains EXIF + orientation 6
    const inputMeta = await sharp(jpegWithExif).metadata();
    expect(inputMeta.orientation).toBe(6);
    expect(inputMeta.exif).toBeDefined();
    expect(jpegWithExif.includes(Buffer.from('OwnlightSynthCam'))).toBe(true);

    // 1. Process with watermark disabled
    const unwatermarked = await generateImageDerivatives(jpegWithExif, {
      watermark: { enabled: false },
    });

    // Oriented dimensions should reflect 90-degree rotation (1800 wide x 2800 tall)
    expect(unwatermarked.width).toBe(1800);
    expect(unwatermarked.height).toBe(2800);

    const thumbMeta = await sharp(unwatermarked.thumb).metadata();
    const webMeta = await sharp(unwatermarked.web).metadata();
    const previewMeta = await sharp(unwatermarked.preview).metadata();

    expect(thumbMeta.format).toBe('webp');
    expect(webMeta.format).toBe('webp');
    expect(previewMeta.format).toBe('webp');

    expect(thumbMeta.width).toBe(400);
    expect(webMeta.width).toBe(1600);
    // Oriented width is 1800 <= 2560 so withoutEnlargement keeps width at 1800
    expect(previewMeta.width).toBe(1800);
    expect(thumbMeta.height).toBeGreaterThan(thumbMeta.width);
    expect(webMeta.height).toBeGreaterThan(webMeta.width);

    // Zero EXIF, GPS, IPTC, or XMP metadata in any derivative
    for (const [label, buf] of [
      ['thumb', unwatermarked.thumb],
      ['web', unwatermarked.web],
      ['preview', unwatermarked.preview],
    ] as const) {
      const m = await sharp(buf).metadata();
      expect(m.exif, `${label} exif must be stripped`).toBeUndefined();
      expect(m.iptc, `${label} iptc must be stripped`).toBeUndefined();
      expect(m.xmp, `${label} xmp must be stripped`).toBeUndefined();
      expect(m.orientation, `${label} orientation must be normalized`).toBeUndefined();
      expect(buf.includes(Buffer.from('OwnlightSynthCam'))).toBe(false);
      expect(buf.includes(Buffer.from('Exif'))).toBe(false);
    }

    // 2. Process with watermark enabled
    const watermarked = await generateImageDerivatives(jpegWithExif, {
      watermark: {
        enabled: true,
        text: 'Studio Lichtblick',
        position: 'center',
        opacity: 45,
      },
    });

    // Thumb must NEVER be watermarked
    expect(watermarked.thumb.equals(unwatermarked.thumb)).toBe(true);

    // Web and preview MUST differ visually from unwatermarked versions
    expect(watermarked.web.equals(unwatermarked.web)).toBe(false);
    expect(watermarked.preview.equals(unwatermarked.preview)).toBe(false);

    // Confirm pixel-level difference on web derivative
    const rawUnwm = await sharp(unwatermarked.web).raw().toBuffer();
    const rawWm = await sharp(watermarked.web).raw().toBuffer();
    expect(rawWm.equals(rawUnwm)).toBe(false);

    // Watermarked outputs also have zero EXIF/GPS/XMP metadata
    const wmWebMeta = await sharp(watermarked.web).metadata();
    expect(wmWebMeta.exif).toBeUndefined();
    expect(wmWebMeta.xmp).toBeUndefined();
  });

  it('AC-1: processes PNG fixtures without upscaling small images (withoutEnlargement)', async () => {
    const smallPng = await sharp({
      create: {
        width: 320,
        height: 240,
        channels: 4,
        background: { r: 200, g: 100, b: 50, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const result = await generateImageDerivatives(smallPng, {
      watermark: { enabled: true, text: 'Test', position: 'bottom_right', opacity: 35 },
    });

    expect(result.width).toBe(320);
    expect(result.height).toBe(240);

    const thumbMeta = await sharp(result.thumb).metadata();
    const webMeta = await sharp(result.web).metadata();
    const previewMeta = await sharp(result.preview).metadata();
    expect(thumbMeta.width).toBe(320);
    expect(webMeta.width).toBe(320);
    expect(previewMeta.width).toBe(320);
  });

  it('AC-1: rejects SVG, HTML, XML, EXE polyglots, and empty buffers via magic-byte sniffing before sharp', async () => {
    const badPayloads = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('  <!DOCTYPE html><html><body>xss</body></html>'),
      Buffer.from('<?xml version="1.0"?><svg></svg>'),
      Buffer.from('MZ\x90\x00\x03\x00\x00\x00'),
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(0),
    ];

    for (const payload of badPayloads) {
      expect(detectGalleryImageMimeType(payload)).toBeNull();
      await expect(generateImageDerivatives(payload)).rejects.toThrow(UnsupportedGalleryMediaError);
    }
  });

  it('AC-1: rejects oversized pixel-bomb inputs exceeding limitInputPixels (100_000_000)', async () => {
    // 15000 x 15000 = 225,000,000 pixels > 100,000,000
    const pixelBombPng = await buildCraftedPngWithDimensions(15_000, 15_000);
    expect(detectGalleryImageMimeType(pixelBombPng)).toBe('image/png');
    await expect(generateImageDerivatives(pixelBombPng)).rejects.toThrow(
      GalleryImagePixelLimitError,
    );

    // Also rejects corrupt/truncated image payloads gracefully
    const corruptJpg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);
    await expect(generateImageDerivatives(corruptJpg)).rejects.toThrow(
      GalleryDerivativeProcessingError,
    );
  });

  it('AC-2: escapes XML/XSS special characters, strips control chars, caps length, and composites center, bottom_right, and tiled watermarks cleanly', async () => {
    const dangerousText = '\u0000\u0007  <script>&"test\'</script>  ';
    const sanitized = sanitizeWatermarkText(dangerousText);
    expect(sanitized).toBe('<script>&"test\'</script>');

    const escaped = escapeXmlEntities(sanitized);
    expect(escaped).toBe('&lt;script&gt;&amp;&quot;test&apos;&lt;/script&gt;');
    expect(escaped).not.toContain('<script>');

    // Caps length at 120 characters
    const overlong = 'A'.repeat(180);
    expect(sanitizeWatermarkText(overlong)).toHaveLength(120);

    const basePng = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 3,
        background: { r: 120, g: 120, b: 120 },
      },
    })
      .png()
      .toBuffer();

    for (const position of ['center', 'bottom_right', 'tiled'] as const) {
      const svg = buildWatermarkSvg({
        width: 800,
        height: 600,
        text: dangerousText,
        position,
        opacity: 50,
      });
      expect(svg).not.toBeNull();
      const svgStr = svg ? svg.toString('utf8') : '';
      expect(svgStr).toContain('&lt;script&gt;&amp;&quot;test&apos;&lt;/script&gt;');
      expect(svgStr).not.toContain('<script>');

      const result = await generateImageDerivatives(basePng, {
        watermark: {
          enabled: true,
          text: dangerousText,
          position,
          opacity: 50,
        },
      });
      const webMeta = await sharp(result.web).metadata();
      expect(webMeta.format).toBe('webp');
      expect(webMeta.width).toBe(800);
    }

    // Blank watermark text produces null SVG and succeeds gracefully without crashing
    expect(
      buildWatermarkSvg({
        width: 800,
        height: 600,
        text: '   \u0000\u0001  ',
        position: 'center',
        opacity: Number.NaN,
      }),
    ).toBeNull();

    // Watermark enabled with whitespace-only text still generates clean unwatermarked WebP derivatives
    const blankWmResult = await generateImageDerivatives(basePng, {
      watermark: { enabled: true, text: '   ', position: 'center', opacity: Number.NaN },
      limitInputPixels: 50_000_000,
    });
    expect(detectGalleryImageMimeType(blankWmResult.web)).toBe('image/webp');

    // Invalid opacity defaults safely when building SVG
    const defaultOpacitySvg = buildWatermarkSvg({
      width: 400,
      height: 300,
      text: 'Studio',
      position: 'center',
      opacity: Number.NaN,
    });
    expect(defaultOpacitySvg?.toString('utf8')).toContain('fill-opacity="0.35"');

    // Calling extractVideoPosterWithFfmpeg with default execFileFn rejects cleanly when ffmpeg binary is missing or input missing
    process.env.GALLERY_ENABLE_FFMPEG = 'true';
    await expect(extractVideoPosterWithFfmpeg('/nonexistent/video.mp4')).rejects.toThrow();
  });

  it('AC-1 / AC-4: detects valid MP4/WebM headers, rejects invalid video headers, and keeps ffmpeg disabled by default', async () => {
    const validMp4 = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
    ]);
    const validWebm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
    const invalidVideo = Buffer.from('<svg></svg>');

    expect(detectGalleryVideoMimeType(validMp4)).toBe('video/mp4');
    expect(detectGalleryVideoMimeType(validWebm)).toBe('video/webm');
    expect(detectGalleryVideoMimeType(invalidVideo)).toBeNull();

    expect(isGalleryFfmpegEnabled()).toBe(false);
    await expect(extractVideoPosterWithFfmpeg('/tmp/video.mp4')).rejects.toThrow(
      GalleryDerivativeProcessingError,
    );

    process.env.GALLERY_ENABLE_FFMPEG = 'true';
    expect(isGalleryFfmpegEnabled()).toBe(true);

    await expect(extractVideoPosterWithFfmpeg('/tmp/bad\0path.mp4')).rejects.toThrow(
      GalleryDerivativeProcessingError,
    );

    const framePng = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 10, g: 50, b: 90 } },
    })
      .png()
      .toBuffer();

    const execMock = vi.fn().mockResolvedValueOnce(Buffer.alloc(0)).mockResolvedValueOnce(framePng);

    const posterRes = await extractVideoPosterWithFfmpeg('/tmp/short-clip.mp4', {
      execFileFn: execMock,
    });
    expect(execMock).toHaveBeenCalledTimes(2);
    expect(execMock.mock.calls[0]?.[0]).toBe('ffmpeg');
    expect(execMock.mock.calls[0]?.[2]).toMatchObject({ shell: false });
    expect(posterRes.width).toBe(320);
    expect(posterRes.height).toBe(180);
    expect(detectGalleryImageMimeType(posterRes.poster)).toBe('image/webp');

    const badOutMock = vi.fn().mockResolvedValueOnce(Buffer.from('<svg></svg>'));
    await expect(
      extractVideoPosterWithFfmpeg('/tmp/corrupt.mp4', { execFileFn: badOutMock }),
    ).rejects.toThrow(GalleryDerivativeProcessingError);
  });
});
