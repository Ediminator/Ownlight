import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { logger } from '@/server/log';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageValidationError,
  validateStorageKey,
  resolveStorageDriver,
  type StorageDriver,
  type StorageDriverPolicy,
} from '@/server/storage/driver';
import { sanitizeAndStripMetadata } from '@/server/questionnaires/exif-strip';

export const MAX_PORTAL_LOGO_BYTES = 2 * 1024 * 1024; // 2 MiB hard cap

export const PORTAL_LOGO_ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type PortalLogoAllowedMimeType = (typeof PORTAL_LOGO_ALLOWED_MIME_TYPES)[number];

export const PORTAL_LOGO_ALLOWED_EXTENSIONS = ['.png', '.jpg', '.webp'] as const;
export type PortalLogoAllowedExtension = (typeof PORTAL_LOGO_ALLOWED_EXTENSIONS)[number];

const SAFE_LOGO_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export const PORTAL_BRANDING_STORAGE_POLICY: StorageDriverPolicy = {
  allowedPrefix: 'branding/',
  allowedExtensions: PORTAL_LOGO_ALLOWED_EXTENSIONS,
  minSegments: 2,
  maxSegments: 2,
  maxByteSize: MAX_PORTAL_LOGO_BYTES,
  storageDirEnvKeys: ['PORTAL_STORAGE_DIR', 'STORAGE_LOCAL_DIR'],
};

export class TamperedBrandingFileError extends Error {
  public readonly code = 'TAMPERED_BRANDING_FILE';
  public readonly statusCode = 500;

  constructor(
    message = 'Branding file integrity verification failed: stored file has been tampered with',
  ) {
    super(message);
    this.name = 'TamperedBrandingFileError';
  }
}

export class BrandingFileNotFoundError extends StorageObjectNotFoundError {
  public override readonly code = 'BRANDING_FILE_NOT_FOUND';
  public override readonly statusCode = 404;

  constructor(message = 'Branding file not found in private storage') {
    super(message);
    this.name = 'BrandingFileNotFoundError';
  }
}

export class BrandingStorageValidationError extends StorageValidationError {
  public override readonly code = 'BRANDING_STORAGE_VALIDATION_ERROR';
  public override readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'BrandingStorageValidationError';
  }
}

export interface PortalStorageDriverOptions {
  driver?: StorageDriver;
  storageDir?: string;
}

export interface SavePortalLogoInput {
  logoId?: string;
  storageKey?: string;
  rawBuffer: Uint8Array | Buffer;
  maxFileSizeBytes?: number;
  driver?: StorageDriver;
  storageDir?: string;
}

export interface SavePortalLogoResult {
  storageKey: string;
  mimeType: PortalLogoAllowedMimeType;
  byteSize: number;
  sha256: string;
  exifStripped: boolean;
}

function isStorageDriver(value: unknown): value is StorageDriver {
  return (
    typeof value === 'object' &&
    value !== null &&
    'putObject' in value &&
    'getObject' in value &&
    'deleteObject' in value &&
    typeof (value as StorageDriver).putObject === 'function' &&
    typeof (value as StorageDriver).getObject === 'function' &&
    typeof (value as StorageDriver).deleteObject === 'function'
  );
}

function normalizeDriverOptions(
  driverOrOptions?: StorageDriver | PortalStorageDriverOptions,
): PortalStorageDriverOptions {
  if (!driverOrOptions) {
    return {};
  }
  if (isStorageDriver(driverOrOptions)) {
    return { driver: driverOrOptions };
  }
  return driverOrOptions;
}

/**
 * Resolves the storage driver configured for portal branding assets
 * (`PORTAL_STORAGE_DIR` -> `STORAGE_LOCAL_DIR` -> `.storage`, or S3 when `STORAGE_DRIVER=s3`).
 */
export function resolvePortalBrandingStorageDriver(
  driverOrOptions?: StorageDriver | PortalStorageDriverOptions,
): StorageDriver {
  const opts = normalizeDriverOptions(driverOrOptions);
  return resolveStorageDriver({
    ...PORTAL_BRANDING_STORAGE_POLICY,
    driver: opts.driver,
    storageDir: opts.storageDir,
  });
}

