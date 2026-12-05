import 'server-only';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DbClient } from '@/server/db/client';
import type { AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import { resolveContractServiceAuth, type ContractServiceAuthInput } from './service-auth';
import { computePdfSha256, verifySha256Digest } from './ses-engine';

const MAX_PDF_BYTE_SIZE = 20 * 1024 * 1024; // 20 MiB
const MAX_STORAGE_KEY_LENGTH = 255;
const CONTRACT_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
const STORAGE_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const PDF_MAGIC_PREFIX = '%PDF-';

// Private module-scoped capability symbol so only the wired GDPR erasure provider can invoke
// storage deletion in background retention worker contexts without exposing an unauthenticated bypass.
const ERASURE_SYSTEM_CAPABILITY = Symbol('ownlight.contracts.storage.erasure');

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

export class InvalidStorageKeyError extends Error {
  public readonly code = 'INVALID_STORAGE_KEY';
  public readonly statusCode = 400;

  constructor(message = 'Invalid contract PDF storage key') {
    super(message);
    this.name = 'InvalidStorageKeyError';
  }
}

export class ContractDocumentNotFoundError extends Error {
  public readonly code = 'DOCUMENT_NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Contract PDF not found in private storage') {
    super(message);
    this.name = 'ContractDocumentNotFoundError';
  }
}

export class ContractStorageValidationError extends Error {
  public readonly code = 'STORAGE_VALIDATION_ERROR';
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ContractStorageValidationError';
  }
}

export interface ContractStorageDriver {
  putObject(storageKey: string, data: Buffer): Promise<void>;
  getObject(storageKey: string): Promise<Buffer>;
  deleteObject(storageKey: string): Promise<void>;
}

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

interface InternalStorageOptions extends ContractStorageOptions {
  systemCapability?: symbol;
}

function normalizeOptions(
  optionsOrAuth?: InternalStorageOptions | AuthContext,
): InternalStorageOptions {
  if (!optionsOrAuth) {
    return {};
  }
  if ('user' in optionsOrAuth && 'authType' in optionsOrAuth) {
    return { auth: optionsOrAuth };
  }
  return optionsOrAuth;
}

/**
 * Validates and normalizes a contract storage key, blocking path traversal, null bytes,
 * backslash separators, absolute paths, and non-PDF filenames.
 */
export function validateContractStorageKey(storageKey: string): string {
  if (!storageKey || typeof storageKey !== 'string') {
    throw new InvalidStorageKeyError('Storage key must be a non-empty string');
  }

  if (storageKey.length > MAX_STORAGE_KEY_LENGTH) {
    throw new InvalidStorageKeyError('Storage key exceeds maximum allowed length');
  }

  if (
    storageKey.includes('\0') ||
    storageKey.includes('\\') ||
    storageKey.includes('..') ||
    storageKey.startsWith('/') ||
    storageKey.includes('//')
  ) {
    throw new InvalidStorageKeyError('Storage key contains forbidden path characters');
  }

  if (!storageKey.startsWith('contracts/') || !storageKey.endsWith('.pdf')) {
    throw new InvalidStorageKeyError('Storage key must reside under contracts/ and end with .pdf');
  }

  const segments = storageKey.split('/');
  if (segments.length < 3) {
    throw new InvalidStorageKeyError('Storage key must include subdirectory and filename');
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new InvalidStorageKeyError('Storage key contains invalid path segment');
    }
    if (!STORAGE_SEGMENT_REGEX.test(segment)) {
      throw new InvalidStorageKeyError('Storage key contains unsupported characters');
    }
  }

  return storageKey;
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

function resolveDefaultLocalStorageRoot(explicitDir?: string): string {
  const configured =
    explicitDir ??
    process.env.CONTRACTS_STORAGE_DIR ??
    process.env.STORAGE_LOCAL_DIR ??
    path.resolve(process.cwd(), '.storage');
  return path.resolve(configured);
}

function resolveContainedLocalPath(rootDir: string, storageKey: string): string {
  const safeKey = validateContractStorageKey(storageKey);
  const segments = safeKey.split('/');
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);

  if (!resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new InvalidStorageKeyError('Resolved storage path escapes root directory');
  }

  return resolvedTarget;
}

/**
 * Private local filesystem storage driver for contract PDFs (outside `public/`).
 * Enforces restrictive directory/file permissions and rejects symbolic links.
 */
