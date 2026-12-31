import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_MAX_STORAGE_BYTE_SIZE = 20 * 1024 * 1024; // 20 MiB
const MAX_STORAGE_KEY_LENGTH = 255;
const STORAGE_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const O_NOFOLLOW_FLAG: number = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

export type StorageDomainPrefix = 'contracts/' | 'questionnaires/' | 'branding/';

export interface StorageKeyPolicy {
  allowedPrefix: StorageDomainPrefix;
  allowedExtensions: readonly string[];
  minSegments?: number;
  maxSegments?: number;
}

export interface StorageDriverPolicy extends StorageKeyPolicy {
  maxByteSize?: number;
  storageDirEnvKeys?: readonly string[];
}

export interface StorageDriver {
  putObject(storageKey: string, data: Buffer): Promise<void>;
  getObject(storageKey: string): Promise<Buffer>;
  deleteObject(storageKey: string): Promise<void>;
}

export interface LocalStorageDriverConfig extends StorageDriverPolicy {
  storageDir?: string;
}

export interface S3StorageDriverConfig {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  fetchFn?: typeof fetch;
}

export interface S3StorageDriverWithPolicyConfig
  extends S3StorageDriverConfig, StorageDriverPolicy {}

export interface ResolveStorageDriverOptions extends StorageDriverPolicy {
  storageDir?: string;
  driver?: StorageDriver;
}

export class InvalidStorageKeyError extends Error {
  public readonly code: string = 'INVALID_STORAGE_KEY';
  public readonly statusCode: number = 400;

  constructor(message = 'Invalid private storage key') {
    super(message);
    this.name = 'InvalidStorageKeyError';
  }
}

export class StorageObjectNotFoundError extends Error {
  public readonly code: string = 'STORAGE_OBJECT_NOT_FOUND';
  public readonly statusCode: number = 404;

  constructor(message = 'Object not found in private storage') {
    super(message);
    this.name = 'StorageObjectNotFoundError';
  }
}

export class StorageValidationError extends Error {
  public readonly code: string = 'STORAGE_VALIDATION_ERROR';
  public readonly statusCode: number = 400;

  constructor(message: string) {
    super(message);
    this.name = 'StorageValidationError';
  }
}