function computeSha256Hex(buffer: Uint8Array | Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function verifySha256Hex(actualHex: string, expectedHex: string): boolean {
  if (!SHA256_HEX_REGEX.test(actualHex) || !SHA256_HEX_REGEX.test(expectedHex)) {
    return false;
  }
  const actualBuf = Buffer.from(actualHex.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  return timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Validates canonical branding storage keys of the form `branding/[filename].[png|jpg|webp]`.
 */
export function validateBrandingStorageKey(storageKey: string): string {
  return validateStorageKey(storageKey, PORTAL_BRANDING_STORAGE_POLICY);
}

/**
 * Generates canonical private branding logo keys: `branding/studio-logo-[logoId].[png|jpg|webp]`.
 */
export function buildBrandingLogoStorageKey(
  logoId: string,
  extension: PortalLogoAllowedExtension,
): string {
  const safeId = logoId.trim();
  if (!SAFE_LOGO_ID_REGEX.test(safeId)) {
    throw new BrandingStorageValidationError('Logo ID contains invalid characters for storage key');
  }
  if (!PORTAL_LOGO_ALLOWED_EXTENSIONS.includes(extension)) {
    throw new BrandingStorageValidationError('Unsupported extension for portal branding storage');
  }
  return validateBrandingStorageKey(`branding/studio-logo-${safeId}${extension}`);
}

/**
 * Validates magic bytes & 2 MiB size cap, strips EXIF/GPS/XMP/tEXt metadata, computes SHA-256
 * of the sanitized raster buffer, and persists the logo under `branding/`.
 * Rejects SVG, HTML, XML, PDF, and oversized payloads fail-closed.
 */
export async function savePortalLogo(input: SavePortalLogoInput): Promise<SavePortalLogoResult> {
  const maxAllowed = Math.min(
    input.maxFileSizeBytes ?? MAX_PORTAL_LOGO_BYTES,
    MAX_PORTAL_LOGO_BYTES,
  );
  const sanitized = sanitizeAndStripMetadata(
    input.rawBuffer,
    maxAllowed,
    PORTAL_LOGO_ALLOWED_MIME_TYPES,
  );

  let storageKey: string;
  if (input.storageKey !== undefined) {
    storageKey = validateBrandingStorageKey(input.storageKey);
    if (!storageKey.endsWith(sanitized.extension)) {
      throw new BrandingStorageValidationError(
        `Storage key extension does not match detected MIME type ${sanitized.mimeType}`,
      );
    }
  } else {
    if (!input.logoId) {
      throw new BrandingStorageValidationError('Either storageKey or logoId must be provided');
    }
    storageKey = buildBrandingLogoStorageKey(
      input.logoId,
      sanitized.extension as PortalLogoAllowedExtension,
    );
  }

  const sha256 = computeSha256Hex(sanitized.sanitizedBuffer);
  const driver = resolvePortalBrandingStorageDriver({
    driver: input.driver,
    storageDir: input.storageDir,
  });

  await driver.putObject(storageKey, sanitized.sanitizedBuffer);

  logger.info(
    {
      storageKey,
      mimeType: sanitized.mimeType,
      byteSize: sanitized.byteSize,
      sha256,
      exifStripped: sanitized.exifStripped,
    },
    'Persisted portal branding logo to private storage',
  );

  return {
    storageKey,
    mimeType: sanitized.mimeType as PortalLogoAllowedMimeType,
    byteSize: sanitized.byteSize,
    sha256,
    exifStripped: sanitized.exifStripped,
  };
}

/**
 * Reads a branding logo from private storage and verifies its SHA-256 digest.
 * Throws `TamperedBrandingFileError` and logs a non-PII security alert on mismatch.
 */
export async function readPortalLogo(
  storageKey: string,
  expectedSha256: string,
  driverOrOptions?: StorageDriver | PortalStorageDriverOptions,
): Promise<Buffer> {
  const safeKey = validateBrandingStorageKey(storageKey);

  if (!expectedSha256 || !SHA256_HEX_REGEX.test(expectedSha256)) {
    throw new BrandingStorageValidationError(
      'Expected SHA-256 checksum must be a 64-char hex string',
    );
  }

  const driver = resolvePortalBrandingStorageDriver(driverOrOptions);
  let buffer: Buffer;
  try {
    buffer = await driver.getObject(safeKey);
  } catch (err) {
    if (err instanceof StorageObjectNotFoundError) {
      throw new BrandingFileNotFoundError();
    }
    if (err instanceof StorageValidationError && !(err instanceof BrandingStorageValidationError)) {
      throw new BrandingStorageValidationError(err.message);
    }
    throw err;
  }

  const actualSha256 = computeSha256Hex(buffer);
  if (!verifySha256Hex(actualSha256, expectedSha256)) {
    logger.error(
      {
        storageKey: safeKey,
        expectedSha256: expectedSha256.toLowerCase(),
        actualSha256,
      },
      'SECURITY ALERT: Portal branding logo checksum mismatch — possible storage tampering detected',
    );
    throw new TamperedBrandingFileError();
  }

  return buffer;
}

/**
 * Deletes a branding logo from private storage (idempotent when object is absent).
 */
export async function deletePortalLogo(
  storageKey: string,
  driverOrOptions?: StorageDriver | PortalStorageDriverOptions,
): Promise<void> {
  const safeKey = validateBrandingStorageKey(storageKey);
  const driver = resolvePortalBrandingStorageDriver(driverOrOptions);
  await driver.deleteObject(safeKey);

  logger.info(
    {
      storageKey: safeKey,
    },
    'Deleted portal branding logo from private storage',
  );
}

export { InvalidStorageKeyError };
