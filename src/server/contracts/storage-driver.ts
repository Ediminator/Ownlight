import 'server-only';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/server/log';

export const MAX_PDF_BYTE_SIZE = 20 * 1024 * 1024; // 20 MiB
const MAX_STORAGE_KEY_LENGTH = 255;
const CONTRACT_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
const STORAGE_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;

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

export interface StorageDriverOptions {
  storageDir?: string;
  driver?: ContractStorageDriver;
}

export interface S3StorageDriverConfig {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  fetchFn?: typeof fetch;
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

const O_NOFOLLOW_FLAG: number = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/**
 * Private local filesystem storage driver for contract PDFs (outside `public/`).
 * Enforces restrictive directory/file permissions and eliminates TOCTOU races by opening
 * file descriptors once with `O_NOFOLLOW` and inspecting `handle.stat()` on the open descriptor.
 */
export function createLocalContractStorageDriver(storageDir?: string): ContractStorageDriver {
  const rootDir = resolveDefaultLocalStorageRoot(storageDir);

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      const targetPath = resolveContainedLocalPath(rootDir, storageKey);
      const parentDir = path.dirname(targetPath);

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
      await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });

      const writeFlags =
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | O_NOFOLLOW_FLAG;

      let handle: fs.FileHandle;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        handle = await fs.open(targetPath, writeFlags, 0o600);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ELOOP' || code === 'EISDIR') {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
        throw err;
      }

      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
    },

    async getObject(storageKey: string): Promise<Buffer> {
      const safeKey = validateContractStorageKey(storageKey);
      const targetPath = resolveContainedLocalPath(rootDir, safeKey);
      const readFlags = fsConstants.O_RDONLY | O_NOFOLLOW_FLAG;

      let handle: fs.FileHandle;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        handle = await fs.open(targetPath, readFlags);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          throw new ContractDocumentNotFoundError();
        }
        if (code === 'ELOOP' || code === 'EISDIR') {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
        throw err;
      }

      try {
        // On platforms where O_NOFOLLOW is unavailable (e.g. Windows), verify canonical realpath
        // matches the root-contained target without dereferencing symlinks outside rootDir.
        if (!O_NOFOLLOW_FLAG) {
          const [realRoot, realTarget] = await Promise.all([
            // eslint-disable-next-line security/detect-non-literal-fs-filename -- Root path is resolved server-side from configured storageDir
            fs.realpath(rootDir).catch(() => path.resolve(rootDir)),
            // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
            fs.realpath(targetPath),
          ]);
          const expectedRealTarget = path.resolve(realRoot, ...safeKey.split('/'));
          if (realTarget !== expectedRealTarget) {
            throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
          }
        }

        const stat = await handle.stat();
        if (!stat.isFile()) {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }

        if (stat.size > MAX_PDF_BYTE_SIZE) {
          throw new ContractStorageValidationError(
            'Stored contract PDF exceeds maximum allowed byte size',
          );
        }

        return await handle.readFile();
      } finally {
        await handle.close();
      }
    },

    async deleteObject(storageKey: string): Promise<void> {
      const targetPath = resolveContainedLocalPath(rootDir, storageKey);
      try {
        // Atomic directory-entry removal: unlink removes the entry itself without following symlinks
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

async function readBoundedResponseBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredSize = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
      throw new ContractStorageValidationError(
        'Stored contract PDF exceeds maximum allowed byte size',
      );
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ContractStorageValidationError(
            'Stored contract PDF exceeds maximum allowed byte size',
          );
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes);
  }

  const arr = await response.arrayBuffer();
  if (arr.byteLength > maxBytes) {
    throw new ContractStorageValidationError(
      'Stored contract PDF exceeds maximum allowed byte size',
    );
  }
  return Buffer.from(arr);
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
        redirect: 'error',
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
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });

      if (response.status === 404) {
        throw new ContractDocumentNotFoundError();
      }
      if (!response.ok) {
        throw new Error(`S3 GetObject failed with status ${String(response.status)}`);
      }

      return readBoundedResponseBuffer(response, MAX_PDF_BYTE_SIZE);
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
        redirect: 'error',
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

export function resolveContractStorageDriver(
  options: StorageDriverOptions = {},
): ContractStorageDriver {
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

/**
 * Creates a system-scoped storage deletion callback for the Contracts GDPR Art. 17 erasure provider.
 * Intentionally lives in `storage-driver.ts` (zero `next/headers` transitive dependency) so both
 * Next.js server actions and standalone Node retention worker bundles can execute erasure cleanly.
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
