import 'server-only';
import {
  DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS,
  InvalidStorageKeyError,
  StorageValidationError,
  createLocalStorageDriver,
  createS3StorageDriver,
  validateStorageKey,
  validateStoragePrefix,
  type StorageDriverPolicy,
  type StorageDriverV2,
} from '@/server/storage/driver';

export const GALLERY_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;
export const GALLERY_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm'] as const;
export const GALLERY_ALLOWED_EXTENSIONS = [
  ...GALLERY_IMAGE_EXTENSIONS,
  ...GALLERY_VIDEO_EXTENSIONS,
] as const;

export type GalleryAllowedExtension = (typeof GALLERY_ALLOWED_EXTENSIONS)[number];

export const DEFAULT_GALLERY_MAX_IMAGE_BYTES = 104_857_600; // 100 MiB
export const DEFAULT_GALLERY_MAX_VIDEO_BYTES = 2_147_483_648; // 2 GiB
export const MIN_GALLERY_MAX_BYTES = 1_048_576; // 1 MiB
export const MAX_GALLERY_IMAGE_BYTES_CAP = 524_288_000; // 500 MiB
export const MAX_GALLERY_VIDEO_BYTES_CAP = 10_737_418_240; // 10 GiB

export const GALLERY_STORAGE_DIR_ENV_KEYS = ['GALLERY_STORAGE_DIR', 'STORAGE_LOCAL_DIR'] as const;

const SAFE_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const GALLERY_ASSET_VARIANTS = ['orig', 'thumb', 'web', 'preview', 'poster'] as const;
export type GalleryStorageVariant = (typeof GALLERY_ASSET_VARIANTS)[number];

export const GALLERY_STORAGE_POLICY: StorageDriverPolicy = {
  allowedPrefix: 'galleries/',
  allowedExtensions: GALLERY_ALLOWED_EXTENSIONS,
  minSegments: 3,
  maxSegments: 6,
  maxByteSize: DEFAULT_GALLERY_MAX_VIDEO_BYTES,
  streamTimeoutMs: DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS,
  storageDirEnvKeys: GALLERY_STORAGE_DIR_ENV_KEYS,
};

export interface GalleryStorageDriverOptions {
  mediaType?: 'image' | 'video';
  maxByteSize?: number;
  streamTimeoutMs?: number;
  storageDir?: string;
  driver?: StorageDriverV2;
}

function parseBoundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Returns configured per-image upload byte limit (`GALLERY_MAX_IMAGE_BYTES`, default 100 MiB).
 */
export function getGalleryMaxImageBytes(): number {
  return parseBoundedIntEnv(
    process.env.GALLERY_MAX_IMAGE_BYTES,
    DEFAULT_GALLERY_MAX_IMAGE_BYTES,
    MIN_GALLERY_MAX_BYTES,
    MAX_GALLERY_IMAGE_BYTES_CAP,
  );
}

/**
 * Returns configured per-video upload byte limit (`GALLERY_MAX_VIDEO_BYTES`, default 2 GiB).
 */
export function getGalleryMaxVideoBytes(): number {
  return parseBoundedIntEnv(
    process.env.GALLERY_MAX_VIDEO_BYTES,
    DEFAULT_GALLERY_MAX_VIDEO_BYTES,
    MIN_GALLERY_MAX_BYTES,
    MAX_GALLERY_VIDEO_BYTES_CAP,
  );
}

/**
 * Validates a gallery object key against `galleries/` prefix, allowed media extensions,
 * traversal, null bytes, and segment constraints.
 */
export function validateGalleryStorageKey(storageKey: string): string {
  return validateStorageKey(storageKey, GALLERY_STORAGE_POLICY);
}

/**
 * Validates a gallery directory prefix (e.g. `galleries/<galleryId>/` or `galleries/uploads/<uploadId>/`).
 */
export function validateGalleryStoragePrefix(prefix: string): string {
  return validateStoragePrefix(prefix, GALLERY_STORAGE_POLICY);
}

/**
 * Builds canonical gallery asset keys: `galleries/<galleryId>/<variant>/<assetId><extension>`.
 */