const EXTENSION_MIME_MAP = new Map<string, string>([
  ['.pdf', 'application/pdf'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
]);

function resolveContentTypeForKey(storageKey: string): string {
  const ext = path.posix.extname(storageKey).toLowerCase();
  return EXTENSION_MIME_MAP.get(ext) ?? 'application/octet-stream';
}

/**
 * Validates and normalizes a domain storage key against strict prefix, extension,
 * traversal, null-byte, and segment constraints.
 */
export function validateStorageKey(storageKey: string, policy: StorageKeyPolicy): string {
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

  if (
    !storageKey.startsWith(policy.allowedPrefix) ||
    !policy.allowedExtensions.some((ext) => storageKey.endsWith(ext))
  ) {
    throw new InvalidStorageKeyError(
      `Storage key must reside under ${policy.allowedPrefix} and use an allowed extension`,
    );
  }

  const segments = storageKey.split('/');
  const minSegments = policy.minSegments ?? 3;
  if (segments.length < minSegments) {
    throw new InvalidStorageKeyError('Storage key must include subdirectory and filename');
  }
  if (policy.maxSegments !== undefined && segments.length > policy.maxSegments) {
    throw new InvalidStorageKeyError('Storage key exceeds expected directory depth');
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

function readFirstConfiguredEnv(envKeys?: readonly string[]): string | undefined {
  if (!envKeys) return undefined;
  const envEntries = new Map<string, string | undefined>(Object.entries(process.env));
  for (const key of envKeys) {
    const val = envEntries.get(key);
    if (val && val.trim().length > 0) {
      return val;
    }
  }
  return undefined;
}

export function resolveDefaultLocalStorageRoot(
  explicitDir?: string,
  storageDirEnvKeys?: readonly string[],
): string {
  const configured =
    explicitDir ??
    readFirstConfiguredEnv(storageDirEnvKeys) ??
    process.env.STORAGE_LOCAL_DIR ??
    path.resolve(process.cwd(), '.storage');
  return path.resolve(configured);
}

function resolveContainedLocalPath(
  rootDir: string,
  storageKey: string,
  policy: StorageKeyPolicy,
): string {
  const safeKey = validateStorageKey(storageKey, policy);
  const segments = safeKey.split('/');
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);

  if (!resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new InvalidStorageKeyError('Resolved storage path escapes root directory');
  }

  return resolvedTarget;
}

async function assertRealpathContained(
  rootDir: string,
  targetPath: string,
  safeKey: string,
): Promise<void> {
  const realRoot = await fs.realpath(rootDir).catch(() => path.resolve(rootDir));
  const realTarget = await fs.realpath(targetPath);
  const expectedRealTarget = path.resolve(realRoot, ...safeKey.split('/'));
  if (realTarget !== expectedRealTarget) {
    throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
  }
}

/**
 * Private local filesystem storage driver (outside `public/`).
 * Enforces restrictive directory/file permissions (`0700`/`0600`) and eliminates TOCTOU races
 * by opening file descriptors atomically with `O_NOFOLLOW` and inspecting `handle.stat()`.
 */
export function createLocalStorageDriver(config: LocalStorageDriverConfig): StorageDriver {
  const rootDir = resolveDefaultLocalStorageRoot(config.storageDir, config.storageDirEnvKeys);
  const maxByteSize = config.maxByteSize ?? DEFAULT_MAX_STORAGE_BYTE_SIZE;

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      if (data.byteLength > maxByteSize) {
        throw new StorageValidationError('Storage object exceeds maximum allowed byte size');
      }

      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const parentDir = path.dirname(targetPath);

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
      await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });

      // Unconditionally verify parent directory containment after realpath resolution
      // so intermediate directory symlinks cannot escape rootDir on POSIX or Windows.
      const realRoot = await fs.realpath(rootDir).catch(() => path.resolve(rootDir));
      const realParent = await fs.realpath(parentDir);
      const expectedParent = path.resolve(realRoot, ...safeKey.split('/').slice(0, -1));
      if (realParent !== expectedParent) {
        throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
      }

      if (!O_NOFOLLOW_FLAG) {
        const existingTargetReal = await fs.realpath(targetPath).catch(() => null);
        if (
          existingTargetReal !== null &&
          existingTargetReal !== path.resolve(realRoot, ...safeKey.split('/'))
        ) {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
      }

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
        const stat = await handle.stat();
        if (!stat.isFile()) {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
    },

    async getObject(storageKey: string): Promise<Buffer> {
      const safeKey = validateStorageKey(storageKey, config);
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const readFlags = fsConstants.O_RDONLY | O_NOFOLLOW_FLAG;

      let handle: fs.FileHandle;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        handle = await fs.open(targetPath, readFlags);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          throw new StorageObjectNotFoundError();
        }
        if (code === 'ELOOP' || code === 'EISDIR') {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
        throw err;
      }

      try {
        // Verify canonical realpath containment unconditionally (protects against intermediate
        // directory symlinks on POSIX and acts as fallback where O_NOFOLLOW is unavailable).
        await assertRealpathContained(rootDir, targetPath, safeKey);

        const stat = await handle.stat();
        if (!stat.isFile()) {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }

        if (stat.size > maxByteSize) {
          throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
        }

        return await handle.readFile();
      } finally {
        await handle.close();
      }
    },

    async deleteObject(storageKey: string): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const readFlags = fsConstants.O_RDONLY | O_NOFOLLOW_FLAG;

      let handle: fs.FileHandle;
      try {
        // Open descriptor first with O_NOFOLLOW so symlinks and directories are rejected cleanly
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained via resolveContainedLocalPath
        handle = await fs.open(targetPath, readFlags);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return;
        }
        if (code === 'ELOOP' || code === 'EISDIR') {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
        throw err;
      }

      try {
        await assertRealpathContained(rootDir, targetPath, safeKey);
        const stat = await handle.stat();
        if (!stat.isFile()) {
          throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
        }
      } finally {
        await handle.close();
      }

      try {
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
      throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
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
          throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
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
    throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
  }
  return Buffer.from(arr);
}

