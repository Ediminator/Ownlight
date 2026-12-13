import 'server-only';
import { randomUUID } from 'node:crypto';
import { logger } from '@/server/log';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageValidationError,
  validateStorageKey,
  createLocalStorageDriver,
  createS3StorageDriver,
  resolveStorageDriver,
  type StorageDriver,
  type StorageDriverPolicy,
  type S3StorageDriverConfig,
} from '@/server/storage/driver';

export const MAX_PDF_BYTE_SIZE = 20 * 1024 * 1024; // 20 MiB
const CONTRACT_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;

export const CONTRACT_STORAGE_POLICY: StorageDriverPolicy = {
  allowedPrefix: 'contracts/',
  allowedExtensions: ['.pdf'],
  maxByteSize: MAX_PDF_BYTE_SIZE,
  storageDirEnvKeys: ['CONTRACTS_STORAGE_DIR', 'STORAGE_LOCAL_DIR'],
};

export { InvalidStorageKeyError, type S3StorageDriverConfig };

export class TamperedDocumentError extends Error {
  public readonly code = 'TAMPERED_DOCUMENT';
  public readonly statusCode = 500;

  constructor(
    message = 'Contract PDF integrity verification failed: document has been tampered with',
  ) {
    super(message);
    this.name = 'TamperedDocumentError';
  }
}

export class ContractDocumentNotFoundError extends StorageObjectNotFoundError {
  public override readonly code = 'DOCUMENT_NOT_FOUND';
  public override readonly statusCode = 404;

  constructor(message = 'Contract PDF not found in private storage') {
    super(message);
    this.name = 'ContractDocumentNotFoundError';
  }
}

export class ContractStorageValidationError extends StorageValidationError {
  public override readonly code = 'STORAGE_VALIDATION_ERROR';
  public override readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ContractStorageValidationError';
  }
}

export type ContractStorageDriver = StorageDriver;

export interface StorageDriverOptions {
  storageDir?: string;
  driver?: ContractStorageDriver;
}

function mapContractDriverError(err: unknown): never {
  if (
    err instanceof ContractDocumentNotFoundError ||
    err instanceof ContractStorageValidationError
  ) {
    throw err;
  }
  if (err instanceof StorageObjectNotFoundError) {
    throw new ContractDocumentNotFoundError();
  }
  if (err instanceof StorageValidationError) {
    throw new ContractStorageValidationError(err.message);
  }
  throw err;
}

function wrapContractStorageDriver(inner: StorageDriver): ContractStorageDriver {
  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      try {
        await inner.putObject(storageKey, data);
      } catch (err) {
        mapContractDriverError(err);
      }
    },
    async getObject(storageKey: string): Promise<Buffer> {
      try {
        return await inner.getObject(storageKey);
      } catch (err) {
        mapContractDriverError(err);
      }
    },
    async deleteObject(storageKey: string): Promise<void> {
      try {
        await inner.deleteObject(storageKey);
      } catch (err) {
        mapContractDriverError(err);
      }
    },
  };
}

/**
 * Validates and normalizes a contract storage key, blocking path traversal, null bytes,
 * backslash separators, absolute paths, and non-PDF filenames.
 */
export function validateContractStorageKey(storageKey: string): string {
  return validateStorageKey(storageKey, CONTRACT_STORAGE_POLICY);
}

/**
 * Builds the canonical private storage key: `contracts/[year]/[contract_number]-[uuid].pdf`.
 */
export function buildContractPdfStorageKey(
  contractNumber: string,
  now: Date = new Date(),
  uuid?: string,
): string {
  const trimmedNumber = contractNumber.trim();
  if (!CONTRACT_NUMBER_REGEX.test(trimmedNumber)) {
    throw new ContractStorageValidationError(
      'Contract number contains invalid characters for storage key',
    );
  }

  const year = String(now.getUTCFullYear());
  const objectId = uuid ?? randomUUID();
  const key = `contracts/${year}/${trimmedNumber}-${objectId}.pdf`;
  return validateContractStorageKey(key);
}

/**
 * Private local filesystem storage driver for contract PDFs (outside `public/`).
 * Delegates to the shared `O_NOFOLLOW` descriptor-based storage driver.
 */
export function createLocalContractStorageDriver(storageDir?: string): ContractStorageDriver {
  return wrapContractStorageDriver(
    createLocalStorageDriver({
      ...CONTRACT_STORAGE_POLICY,
      storageDir,
    }),
  );
}

/**
 * S3/MinIO-compatible storage driver signed with AWS Signature Version 4 over standard fetch.
 * Delegates to the shared S3 storage driver.
 */
export function createS3ContractStorageDriver(
  config: S3StorageDriverConfig,
): ContractStorageDriver {
  try {
    return wrapContractStorageDriver(
      createS3StorageDriver({
        ...config,
        ...CONTRACT_STORAGE_POLICY,
      }),
    );
  } catch (err) {
    mapContractDriverError(err);
  }
}

export function resolveContractStorageDriver(
  options: StorageDriverOptions = {},
): ContractStorageDriver {
  if (options.driver) {
    return options.driver;
  }

  try {
    return wrapContractStorageDriver(
      resolveStorageDriver({
        ...CONTRACT_STORAGE_POLICY,
        storageDir: options.storageDir,
      }),
    );
  } catch (err) {
    mapContractDriverError(err);
  }
}

/**
 * Creates a system-scoped storage deletion callback for the Contracts GDPR Art. 17 erasure provider.
 * Intentionally has zero `next/headers` transitive dependency so both Next.js server actions and
 * standalone Node retention worker bundles can execute erasure cleanly.
 */
export function createContractErasureStorageDeleter(
  options: StorageDriverOptions = {},
): (storageKey: string) => Promise<void> {
  return async (storageKey: string): Promise<void> => {
    const safeKey = validateContractStorageKey(storageKey);
    const driver = resolveContractStorageDriver(options);
    await driver.deleteObject(safeKey);
    logger.info({ storageKey: safeKey }, 'Deleted contract PDF from private storage');
  };
}