export function buildGalleryAssetStorageKey(
  galleryId: string,
  variant: GalleryStorageVariant,
  assetId: string,
  extension: string,
): string {
  const safeGalleryId = galleryId.trim();
  const safeAssetId = assetId.trim();
  const normalizedExt = extension.startsWith('.')
    ? extension.toLowerCase()
    : `.${extension.toLowerCase()}`;

  if (!SAFE_SEGMENT_REGEX.test(safeGalleryId) || !SAFE_SEGMENT_REGEX.test(safeAssetId)) {
    throw new InvalidStorageKeyError('Gallery ID or asset ID contains invalid characters');
  }
  if (!GALLERY_ASSET_VARIANTS.includes(variant)) {
    throw new InvalidStorageKeyError('Unsupported gallery storage variant');
  }
  if (!GALLERY_ALLOWED_EXTENSIONS.includes(normalizedExt as GalleryAllowedExtension)) {
    throw new InvalidStorageKeyError('Unsupported file extension for gallery storage');
  }

  return validateGalleryStorageKey(
    `galleries/${safeGalleryId}/${variant}/${safeAssetId}${normalizedExt}`,
  );
}

/**
 * Resolves the active StorageDriverV2 (`local` or `s3` via `STORAGE_DRIVER`) for gallery media,
 * reading `GALLERY_STORAGE_DIR` then `STORAGE_LOCAL_DIR` when using local filesystem storage.
 */
export function resolveGalleryStorageDriver(
  options: GalleryStorageDriverOptions = {},
): StorageDriverV2 {
  if (options.driver) {
    return options.driver;
  }

  const maxByteSize =
    options.maxByteSize ??
    (options.mediaType === 'image' ? getGalleryMaxImageBytes() : getGalleryMaxVideoBytes());
  const streamTimeoutMs = options.streamTimeoutMs ?? DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS;

  const rawDriver = process.env.STORAGE_DRIVER?.trim();
  if (rawDriver === 's3') {
    return createS3StorageDriver({
      endpoint: process.env.STORAGE_ENDPOINT ?? '',
      region: process.env.STORAGE_REGION ?? 'us-east-1',
      accessKey: process.env.STORAGE_ACCESS_KEY ?? '',
      secretKey: process.env.STORAGE_SECRET_KEY ?? '',
      bucket: process.env.STORAGE_BUCKET_UPLOADS ?? 'ownlight-uploads',
      allowedPrefix: GALLERY_STORAGE_POLICY.allowedPrefix,
      allowedExtensions: GALLERY_STORAGE_POLICY.allowedExtensions,
      minSegments: GALLERY_STORAGE_POLICY.minSegments,
      maxSegments: GALLERY_STORAGE_POLICY.maxSegments,
      maxByteSize,
      streamTimeoutMs,
    });
  }

  if (rawDriver && rawDriver !== 'local') {
    throw new StorageValidationError('Unsupported STORAGE_DRIVER value');
  }

  return createLocalStorageDriver({
    storageDir: options.storageDir,
    allowedPrefix: GALLERY_STORAGE_POLICY.allowedPrefix,
    allowedExtensions: GALLERY_STORAGE_POLICY.allowedExtensions,
    minSegments: GALLERY_STORAGE_POLICY.minSegments,
    maxSegments: GALLERY_STORAGE_POLICY.maxSegments,
    maxByteSize,
    streamTimeoutMs,
    storageDirEnvKeys: GALLERY_STORAGE_DIR_ENV_KEYS,
  });
}

/**
 * Creates a system-scoped deleter callback for `storage-deletion-worker` and retention sweeps.
 * Supports both single object keys and trailing-slash directory prefixes.
 * Intentionally has zero `next/headers` transitive dependency so `pnpm run retention:build` stays green.
 */
export function createGalleryStorageDeleter(
  options: GalleryStorageDriverOptions = {},
): (storageKey: string) => Promise<void> {
  return async (storageKey: string): Promise<void> => {
    const driver = resolveGalleryStorageDriver(options);
    if (storageKey.endsWith('/')) {
      const safePrefix = validateGalleryStoragePrefix(storageKey);
      await driver.deletePrefix(safePrefix);
      return;
    }
    const safeKey = validateGalleryStorageKey(storageKey);
    await driver.deleteObject(safeKey);
  };
}
