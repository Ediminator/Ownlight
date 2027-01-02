import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EnvValidationError, env, resetEnvCache, validateServerEnv } from '@/env';
import {
  GALLERY_POSTER_MAX_BYTES,
  GALLERY_UPLOAD_CHUNK_SIZE_BYTES,
  GALLERY_UPLOAD_MAX_FILENAME_LENGTH,
  MAX_GALLERY_UPLOAD_CHUNKS,
  chunkIndexSchema,
  chunkSha256Schema,
  completeGalleryUploadSchema,
  getCanonicalExtensionForMimeType,
  getMediaTypeForMimeType,
  initGalleryUploadSchema,
  isExtensionConsistentWithMimeType,
  sanitizeGalleryOriginalFilename,
} from '@/server/galleries/upload-schema';

describe('TASK-0120 AC-3: Gallery Upload Schemas & GALLERY_STORAGE_QUOTA_BYTES Env Validation', () => {
  const originalEnv = { ...process.env };

  const baseValidEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    AUTH_URL: 'http://localhost:3000',
    AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
    DATABASE_URL: 'postgres://ownlight_app:password@127.0.0.1:5432/ownlight_dev',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1025',
    SMTP_FROM: 'noreply@example.com',
    STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
    STORAGE_PORT: '9000',
    STORAGE_REGION: 'us-east-1',
    STORAGE_ACCESS_KEY: 'valid_access_key_123',
    STORAGE_SECRET_KEY: '8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b',
    STORAGE_BUCKET_UPLOADS: 'ownlight-uploads',
    STORAGE_USE_SSL: 'false',
  };

  beforeEach(() => {
    resetEnvCache();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('AC-3: validates optional GALLERY_STORAGE_QUOTA_BYTES as positive integer (default undefined = unlimited)', async () => {
    const unsetEnv = validateServerEnv(baseValidEnv);
    expect(unsetEnv.GALLERY_STORAGE_QUOTA_BYTES).toBeUndefined();

    const blankEnv = validateServerEnv({
      ...baseValidEnv,
      GALLERY_STORAGE_QUOTA_BYTES: '   ',
    });
    expect(blankEnv.GALLERY_STORAGE_QUOTA_BYTES).toBeUndefined();

    const setEnv = validateServerEnv({
      ...baseValidEnv,
      GALLERY_STORAGE_QUOTA_BYTES: '10737418240',
    });
    expect(setEnv.GALLERY_STORAGE_QUOTA_BYTES).toBe(10_737_418_240);

    for (const invalidVal of ['0', '-500', '1048576.5', 'not-a-number']) {
      expect(() =>
        validateServerEnv({
          ...baseValidEnv,
          GALLERY_STORAGE_QUOTA_BYTES: invalidVal,
        }),
      ).toThrow(EnvValidationError);
    }

    process.env.SKIP_ENV_VALIDATION = 'true';
    delete process.env.GALLERY_STORAGE_QUOTA_BYTES;
    expect(env.GALLERY_STORAGE_QUOTA_BYTES).toBeUndefined();

    process.env.GALLERY_STORAGE_QUOTA_BYTES = '536870912';
    expect(env.GALLERY_STORAGE_QUOTA_BYTES).toBe(536_870_912);

    process.env.GALLERY_STORAGE_QUOTA_BYTES = '-10';
    expect(env.GALLERY_STORAGE_QUOTA_BYTES).toBeUndefined();

    const rootDir = path.resolve(import.meta.dirname, '../..');
    const envExample = await fs.readFile(path.resolve(rootDir, '.env.example'), 'utf8');
    expect(envExample).toContain('GALLERY_STORAGE_QUOTA_BYTES=');
  });

  it('AC-3: initGalleryUploadSchema enforces .strict() and rejects unknown fields, unsupported MIME types, and invalid bounds', () => {
    expect(GALLERY_UPLOAD_CHUNK_SIZE_BYTES).toBe(5_242_880);
    expect(GALLERY_POSTER_MAX_BYTES).toBe(10_485_760);
    expect(MAX_GALLERY_UPLOAD_CHUNKS).toBe(10_000);

    const valid = initGalleryUploadSchema.safeParse({
      originalFilename: 'ceremony-01.jpg',
      declaredMimeType: 'image/jpeg',
      totalBytes: 2_048,
      collectionId: '01930000-0000-7000-8000-000000000001',
    });
    expect(valid.success).toBe(true);

    // Unknown property rejected (.strict())
    expect(
      initGalleryUploadSchema.safeParse({
        originalFilename: 'ceremony-01.jpg',
        declaredMimeType: 'image/jpeg',
        totalBytes: 2_048,
        extraField: 'injected',
      }).success,
    ).toBe(false);

    // Unsupported MIME types (SVG, HTML, PDF, EXE) rejected
    for (const badMime of [
      'image/svg+xml',
      'text/html',
      'application/pdf',
      'application/x-msdownload',
    ]) {
      expect(
        initGalleryUploadSchema.safeParse({
          originalFilename: 'evil.svg',
          declaredMimeType: badMime,
          totalBytes: 512,
        }).success,
      ).toBe(false);
    }

    // Zero or negative totalBytes rejected
    expect(
      initGalleryUploadSchema.safeParse({
        originalFilename: 'photo.jpg',
        declaredMimeType: 'image/jpeg',
        totalBytes: 0,
      }).success,
    ).toBe(false);

    // chunkSizeBytes > 5 MiB rejected
    expect(
      initGalleryUploadSchema.safeParse({
        originalFilename: 'photo.jpg',
        declaredMimeType: 'image/jpeg',
        totalBytes: 10_000_000,
        chunkSizeBytes: GALLERY_UPLOAD_CHUNK_SIZE_BYTES + 1,
      }).success,
    ).toBe(false);
  });

  it('AC-3: sanitizes path traversal in originalFilename and verifies extension-to-MIME consistency', () => {
    expect(sanitizeGalleryOriginalFilename('../../etc/passwd.jpg')).toBe('passwd.jpg');
    expect(sanitizeGalleryOriginalFilename('C:\\fakepath\\..\\wedding<01>.MP4')).toBe(
      'wedding_01_.MP4',
    );
    expect(sanitizeGalleryOriginalFilename('...\0../evil.webp')).toBe('evil.webp');
    expect(() => sanitizeGalleryOriginalFilename('..')).toThrow();
    expect(() => sanitizeGalleryOriginalFilename('   ')).toThrow();

    expect(isExtensionConsistentWithMimeType('photo.JPG', 'image/jpeg')).toBe(true);
    expect(isExtensionConsistentWithMimeType('photo.jpeg', 'image/jpeg')).toBe(true);
    expect(isExtensionConsistentWithMimeType('photo.png', 'image/png')).toBe(true);
    expect(isExtensionConsistentWithMimeType('photo.webp', 'image/webp')).toBe(true);
    expect(isExtensionConsistentWithMimeType('clip.mp4', 'video/mp4')).toBe(true);
    expect(isExtensionConsistentWithMimeType('clip.webm', 'video/webm')).toBe(true);

    // Mismatched or dangerous extensions rejected
    expect(isExtensionConsistentWithMimeType('masquerade.svg', 'image/jpeg')).toBe(false);
    expect(isExtensionConsistentWithMimeType('masquerade.html', 'image/png')).toBe(false);
    expect(isExtensionConsistentWithMimeType('wrong.png', 'image/jpeg')).toBe(false);
    expect(isExtensionConsistentWithMimeType('noext', 'image/jpeg')).toBe(false);

    // Filename truncation preserves short extensions and caps at 255 chars
    const longWithExt = `${'a'.repeat(300)}.jpg`;
    const truncatedWithExt = sanitizeGalleryOriginalFilename(longWithExt);
    expect(truncatedWithExt.length).toBe(GALLERY_UPLOAD_MAX_FILENAME_LENGTH);
    expect(truncatedWithExt.endsWith('.jpg')).toBe(true);

    const longWithoutShortExt = `${'b'.repeat(300)}.veryLongExtension`;
    const truncatedNoExt = sanitizeGalleryOriginalFilename(longWithoutShortExt);
    expect(truncatedNoExt.length).toBe(GALLERY_UPLOAD_MAX_FILENAME_LENGTH);

    // Canonical extension and media type helpers
    expect(getCanonicalExtensionForMimeType('image/jpeg')).toBe('.jpg');
    expect(getCanonicalExtensionForMimeType('video/mp4')).toBe('.mp4');
    expect(getMediaTypeForMimeType('image/webp')).toBe('image');
    expect(getMediaTypeForMimeType('video/webm')).toBe('video');
    expect(() => getCanonicalExtensionForMimeType('image/svg+xml' as never)).toThrow();
  });

  it('AC-3: validates chunkIndexSchema, chunkSha256Schema, and strict completeGalleryUploadSchema', () => {
    expect(chunkIndexSchema.safeParse('0').success).toBe(true);
    expect(chunkIndexSchema.safeParse('42').success).toBe(true);
    expect(chunkIndexSchema.safeParse('-1').success).toBe(false);
    expect(chunkIndexSchema.safeParse('1.5').success).toBe(false);
    expect(chunkIndexSchema.safeParse('01').success).toBe(false);
    expect(chunkIndexSchema.safeParse(String(MAX_GALLERY_UPLOAD_CHUNKS)).success).toBe(false);

    expect(chunkSha256Schema.safeParse('a'.repeat(64)).success).toBe(true);
    expect(chunkSha256Schema.safeParse('A'.repeat(64)).success).toBe(true);
    expect(chunkSha256Schema.safeParse('g'.repeat(64)).success).toBe(false);
    expect(chunkSha256Schema.safeParse('a'.repeat(63)).success).toBe(false);

    expect(
      completeGalleryUploadSchema.safeParse({
        width: 1920,
        height: 1080,
        durationSeconds: 30,
      }).success,
    ).toBe(true);
    expect(completeGalleryUploadSchema.safeParse({}).success).toBe(true);
    expect(completeGalleryUploadSchema.safeParse({ unknownKey: 1 }).success).toBe(false);
  });
});
