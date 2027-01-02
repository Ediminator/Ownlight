import 'server-only';
import { execFile } from 'node:child_process';
import sharp from 'sharp';
import type { GalleryWatermarkPosition } from '@/server/db/schema/galleries';

// Enforce Synology NAS memory safety: disable libvips operation cache and bound thread concurrency.
sharp.cache(false);
sharp.concurrency(1);

export const GALLERY_THUMB_MAX_WIDTH = 400;
export const GALLERY_WEB_MAX_WIDTH = 1600;
export const GALLERY_PREVIEW_MAX_WIDTH = 2560;
export const GALLERY_SHARP_MAX_INPUT_PIXELS = 100_000_000;
export const GALLERY_WATERMARK_MAX_LENGTH = 120;
export const GALLERY_WATERMARK_MIN_OPACITY = 10;
export const GALLERY_WATERMARK_MAX_OPACITY = 90;
export const GALLERY_WATERMARK_DEFAULT_OPACITY = 35;
export const GALLERY_FFMPEG_DEFAULT_TIMEOUT_MS = 30_000;
const FFMPEG_MAX_OUTPUT_BYTES = 20 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBM_EBML_SIGNATURE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

export type GalleryDetectedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type GalleryDetectedVideoMimeType = 'video/mp4' | 'video/webm';

export interface GalleryWatermarkConfig {
  enabled: boolean;
  text?: string | null;
  position?: GalleryWatermarkPosition;
  opacity?: number;
}

export interface GenerateImageDerivativesOptions {
  watermark?: GalleryWatermarkConfig;
  limitInputPixels?: number;
}

export interface GeneratedImageDerivatives {
  mimeType: GalleryDetectedImageMimeType;
  width: number;
  height: number;
  thumb: Buffer;
  web: Buffer;
  preview: Buffer;
}

export interface VideoPosterResult {
  poster: Buffer;
  width: number;
  height: number;
}

export type FfmpegExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    shell: false;
    timeout: number;
    maxBuffer: number;
    encoding: 'buffer';
  },
) => Promise<Buffer>;

export interface ExtractVideoPosterOptions {
  timeoutMs?: number;
  execFileFn?: FfmpegExecFileFn;
}

export class GalleryDerivativeError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code = 'GALLERY_DERIVATIVE_ERROR', statusCode = 500) {
    super(message);
    this.name = 'GalleryDerivativeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class UnsupportedGalleryMediaError extends GalleryDerivativeError {
  constructor(
    message = 'Unsupported gallery media payload: expected valid JPEG, PNG, WebP, MP4, or WebM magic bytes',
  ) {
    super(message, 'UNSUPPORTED_GALLERY_MEDIA', 415);
    this.name = 'UnsupportedGalleryMediaError';
  }
}

export class GalleryImagePixelLimitError extends GalleryDerivativeError {
  constructor(message = 'Image dimensions exceed maximum permitted pixel limit') {
    super(message, 'GALLERY_IMAGE_PIXEL_LIMIT', 400);
    this.name = 'GalleryImagePixelLimitError';
  }
}

export class GalleryDerivativeProcessingError extends GalleryDerivativeError {
  constructor(message = 'Failed to process gallery media derivative') {
    super(message, 'GALLERY_DERIVATIVE_PROCESSING_ERROR', 500);
    this.name = 'GalleryDerivativeProcessingError';
  }
}

/**
 * Inspects leading magic bytes strictly (ignoring filenames and declared MIME types).
 * Rejects SVG, HTML, XML, PDF, executables, and unrecognized payloads before invoking sharp.
 */
