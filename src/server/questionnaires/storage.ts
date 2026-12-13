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
import {
  MAX_QUESTIONNAIRE_FILE_BYTES,
  sanitizeAndStripMetadata,
  type QuestionnaireAllowedExtension,
  type QuestionnaireAllowedMimeType,
} from './exif-strip';

const SAFE_ID_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const YEAR_SEGMENT_REGEX = /^\d{4}$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export const QUESTIONNAIRE_STORAGE_POLICY: StorageDriverPolicy = {
  allowedPrefix: 'questionnaires/',
  allowedExtensions: ['.jpg', '.png', '.webp', '.pdf'],
  minSegments: 4,
  maxSegments: 4,
  maxByteSize: MAX_QUESTIONNAIRE_FILE_BYTES,
  storageDirEnvKeys: ['QUESTIONNAIRES_STORAGE_DIR', 'STORAGE_LOCAL_DIR'],
};

export class TamperedQuestionnaireFileError extends Error {
  public readonly code = 'TAMPERED_QUESTIONNAIRE_FILE';
  public readonly statusCode = 500;

  constructor(
    message = 'Questionnaire file integrity verification failed: stored file has been tampered with',
  ) {
    super(message);
    this.name = 'TamperedQuestionnaireFileError';
  }
}

export class QuestionnaireFileNotFoundError extends StorageObjectNotFoundError {
  public override readonly code = 'QUESTIONNAIRE_FILE_NOT_FOUND';
  public override readonly statusCode = 404;

  constructor(message = 'Questionnaire file not found in private storage') {
    super(message);
    this.name = 'QuestionnaireFileNotFoundError';
  }
}

export class QuestionnaireStorageValidationError extends StorageValidationError {
  public override readonly code = 'QUESTIONNAIRE_STORAGE_VALIDATION_ERROR';
  public override readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'QuestionnaireStorageValidationError';
  }
}

export interface QuestionnaireStorageDriverOptions {
  driver?: StorageDriver;
  storageDir?: string;
}

export interface SaveQuestionnaireFileInput {
  questionnaireId: string;
  fileId: string;
  rawBuffer: Uint8Array | Buffer;
  allowedMimeTypes?: readonly QuestionnaireAllowedMimeType[];
  maxFileSizeBytes?: number;
  driver?: StorageDriver;
  storageDir?: string;
  now?: Date;
}

export interface SaveQuestionnaireFileResult {
  storageKey: string;
  mimeType: QuestionnaireAllowedMimeType;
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
  driverOrOptions?: StorageDriver | QuestionnaireStorageDriverOptions,
): QuestionnaireStorageDriverOptions {
  if (!driverOrOptions) {
    return {};
  }
  if (isStorageDriver(driverOrOptions)) {
    return { driver: driverOrOptions };
  }
  return driverOrOptions;
}

