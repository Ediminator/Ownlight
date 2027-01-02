import { z } from 'zod';
import {
  GALLERY_ASSET_MIME_TYPES,
  type GalleryAssetMimeType,
  type GalleryMediaType,
} from '@/server/db/schema/galleries';

export const GALLERY_UPLOAD_CHUNK_SIZE_BYTES = 5_242_880; // 5 MiB
export const GALLERY_UPLOAD_MIN_CHUNK_SIZE_BYTES = 16; // Ensures chunk 0 contains magic bytes
export const MAX_GALLERY_UPLOAD_CHUNKS = 10_000;
export const GALLERY_UPLOAD_MAX_FILENAME_LENGTH = 255;
export const GALLERY_UPLOAD_SESSION_TTL_HOURS = 24;
export const GALLERY_POSTER_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB

export const GALLERY_UPLOAD_ALLOWED_MIME_TYPES = GALLERY_ASSET_MIME_TYPES;
export type GalleryUploadAllowedMimeType = GalleryAssetMimeType;

const MIME_TO_CANONICAL_EXT = new Map<
  GalleryAssetMimeType,
  '.jpg' | '.png' | '.webp' | '.mp4' | '.webm'
>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
]);

const MIME_TO_ALLOWED_EXTS = new Map<GalleryAssetMimeType, readonly string[]>([
  ['image/jpeg', ['.jpg', '.jpeg']],
  ['image/png', ['.png']],
  ['image/webp', ['.webp']],
  ['video/mp4', ['.mp4']],
  ['video/webm', ['.webm']],
]);

export const galleryUuidSchema = z.string().uuid();

export const chunkIndexSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, 'Chunk index must be a non-negative integer')
  .transform((val) => Number(val))
  .refine(
    (val) => Number.isSafeInteger(val) && val >= 0 && val < MAX_GALLERY_UPLOAD_CHUNKS,
    'Chunk index out of allowed bounds',
  );

export const chunkSha256Schema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, 'X-Chunk-Sha256 must be a 64-character hex digest')
  .transform((val) => val.toLowerCase());

export const initGalleryUploadSchema = z
  .object({
    originalFilename: z.string().trim().min(1).max(512),
    declaredMimeType: z.enum(GALLERY_UPLOAD_ALLOWED_MIME_TYPES),
    totalBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    collectionId: z.string().uuid().optional().nullable(),
    durationSeconds: z.number().int().min(0).max(86_400).optional().nullable(),
    chunkSizeBytes: z
      .number()
      .int()
      .min(GALLERY_UPLOAD_MIN_CHUNK_SIZE_BYTES)
      .max(GALLERY_UPLOAD_CHUNK_SIZE_BYTES)
      .optional(),
  })
  .strict();

export type InitGalleryUploadInput = z.infer<typeof initGalleryUploadSchema>;

export const completeGalleryUploadSchema = z
  .object({
    width: z.number().int().min(1).max(100_000).optional().nullable(),
    height: z.number().int().min(1).max(100_000).optional().nullable(),
    durationSeconds: z.number().int().min(0).max(86_400).optional().nullable(),
    posterBase64: z.string().trim().min(1).max(16_000_000).optional().nullable(),
  })
  .strict();

export type CompleteGalleryUploadInput = z.infer<typeof completeGalleryUploadSchema>;

const FORBIDDEN_FILENAME_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

/**
 * Extracts a safe display basename from an untrusted client filename, stripping
 * directory prefixes, traversal sequences, control characters, and unsafe punctuation.
 * Never used in storage keys.
 */
export function sanitizeGalleryOriginalFilename(rawFilename: string): string {
  const normalizedSlashes = rawFilename.replaceAll('\\', '/');
  const slashSegments = normalizedSlashes.split('/').filter((s) => s.length > 0);
  const baseSegment = slashSegments.at(-1) ?? '';

  let cleaned = Array.from(baseSegment)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 0x20 || code === 0x7f) {
        return '';
      }
      return FORBIDDEN_FILENAME_CHARS.has(ch) ? '_' : ch;
    })
    .join('')
    .trim();

  while (cleaned.includes('..')) {
    cleaned = cleaned.replaceAll('..', '');
  }

  while (cleaned.startsWith('.')) {
    cleaned = cleaned.slice(1);
  }

  cleaned = cleaned.trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Filename is empty or invalid after sanitization');
  }

  if (cleaned.length > GALLERY_UPLOAD_MAX_FILENAME_LENGTH) {
    const dotIdx = cleaned.lastIndexOf('.');
    if (dotIdx > 0 && cleaned.length - dotIdx <= 12) {
      const ext = cleaned.slice(dotIdx);
      const stemMax = GALLERY_UPLOAD_MAX_FILENAME_LENGTH - ext.length;
      cleaned = `${cleaned.slice(0, stemMax)}${ext}`;
    } else {
      cleaned = cleaned.slice(0, GALLERY_UPLOAD_MAX_FILENAME_LENGTH);
    }
  }

  return cleaned;
}

/**
 * Verifies the sanitized filename extension matches the declared media MIME type.
 */
export function isExtensionConsistentWithMimeType(
  sanitizedFilename: string,
  mimeType: GalleryAssetMimeType,
): boolean {
  const dotIdx = sanitizedFilename.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === sanitizedFilename.length - 1) {
    return false;
  }
  const ext = sanitizedFilename.slice(dotIdx).toLowerCase();
  const allowed = MIME_TO_ALLOWED_EXTS.get(mimeType);
  return allowed ? allowed.includes(ext) : false;
}

/**
 * Maps a validated gallery asset MIME type to its canonical storage extension.
 */
export function getCanonicalExtensionForMimeType(
  mimeType: GalleryAssetMimeType,
): '.jpg' | '.png' | '.webp' | '.mp4' | '.webm' {
  const ext = MIME_TO_CANONICAL_EXT.get(mimeType);
  if (!ext) {
    throw new Error('Unsupported gallery asset MIME type');
  }
  return ext;
}

/**
 * Maps a validated gallery asset MIME type to `'image'` or `'video'`.
 */
export function getMediaTypeForMimeType(mimeType: GalleryAssetMimeType): GalleryMediaType {
  return mimeType.startsWith('video/') ? 'video' : 'image';
}