export function detectGalleryImageMimeType(
  buffer: Uint8Array | Buffer,
): GalleryDetectedImageMimeType | null {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  if (
    buf.byteLength >= 3 &&
    buf.readUInt8(0) === 0xff &&
    buf.readUInt8(1) === 0xd8 &&
    buf.readUInt8(2) === 0xff
  ) {
    return 'image/jpeg';
  }

  if (buf.byteLength >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }

  if (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Inspects leading magic bytes for supported video containers (MP4 `ftyp` box or WebM EBML).
 */
export function detectGalleryVideoMimeType(
  buffer: Uint8Array | Buffer,
): GalleryDetectedVideoMimeType | null {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  if (buf.byteLength >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = buf.readUInt32BE(0);
    if (boxSize >= 8 || boxSize === 0 || boxSize === 1) {
      return 'video/mp4';
    }
  }

  if (buf.byteLength >= 4 && buf.subarray(0, 4).equals(WEBM_EBML_SIGNATURE)) {
    return 'video/webm';
  }

  return null;
}

/**
 * Strips ASCII control characters, trims whitespace, and enforces the 120-character cap.
 */
export function sanitizeWatermarkText(raw: string): string {
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim();

  return cleaned.slice(0, GALLERY_WATERMARK_MAX_LENGTH);
}

/**
 * Escapes all 5 XML 1.0 predefined entities before embedding plain text in SVG.
 */
export function escapeXmlEntities(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function clampWatermarkOpacity(opacity?: number): number {
  if (typeof opacity !== 'number' || !Number.isFinite(opacity)) {
    return GALLERY_WATERMARK_DEFAULT_OPACITY;
  }
  return Math.min(
    GALLERY_WATERMARK_MAX_OPACITY,
    Math.max(GALLERY_WATERMARK_MIN_OPACITY, Math.round(opacity)),
  );
}

export interface BuildWatermarkSvgInput {
  width: number;
  height: number;
  text: string;
  position: GalleryWatermarkPosition;
  opacity: number;
}

/**
 * Builds an XML-escaped SVG overlay buffer sized strictly to (width x height)
 * for server-side rendering inside `sharp.composite()`. Never served to browsers.
 */
export function buildWatermarkSvg(input: BuildWatermarkSvgInput): Buffer | null {
  const safeText = sanitizeWatermarkText(input.text);
  if (!safeText) {
    return null;
  }

  const width = Math.max(1, Math.floor(input.width));
  const height = Math.max(1, Math.floor(input.height));
  const opacityFraction = (clampWatermarkOpacity(input.opacity) / 100).toFixed(2);
  const escaped = escapeXmlEntities(safeText);

  if (input.position === 'bottom_right') {
    const fontSize = Math.max(12, Math.min(44, Math.round(width * 0.028)));
    const margin = Math.max(8, Math.round(fontSize * 0.8));
    const textX = Math.max(1, width - margin);
    const textY = Math.max(fontSize, height - margin);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}"><text x="${String(textX)}" y="${String(textY)}" text-anchor="end" font-family="sans-serif" font-size="${String(fontSize)}" font-weight="600" fill="#ffffff" fill-opacity="${opacityFraction}" stroke="#000000" stroke-opacity="${opacityFraction}" stroke-width="1">${escaped}</text></svg>`;
    return Buffer.from(svg, 'utf8');
  }

  if (input.position === 'tiled') {
    const fontSize = Math.max(14, Math.min(36, Math.round(width * 0.03)));
    const tileWidth = Math.max(
      180,
      Math.min(420, Math.round(safeText.length * fontSize * 0.75 + 60)),
    );
    const tileHeight = Math.max(120, Math.round(fontSize * 4));
    const halfX = Math.round(tileWidth / 2);
    const halfY = Math.round(tileHeight / 2);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}"><defs><pattern id="wm" width="${String(tileWidth)}" height="${String(tileHeight)}" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)"><text x="${String(halfX)}" y="${String(halfY)}" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="${String(fontSize)}" font-weight="600" fill="#ffffff" fill-opacity="${opacityFraction}" stroke="#000000" stroke-opacity="${opacityFraction}" stroke-width="0.75">${escaped}</text></pattern></defs><rect width="${String(width)}" height="${String(height)}" fill="url(#wm)"/></svg>`;
    return Buffer.from(svg, 'utf8');
  }

  // 'center' (default)
  const fontSize = Math.max(14, Math.min(64, Math.round(width * 0.045)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}"><text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="${String(fontSize)}" font-weight="600" fill="#ffffff" fill-opacity="${opacityFraction}" stroke="#000000" stroke-opacity="${opacityFraction}" stroke-width="1">${escaped}</text></svg>`;
  return Buffer.from(svg, 'utf8');
}

type SharpInputOptions = NonNullable<Parameters<typeof sharp>[1]>;

async function renderWebpVariant(
  input: Buffer,
  sharpOptions: SharpInputOptions,
  maxWidth: number,
  quality: number,
  watermark?: GalleryWatermarkConfig,
): Promise<Buffer> {
  if (
    !watermark?.enabled ||
    !watermark.text ||
    sanitizeWatermarkText(watermark.text).length === 0
  ) {
    return sharp(input, sharpOptions)
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
  }

  const { data: rawBuffer, info } = await sharp(input, sharpOptions)
    .rotate()
    .resize({ width: maxWidth, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const svgOverlay = buildWatermarkSvg({
    width: info.width,
    height: info.height,
    text: watermark.text,
    position: watermark.position ?? 'center',
    opacity: clampWatermarkOpacity(watermark.opacity),
  });

  const pipeline = sharp(rawBuffer, {
    raw: {
      width: info.width,
      height: info.height,
      channels: info.channels,
    },
  });

  if (svgOverlay) {
    pipeline.composite([{ input: svgOverlay, top: 0, left: 0 }]);
  }

  return pipeline.webp({ quality }).toBuffer();
}

/**
 * Generates EXIF/GPS/XMP-stripped WebP derivatives (`thumb` 400px, `web` 1600px, `preview` 2560px)
 * with baked-in EXIF orientation and optional server-side SVG watermark compositing on `web`/`preview`.
 */
export async function generateImageDerivatives(
  input: Buffer,
  options: GenerateImageDerivativesOptions = {},
): Promise<GeneratedImageDerivatives> {
  const mimeType = detectGalleryImageMimeType(input);
  if (!mimeType) {
    throw new UnsupportedGalleryMediaError();
  }

  const limitInputPixels = Math.min(
    GALLERY_SHARP_MAX_INPUT_PIXELS,
    Math.max(1, options.limitInputPixels ?? GALLERY_SHARP_MAX_INPUT_PIXELS),
  );

  const sharpOptions: SharpInputOptions = {
    failOn: 'error',
    limitInputPixels,
    animated: false,
  };

  try {
    const metadata = await sharp(input, sharpOptions).metadata();
    const rawWidth = metadata.width;
    const rawHeight = metadata.height;

    if (!rawWidth || !rawHeight || rawWidth <= 0 || rawHeight <= 0) {
      throw new GalleryDerivativeProcessingError('Image header is missing valid dimensions');
    }

    if (rawWidth * rawHeight > limitInputPixels) {
      throw new GalleryImagePixelLimitError();
    }

    const swapAxes =
      metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8;
    const width = swapAxes ? rawHeight : rawWidth;
    const height = swapAxes ? rawWidth : rawHeight;

    const thumb = await renderWebpVariant(input, sharpOptions, GALLERY_THUMB_MAX_WIDTH, 80);
    const web = await renderWebpVariant(
      input,
      sharpOptions,
      GALLERY_WEB_MAX_WIDTH,
      84,
      options.watermark,
    );
    const preview = await renderWebpVariant(
      input,
      sharpOptions,
      GALLERY_PREVIEW_MAX_WIDTH,
      86,
      options.watermark,
    );

    return {
      mimeType,
      width,
      height,
      thumb,
      web,
      preview,
    };
  } catch (err) {
    if (err instanceof GalleryDerivativeError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : '';
    if (/pixel limit/i.test(msg)) {
      throw new GalleryImagePixelLimitError();
    }
    throw new GalleryDerivativeProcessingError('Failed to decode or encode image derivatives');
  }
}

/**
 * Checks whether optional FFmpeg poster extraction is enabled (`GALLERY_ENABLE_FFMPEG=true`).
 */
export function isGalleryFfmpegEnabled(): boolean {
  return process.env.GALLERY_ENABLE_FFMPEG === 'true';
}

function defaultExecFileBuffer(
  file: string,
  args: readonly string[],
  options: {
    shell: false;
    timeout: number;
    maxBuffer: number;
    encoding: 'buffer';
  },
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    execFile(file, [...args], options, (err, stdout) => {
      if (err) {
        reject(err instanceof Error ? err : new Error('FFmpeg execution failed'));
        return;
      }
      resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
    });
  });
}

/**
 * Extracts a single poster frame from a local temporary video file using `ffmpeg` via `execFile`
 * (zero shell interpolation, strict timeout), then strips metadata and encodes to WebP via `sharp`.
 * Strictly gated on `GALLERY_ENABLE_FFMPEG=true`.
 */
export async function extractVideoPosterWithFfmpeg(
  videoFilePath: string,
  options: ExtractVideoPosterOptions = {},
): Promise<VideoPosterResult> {
  if (!isGalleryFfmpegEnabled()) {
    throw new GalleryDerivativeProcessingError('FFmpeg poster extraction is disabled');
  }
  if (!videoFilePath || videoFilePath.includes('\0')) {
    throw new GalleryDerivativeProcessingError('Invalid video file path for poster extraction');
  }

  const timeoutMs = options.timeoutMs ?? GALLERY_FFMPEG_DEFAULT_TIMEOUT_MS;
  const runExecFile = options.execFileFn ?? defaultExecFileBuffer;
  const execOpts = {
    shell: false as const,
    timeout: timeoutMs,
    maxBuffer: FFMPEG_MAX_OUTPUT_BYTES,
    encoding: 'buffer' as const,
  };

  let frameBuffer = await runExecFile(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '00:00:01',
      '-i',
      videoFilePath,
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      'pipe:1',
    ],
    execOpts,
  );

  if (frameBuffer.byteLength === 0) {
    frameBuffer = await runExecFile(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        '00:00:00',
        '-i',
        videoFilePath,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      execOpts,
    );
  }

  if (!detectGalleryImageMimeType(frameBuffer)) {
    throw new GalleryDerivativeProcessingError('FFmpeg did not emit a valid poster image frame');
  }

  const { data: poster, info } = await sharp(frameBuffer, {
    failOn: 'error',
    limitInputPixels: GALLERY_SHARP_MAX_INPUT_PIXELS,
    animated: false,
  })
    .rotate()
    .resize({ width: GALLERY_WEB_MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });

  return {
    poster,
    width: info.width,
    height: info.height,
  };
}