export function createLocalContractStorageDriver(storageDir?: string): ContractStorageDriver {
  const rootDir = resolveDefaultLocalStorageRoot(storageDir);

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      const targetPath = resolveContainedLocalPath(rootDir, storageKey);
      const parentDir = path.dirname(targetPath);

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
      await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
      await fs.writeFile(targetPath, data, { mode: 0o600 });
    },

    async getObject(storageKey: string): Promise<Buffer> {
      const targetPath = resolveContainedLocalPath(rootDir, storageKey);
      let stat;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        stat = await fs.lstat(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new ContractDocumentNotFoundError();
        }
        throw err;
      }

      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
      }

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
      return fs.readFile(targetPath);
    },

    async deleteObject(storageKey: string): Promise<void> {
      const targetPath = resolveContainedLocalPath(rootDir, storageKey);
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        const stat = await fs.lstat(targetPath);
        if (stat.isSymbolicLink()) {
          throw new InvalidStorageKeyError('Refusing to delete symbolic link in storage');
        }
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        await fs.unlink(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return;
        }
        throw err;
      }
    },
  };
}

export interface S3StorageDriverConfig {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  fetchFn?: typeof fetch;
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function signAwsSigV4Headers(params: {
  method: 'PUT' | 'GET' | 'DELETE';
  url: URL;
  region: string;
  accessKey: string;
  secretKey: string;
  payloadHash: string;
  amzDate: string;
  contentType?: string;
}): Record<string, string> {
  const dateStamp = params.amzDate.slice(0, 8);
  const host = params.url.host;
  const canonicalUri = params.url.pathname;

  const signedHeadersMap = new Map<string, string>([
    ['host', host],
    ['x-amz-content-sha256', params.payloadHash],
    ['x-amz-date', params.amzDate],
  ]);
  if (params.contentType) {
    signedHeadersMap.set('content-type', params.contentType);
  }

  const sortedKeys = Array.from(signedHeadersMap.keys()).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${signedHeadersMap.get(k) ?? ''}\n`)
    .join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    params.amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.accessKey}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    authorization,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': params.amzDate,
  };
  if (params.contentType) {
    headers['content-type'] = params.contentType;
  }

  return headers;
}

function formatAmzDate(date: Date = new Date()): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

/**
 * S3/MinIO-compatible storage driver signed with AWS Signature Version 4 over standard fetch
 * (ADR-0009 / ADR-0019 §3.3), requiring zero external SDK dependencies.
 */
export function createS3ContractStorageDriver(
  config: S3StorageDriverConfig,
): ContractStorageDriver {
  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(config.endpoint);
  } catch {
    throw new ContractStorageValidationError('Invalid STORAGE_ENDPOINT URL');
  }

  if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
    throw new ContractStorageValidationError('STORAGE_ENDPOINT must use http or https');
  }
  if (parsedEndpoint.username || parsedEndpoint.password) {
    throw new ContractStorageValidationError('STORAGE_ENDPOINT must not embed credentials');
  }
  if (!config.bucket.trim() || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)) {
    throw new ContractStorageValidationError('Invalid STORAGE_BUCKET_UPLOADS name');
  }

  const fetchImpl = config.fetchFn ?? fetch;

  const buildObjectUrl = (storageKey: string): URL => {
    const safeKey = validateContractStorageKey(storageKey);
    const basePath = parsedEndpoint.pathname.replace(/\/+$/, '');
    const objectUrl = new URL(parsedEndpoint.origin);
    objectUrl.pathname = `${basePath}/${config.bucket}/${safeKey}`;
    return objectUrl;
  };

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      const url = buildObjectUrl(storageKey);
      const payloadHash = sha256Hex(data);
      const headers = signAwsSigV4Headers({
        method: 'PUT',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash,
        amzDate: formatAmzDate(),
        contentType: 'application/pdf',
      });

      const response = await fetchImpl(url.toString(), {
        method: 'PUT',
        headers,
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        throw new Error(`S3 PutObject failed with status ${String(response.status)}`);
      }
    },

    async getObject(storageKey: string): Promise<Buffer> {
      const url = buildObjectUrl(storageKey);
      const payloadHash = sha256Hex('');
      const headers = signAwsSigV4Headers({
        method: 'GET',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash,
        amzDate: formatAmzDate(),
      });

      const response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15_000),
      });

      if (response.status === 404) {
        throw new ContractDocumentNotFoundError();
      }
      if (!response.ok) {
        throw new Error(`S3 GetObject failed with status ${String(response.status)}`);
      }

      const arr = await response.arrayBuffer();
      return Buffer.from(arr);
    },

    async deleteObject(storageKey: string): Promise<void> {
      const url = buildObjectUrl(storageKey);
      const payloadHash = sha256Hex('');
      const headers = signAwsSigV4Headers({
        method: 'DELETE',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash,
        amzDate: formatAmzDate(),
      });

      const response = await fetchImpl(url.toString(), {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(15_000),
      });

      if (response.status === 404) {
        return;
      }
      if (!response.ok) {
        throw new Error(`S3 DeleteObject failed with status ${String(response.status)}`);
      }
    },
  };
}

function resolveStorageDriver(options: InternalStorageOptions): ContractStorageDriver {
  if (options.driver) {
    return options.driver;
  }

  if (process.env.STORAGE_DRIVER === 's3') {
    const endpoint = process.env.STORAGE_ENDPOINT ?? '';
    const region = process.env.STORAGE_REGION ?? 'us-east-1';
    const accessKey = process.env.STORAGE_ACCESS_KEY ?? '';
    const secretKey = process.env.STORAGE_SECRET_KEY ?? '';
    const bucket = process.env.STORAGE_BUCKET_UPLOADS ?? 'ownlight-uploads';

    return createS3ContractStorageDriver({
      endpoint,
      region,
      accessKey,
      secretKey,
      bucket,
    });
  }

  return createLocalContractStorageDriver(options.storageDir);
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
 * Enforces owner or valid signing-token authorization (AC-4, AC-8).
 */
export async function saveContractPdf(
  contractNumber: string,
  pdfBuffer: Uint8Array | Buffer,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<SaveContractPdfResult> {
  const options = normalizeOptions(optionsOrAuth);
  await resolveContractServiceAuth(options.auth, options.client ?? explicitClient);

  const safeBuffer = assertValidPdfBuffer(pdfBuffer);
  const storageKey = buildContractPdfStorageKey(contractNumber, options.now, options.uuid);
  const sha256 = computePdfSha256(safeBuffer);
  const byteSize = safeBuffer.byteLength;

  const driver = resolveStorageDriver(options);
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
 * a security alert on mismatch (AC-5, AC-6, AC-8).
 */
export async function readContractPdf(
  storageKey: string,
  expectedSha256: string,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<Buffer> {
  const options = normalizeOptions(optionsOrAuth);
  await resolveContractServiceAuth(options.auth, options.client ?? explicitClient);

  const safeKey = validateContractStorageKey(storageKey);
  if (!expectedSha256 || !SHA256_HEX_REGEX.test(expectedSha256)) {
    throw new ContractStorageValidationError(
      'Expected SHA-256 checksum must be a 64-char hex string',
    );
  }

  const driver = resolveStorageDriver(options);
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
 * Enforces owner or valid signing-token authorization (AC-8).
 */
export async function deleteContractPdf(
  storageKey: string,
  optionsOrAuth?: ContractStorageOptions | AuthContext,
  explicitClient?: DbClient,
): Promise<void> {
  const options = normalizeOptions(optionsOrAuth);
  if (options.systemCapability !== ERASURE_SYSTEM_CAPABILITY) {
    await resolveContractServiceAuth(options.auth, options.client ?? explicitClient);
  }

  const safeKey = validateContractStorageKey(storageKey);
  const driver = resolveStorageDriver(options);
  await driver.deleteObject(safeKey);

  logger.info(
    {
      storageKey: safeKey,
    },
    'Deleted contract PDF from private storage',
  );
}

/**
 * Creates a system-scoped storage deletion callback for the Contracts GDPR Art. 17 erasure provider
 * so both owner-triggered erasures and unauthenticated background retention sweeps can remove
 * stored PDFs cleanly while direct `deleteContractPdf` calls remain strictly authenticated.
 */
export function createContractErasureStorageDeleter(
  options: Pick<ContractStorageOptions, 'storageDir' | 'driver'> = {},
): (storageKey: string) => Promise<void> {
  return async (storageKey: string): Promise<void> => {
    const internalOpts: InternalStorageOptions = {
      ...options,
      systemCapability: ERASURE_SYSTEM_CAPABILITY,
    };
    await deleteContractPdf(storageKey, internalOpts);
  };
}