/**
 * S3/MinIO-compatible storage driver signed with AWS Signature Version 4 over standard fetch
 * (ADR-0009 / ADR-0019 §3.3 / ADR-0020 §6), requiring zero external SDK dependencies.
 */
export function createS3StorageDriver(config: S3StorageDriverWithPolicyConfig): StorageDriver {
  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(config.endpoint);
  } catch {
    throw new StorageValidationError('Invalid STORAGE_ENDPOINT URL');
  }

  if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
    throw new StorageValidationError('STORAGE_ENDPOINT must use http or https');
  }
  if (parsedEndpoint.username || parsedEndpoint.password) {
    throw new StorageValidationError('STORAGE_ENDPOINT must not embed credentials');
  }
  if (!config.bucket.trim() || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)) {
    throw new StorageValidationError('Invalid STORAGE_BUCKET_UPLOADS name');
  }

  const fetchImpl = config.fetchFn ?? fetch;
  const maxByteSize = config.maxByteSize ?? DEFAULT_MAX_STORAGE_BYTE_SIZE;

  const buildObjectUrl = (storageKey: string): URL => {
    const safeKey = validateStorageKey(storageKey, config);
    const basePath = parsedEndpoint.pathname.replace(/\/+$/, '');
    const objectUrl = new URL(parsedEndpoint.origin);
    objectUrl.pathname = `${basePath}/${config.bucket}/${safeKey}`;
    return objectUrl;
  };

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      if (data.byteLength > maxByteSize) {
        throw new StorageValidationError('Storage object exceeds maximum allowed byte size');
      }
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
        contentType: resolveContentTypeForKey(storageKey),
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
        throw new StorageObjectNotFoundError();
      }
      if (!response.ok) {
        throw new Error(`S3 GetObject failed with status ${String(response.status)}`);
      }

      return readBoundedResponseBuffer(response, maxByteSize);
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

/**
 * Resolves the configured storage driver (`s3` or local filesystem) for a given domain policy.
 */
export function resolveStorageDriver(options: ResolveStorageDriverOptions): StorageDriver {
  if (options.driver) {
    return options.driver;
  }

  if (process.env.STORAGE_DRIVER === 's3') {
    const endpoint = process.env.STORAGE_ENDPOINT ?? '';
    const region = process.env.STORAGE_REGION ?? 'us-east-1';
    const accessKey = process.env.STORAGE_ACCESS_KEY ?? '';
    const secretKey = process.env.STORAGE_SECRET_KEY ?? '';
    const bucket = process.env.STORAGE_BUCKET_UPLOADS ?? 'ownlight-uploads';

    return createS3StorageDriver({
      endpoint,
      region,
      accessKey,
      secretKey,
      bucket,
      allowedPrefix: options.allowedPrefix,
      allowedExtensions: options.allowedExtensions,
      minSegments: options.minSegments,
      maxSegments: options.maxSegments,
      maxByteSize: options.maxByteSize,
    });
  }

  return createLocalStorageDriver({
    storageDir: options.storageDir,
    allowedPrefix: options.allowedPrefix,
    allowedExtensions: options.allowedExtensions,
    minSegments: options.minSegments,
    maxSegments: options.maxSegments,
    maxByteSize: options.maxByteSize,
    storageDirEnvKeys: options.storageDirEnvKeys,
  });
}