function resolveQuestionnaireDriver(
  driverOrOptions?: StorageDriver | QuestionnaireStorageDriverOptions,
): StorageDriver {
  const opts = normalizeDriverOptions(driverOrOptions);
  return resolveStorageDriver({
    ...QUESTIONNAIRE_STORAGE_POLICY,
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
 * Validates canonical questionnaire storage keys of the form
 * `questionnaires/[year]/[questionnaireId]/[fileId].[ext]`.
 */
export function validateQuestionnaireStorageKey(storageKey: string): string {
  const safeKey = validateStorageKey(storageKey, QUESTIONNAIRE_STORAGE_POLICY);
  const segments = safeKey.split('/');
  const yearSegment = segments[1] ?? '';
  if (!YEAR_SEGMENT_REGEX.test(yearSegment)) {
    throw new InvalidStorageKeyError(
      'Questionnaire storage key must include a 4-digit year segment',
    );
  }
  return safeKey;
}

/**
 * Generates canonical private storage keys: `questionnaires/[year]/[questionnaireId]/[fileId].[ext]`.
 */
export function buildQuestionnaireStorageKey(
  questionnaireId: string,
  fileId: string,
  extension: QuestionnaireAllowedExtension,
  now: Date = new Date(),
): string {
  const safeQid = questionnaireId.trim();
  const safeFid = fileId.trim();

  if (!SAFE_ID_SEGMENT_REGEX.test(safeQid)) {
    throw new QuestionnaireStorageValidationError(
      'Questionnaire ID contains invalid characters for storage key',
    );
  }
  if (!SAFE_ID_SEGMENT_REGEX.test(safeFid)) {
    throw new QuestionnaireStorageValidationError(
      'File ID contains invalid characters for storage key',
    );
  }
  if (!QUESTIONNAIRE_STORAGE_POLICY.allowedExtensions.includes(extension)) {
    throw new QuestionnaireStorageValidationError(
      'Unsupported extension for questionnaire storage',
    );
  }

  const year = String(now.getUTCFullYear());
  const key = `questionnaires/${year}/${safeQid}/${safeFid}${extension}`;
  return validateQuestionnaireStorageKey(key);
}

/**
 * Validates magic bytes & size cap, strips EXIF/GPS/XMP metadata, computes SHA-256 of the
 * sanitized buffer, and persists the file to private storage.
 */
export async function saveQuestionnaireFile(
  input: SaveQuestionnaireFileInput,
): Promise<SaveQuestionnaireFileResult> {
  const maxAllowed = input.maxFileSizeBytes ?? MAX_QUESTIONNAIRE_FILE_BYTES;
  const sanitized = sanitizeAndStripMetadata(input.rawBuffer, maxAllowed, input.allowedMimeTypes);

  const storageKey = buildQuestionnaireStorageKey(
    input.questionnaireId,
    input.fileId,
    sanitized.extension,
    input.now,
  );
  const sha256 = computeSha256Hex(sanitized.sanitizedBuffer);
  const driver = resolveQuestionnaireDriver({
    driver: input.driver,
    storageDir: input.storageDir,
  });

  await driver.putObject(storageKey, sanitized.sanitizedBuffer);

  logger.info(
    {
      questionnaireId: input.questionnaireId,
      fileId: input.fileId,
      storageKey,
      mimeType: sanitized.mimeType,
      byteSize: sanitized.byteSize,
      sha256,
      exifStripped: sanitized.exifStripped,
    },
    'Persisted questionnaire file to private storage',
  );

  return {
    storageKey,
    mimeType: sanitized.mimeType,
    byteSize: sanitized.byteSize,
    sha256,
    exifStripped: sanitized.exifStripped,
  };
}

/**
 * Reads a questionnaire file from private storage and verifies its SHA-256 digest.
 * Throws `TamperedQuestionnaireFileError` and logs a non-PII security alert on mismatch.
 */
export async function readQuestionnaireFile(
  storageKey: string,
  expectedSha256: string,
  driverOrOptions?: StorageDriver | QuestionnaireStorageDriverOptions,
): Promise<Buffer> {
  const safeKey = validateQuestionnaireStorageKey(storageKey);

  if (!expectedSha256 || !SHA256_HEX_REGEX.test(expectedSha256)) {
    throw new QuestionnaireStorageValidationError(
      'Expected SHA-256 checksum must be a 64-char hex string',
    );
  }

  const driver = resolveQuestionnaireDriver(driverOrOptions);
  let buffer: Buffer;
  try {
    buffer = await driver.getObject(safeKey);
  } catch (err) {
    if (err instanceof StorageObjectNotFoundError) {
      throw new QuestionnaireFileNotFoundError();
    }
    if (
      err instanceof StorageValidationError &&
      !(err instanceof QuestionnaireStorageValidationError)
    ) {
      throw new QuestionnaireStorageValidationError(err.message);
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
      'SECURITY ALERT: Questionnaire file checksum mismatch — possible storage tampering detected',
    );
    throw new TamperedQuestionnaireFileError();
  }

  return buffer;
}

/**
 * Deletes a questionnaire file from private storage (idempotent when object is absent).
 */
export async function deleteQuestionnaireFile(
  storageKey: string,
  driverOrOptions?: StorageDriver | QuestionnaireStorageDriverOptions,
): Promise<void> {
  const safeKey = validateQuestionnaireStorageKey(storageKey);
  const driver = resolveQuestionnaireDriver(driverOrOptions);
  await driver.deleteObject(safeKey);

  logger.info(
    {
      storageKey: safeKey,
    },
    'Deleted questionnaire file from private storage',
  );
}

/**
 * Creates a system-scoped storage deletion callback for Questionnaire GDPR Art. 17 erasure
 * and retention sweeps. Intentionally has zero `next/headers` transitive dependency so
 * `scripts/build-retention.mjs` bundles `dist/retention/worker.mjs` cleanly.
 */
export function createQuestionnaireErasureStorageDeleter(
  driverOrOptions?: StorageDriver | QuestionnaireStorageDriverOptions,
): (storageKey: string) => Promise<void> {
  return async (storageKey: string): Promise<void> => {
    await deleteQuestionnaireFile(storageKey, driverOrOptions);
  };
}
