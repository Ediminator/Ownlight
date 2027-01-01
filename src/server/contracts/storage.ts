import 'server-only';
import type { DbClient } from '@/server/db/client';
import type { AuthContext } from '@/server/auth/guards';
import { resolveRepoAuth } from '@/server/auth/repo-auth';
import { logger } from '@/server/log';
import { ContractForbiddenError } from './repo';
import { resolveContractServiceAuth, type ContractServiceAuthInput } from './service-auth';
import { computePdfSha256, verifySha256Digest } from './ses-engine';
import {
  MAX_PDF_BYTE_SIZE,
  TamperedDocumentError,
  InvalidStorageKeyError,
  ContractDocumentNotFoundError,
  ContractStorageValidationError,
  validateContractStorageKey,
  buildContractPdfStorageKey,
  createLocalContractStorageDriver,
  createS3ContractStorageDriver,
  resolveContractStorageDriver,
  createContractErasureStorageDeleter,
  type ContractStorageDriver,
  type S3StorageDriverConfig,
} from './storage-driver';

export {
  TamperedDocumentError,
  InvalidStorageKeyError,
  ContractDocumentNotFoundError,
  ContractStorageValidationError,
  validateContractStorageKey,
  buildContractPdfStorageKey,
  createLocalContractStorageDriver,
  createS3ContractStorageDriver,
  createContractErasureStorageDeleter,
  type ContractStorageDriver,
  type S3StorageDriverConfig,
};

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const PDF_MAGIC_PREFIX = '%PDF-';

export interface ContractStorageOptions {
  auth?: ContractServiceAuthInput;
  client?: DbClient;
  storageDir?: string;
  driver?: ContractStorageDriver;
  now?: Date;
  uuid?: string;
}

export interface SaveContractPdfResult {
  storageKey: string;
  byteSize: number;
  sha256: string;
}

function normalizeOptions(
  optionsOrAuth?: ContractStorageOptions | AuthContext,
): ContractStorageOptions {
  if (!optionsOrAuth) {
    return {};
  }
  if ('user' in optionsOrAuth && 'authType' in optionsOrAuth) {
    return { auth: optionsOrAuth };
  }
  return optionsOrAuth;
}

function assertValidPdfBuffer(pdfBuffer: Uint8Array | Buffer): Buffer {
  const buf = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
  if (buf.byteLength === 0) {
    throw new ContractStorageValidationError('Cannot store an empty PDF buffer');
  }
  if (buf.byteLength > MAX_PDF_BYTE_SIZE) {
    throw new ContractStorageValidationError('Contract PDF exceeds maximum allowed byte size');
  }
  if (buf.subarray(0, PDF_MAGIC_PREFIX.length).toString('ascii') !== PDF_MAGIC_PREFIX) {
    throw new ContractStorageValidationError(
      'Invalid PDF payload: missing %PDF- header magic bytes',
    );
  }
  return buf;
}

/**
 * Persists a generated contract PDF to private storage under `contracts/[year]/[contract_number]-[uuid].pdf`.
 * Enforces owner or object-scoped signing-token authorization (AC-4, AC-8, I1-S01).
 */
export async function saveContractPdf(
  contractNumber: string,
  pdfBuffer: Uint8Array | Buffer,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<SaveContractPdfResult> {
  const options = normalizeOptions(optionsOrAuth);
  const authResult = await resolveContractServiceAuth(
    options.auth,
    options.client ?? explicitClient,
  );

  if (
    (authResult.kind === 'token' || authResult.kind === 'portalSession') &&
    authResult.contract?.contractNumber !== contractNumber
  ) {
    throw new ContractForbiddenError(
      'Session does not authorize saving PDF for a different contract',
    );
  }

  const safeBuffer = assertValidPdfBuffer(pdfBuffer);
  const storageKey = buildContractPdfStorageKey(contractNumber, options.now, options.uuid);
  const sha256 = computePdfSha256(safeBuffer);
  const byteSize = safeBuffer.byteLength;

  const driver = resolveContractStorageDriver(options);
  await driver.putObject(storageKey, safeBuffer);

  logger.info(
    {
      contractNumber,
      storageKey,
      byteSize,
      sha256,
    },
    'Persisted contract PDF to private storage',
  );

  return {
    storageKey,
    byteSize,
    sha256,
  };
}

/**
 * Reads a persisted contract PDF from private storage and verifies its SHA-256 checksum
 * against the database seal (`expectedSha256`). Throws `TamperedDocumentError` and logs
 * a security alert on mismatch (AC-5, AC-6, AC-8, I1-S01, I1-V01).
 */
export async function readContractPdf(
  storageKey: string,
  expectedSha256: string,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<Buffer> {
  const options = normalizeOptions(optionsOrAuth);
  const authResult = await resolveContractServiceAuth(
    options.auth,
    options.client ?? explicitClient,
  );

  const safeKey = validateContractStorageKey(storageKey);
  if (!expectedSha256 || !SHA256_HEX_REGEX.test(expectedSha256)) {
    throw new ContractStorageValidationError(
      'Expected SHA-256 checksum must be a 64-char hex string',
    );
  }

  if (authResult.kind === 'token' || authResult.kind === 'portalSession') {
    const boundKey = authResult.contract?.pdfStorageKey;
    const boundSha = authResult.contract?.pdfSha256;
    if (
      !boundKey ||
      !boundSha ||
      boundKey !== safeKey ||
      boundSha.toLowerCase() !== expectedSha256.toLowerCase()
    ) {
      throw new ContractForbiddenError('Session does not authorize reading this contract PDF');
    }
  }

  const driver = resolveContractStorageDriver(options);
  const buffer = await driver.getObject(safeKey);
  const actualSha256 = computePdfSha256(buffer);

  if (!verifySha256Digest(actualSha256, expectedSha256)) {
    logger.error(
      {
        storageKey: safeKey,
        expectedSha256: expectedSha256.toLowerCase(),
        actualSha256,
      },
      'SECURITY ALERT: Contract PDF checksum mismatch — possible storage tampering detected',
    );
    throw new TamperedDocumentError();
  }

  return buffer;
}

/**
 * Deletes a stored contract PDF from private storage (idempotent when object is absent).
 * Strictly restricted to authenticated studio owner (`resolveRepoAuth`) — public signing
 * token sessions are explicitly rejected (`I1-S01`, `I1-V01`).
 */
export async function deleteContractPdf(
  storageKey: string,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<void> {
  const options = normalizeOptions(optionsOrAuth);
  if (
    options.auth !== undefined &&
    options.auth !== null &&
    typeof options.auth === 'object' &&
    ('tokenSession' in options.auth || 'portalSession' in options.auth)
  ) {
    throw new ContractForbiddenError(
      'Client token and portal sessions are not permitted to delete contract PDFs',
    );
  }

  await resolveRepoAuth(options.auth, options.client ?? explicitClient);

  const safeKey = validateContractStorageKey(storageKey);
  const driver = resolveContractStorageDriver(options);
  await driver.deleteObject(safeKey);

  logger.info(
    {
      storageKey: safeKey,
    },
    'Deleted contract PDF from private storage',
  );
}
