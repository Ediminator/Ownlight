import 'server-only';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_MAX_STORAGE_BYTE_SIZE = 20 * 1024 * 1024; // 20 MiB
export const DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS = 120_000; // 120 seconds
const STREAM_CHUNK_BYTE_SIZE = 64 * 1024; // 64 KiB
const MAX_STORAGE_KEY_LENGTH = 255;
const STORAGE_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const UPLOAD_ID_REGEX = /^[A-Za-z0-9._-]{8,128}$/;
const O_NOFOLLOW_FLAG: number = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

function noop(): undefined {
  return undefined;
}

export type StorageDomainPrefix = 'contracts/' | 'questionnaires/' | 'branding/' | 'galleries/';

export interface StorageKeyPolicy {
  allowedPrefix: StorageDomainPrefix;
  allowedExtensions: readonly string[];
  minSegments?: number;
  maxSegments?: number;
}

export interface StorageDriverPolicy extends StorageKeyPolicy {
  maxByteSize?: number;
  streamTimeoutMs?: number;
  storageDirEnvKeys?: readonly string[];
}

export interface StorageHeadResult {
  byteSize: number;
  contentType?: string;
}

export interface StoragePutStreamOptions {
  contentLength?: number;
  contentType?: string;
  signal?: AbortSignal;
  inactivityTimeoutMs?: number;
}

export interface StorageByteRange {
  start: number;
  end: number;
}

export interface StorageGetStreamOptions {
  range?: StorageByteRange;
  signal?: AbortSignal;
  inactivityTimeoutMs?: number;
}

export interface StorageMultipartPart {
  partNumber: number;
  etag: string;
}

export interface StorageMultipartUploadPartResult {
  etag: string;
}

export interface StorageDriver {
  putObject(storageKey: string, data: Buffer): Promise<void>;
  getObject(storageKey: string): Promise<Buffer>;
  deleteObject(storageKey: string): Promise<void>;
  headObject?(storageKey: string): Promise<StorageHeadResult | null>;
  putStream?(
    storageKey: string,
    stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
    options?: StoragePutStreamOptions,
  ): Promise<void>;
  getStream?(
    storageKey: string,
    options?: StorageGetStreamOptions,
  ): Promise<ReadableStream<Uint8Array>>;
  createMultipartUpload?(storageKey: string, contentType?: string): Promise<string>;
  uploadPart?(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    body: Uint8Array | Buffer | ReadableStream<Uint8Array>,
  ): Promise<StorageMultipartUploadPartResult>;
  completeMultipartUpload?(
    storageKey: string,
    uploadId: string,
    parts: readonly StorageMultipartPart[],
  ): Promise<void>;
  abortMultipartUpload?(storageKey: string, uploadId: string): Promise<void>;
  deletePrefix?(prefix: string): Promise<number>;
}

export interface StorageDriverV2 extends StorageDriver {
  headObject(storageKey: string): Promise<StorageHeadResult | null>;
  putStream(
    storageKey: string,
    stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
    options?: StoragePutStreamOptions,
  ): Promise<void>;
  getStream(
    storageKey: string,
    options?: StorageGetStreamOptions,
  ): Promise<ReadableStream<Uint8Array>>;
  createMultipartUpload(storageKey: string, contentType?: string): Promise<string>;
  uploadPart(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    body: Uint8Array | Buffer | ReadableStream<Uint8Array>,
  ): Promise<StorageMultipartUploadPartResult>;
  completeMultipartUpload(
    storageKey: string,
    uploadId: string,
    parts: readonly StorageMultipartPart[],
  ): Promise<void>;
  abortMultipartUpload(storageKey: string, uploadId: string): Promise<void>;
  deletePrefix(prefix: string): Promise<number>;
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

export class StorageRangeNotSatisfiableError extends StorageValidationError {
  public override readonly code: string = 'STORAGE_RANGE_NOT_SATISFIABLE';
  public override readonly statusCode: number = 416;

  constructor(message = 'Requested byte range is not satisfiable') {
    super(message);
    this.name = 'StorageRangeNotSatisfiableError';
  }
}

const EXTENSION_MIME_MAP = new Map<string, string>([
  ['.pdf', 'application/pdf'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
]);

export function resolveContentTypeForKey(storageKey: string): string {
  const ext = path.posix.extname(storageKey).toLowerCase();
  return EXTENSION_MIME_MAP.get(ext) ?? 'application/octet-stream';
}

function normalizeAllowedExtension(ext: string): string {
  return ext.startsWith('.') ? ext : `.${ext}`;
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

  const normalizedExts = policy.allowedExtensions.map(normalizeAllowedExtension);
  if (
    !storageKey.startsWith(policy.allowedPrefix) ||
    !normalizedExts.some((ext) => storageKey.endsWith(ext))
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

/**
 * Validates a domain storage prefix for recursive cleanup (`deletePrefix`).
 * Requires a trailing slash and at least one subdirectory segment below `allowedPrefix`
 * so the domain root itself (`galleries/`) can never be wiped accidentally.
 */
export function validateStoragePrefix(
  prefix: string,
  policy: Pick<StorageKeyPolicy, 'allowedPrefix'>,
): string {
  if (!prefix || typeof prefix !== 'string') {
    throw new InvalidStorageKeyError('Storage prefix must be a non-empty string');
  }

  if (prefix.length > MAX_STORAGE_KEY_LENGTH) {
    throw new InvalidStorageKeyError('Storage prefix exceeds maximum allowed length');
  }

  if (
    prefix.includes('\0') ||
    prefix.includes('\\') ||
    prefix.includes('..') ||
    prefix.startsWith('/') ||
    prefix.includes('//') ||
    !prefix.endsWith('/')
  ) {
    throw new InvalidStorageKeyError('Storage prefix contains forbidden path characters');
  }

  if (!prefix.startsWith(policy.allowedPrefix) || prefix === policy.allowedPrefix) {
    throw new InvalidStorageKeyError(
      `Storage prefix must be a subdirectory under ${policy.allowedPrefix}`,
    );
  }

  const trimmed = prefix.slice(0, -1);
  const segments = trimmed.split('/');
  if (segments.length < 2) {
    throw new InvalidStorageKeyError('Storage prefix must include at least one subdirectory');
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new InvalidStorageKeyError('Storage prefix contains invalid path segment');
    }
    if (!STORAGE_SEGMENT_REGEX.test(segment)) {
      throw new InvalidStorageKeyError('Storage prefix contains unsupported characters');
    }
  }

  return prefix;
}

function validateUploadId(uploadId: string): string {
  if (
    !uploadId ||
    typeof uploadId !== 'string' ||
    !UPLOAD_ID_REGEX.test(uploadId) ||
    uploadId.includes('..') ||
    uploadId.startsWith('.')
  ) {
    throw new InvalidStorageKeyError('Invalid multipart upload ID');
  }
  return uploadId;
}

function validatePartNumber(partNumber: number): number {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
    throw new StorageValidationError('Multipart partNumber must be an integer between 1 and 10000');
  }
  return partNumber;
}

function validateByteRange(range: StorageByteRange): StorageByteRange {
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start
  ) {
    throw new StorageValidationError('Invalid byte range');
  }
  return range;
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

function resolveContainedPathFromSegments(rootDir: string, segments: readonly string[]): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);

  if (!resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new InvalidStorageKeyError('Resolved storage path escapes root directory');
  }

  return resolvedTarget;
}

function resolveContainedLocalPath(
  rootDir: string,
  storageKey: string,
  policy: StorageKeyPolicy,
): string {
  const safeKey = validateStorageKey(storageKey, policy);
  return resolveContainedPathFromSegments(rootDir, safeKey.split('/'));
}

async function assertRealpathContainedSegments(
  rootDir: string,
  targetPath: string,
  segments: readonly string[],
): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  const realRoot = await fs.realpath(rootDir).catch(() => path.resolve(rootDir));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  const realTarget = await fs.realpath(targetPath);
  const expectedRealTarget = path.resolve(realRoot, ...segments);
  if (realTarget !== expectedRealTarget) {
    throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
  }
}

async function assertParentDirRealpathContained(
  rootDir: string,
  parentDir: string,
  segments: readonly string[],
): Promise<string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  const realRoot = await fs.realpath(rootDir).catch(() => path.resolve(rootDir));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  const realParent = await fs.realpath(parentDir);
  const expectedParent = path.resolve(realRoot, ...segments.slice(0, -1));
  if (realParent !== expectedParent) {
    throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
  }
  return realRoot;
}

async function writeAllToFileHandle(handle: fs.FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) {
      throw new Error('Failed to write complete chunk to local storage file');
    }
    offset += bytesWritten;
  }
}

async function* iterateStreamChunks(
  stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  inactivityTimeoutMs: number,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const isReadableStream = typeof (stream as ReadableStream<Uint8Array>).getReader === 'function';

  if (isReadableStream) {
    const reader = (stream as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        if (signal?.aborted) {
          throw new StorageValidationError('Storage stream aborted');
        }
        const chunk = await readWithInactivityTimeout(
          () => reader.read(),
          inactivityTimeoutMs,
          signal,
        );
        if (chunk.done) break;
        yield chunk.value;
      }
    } catch (err) {
      await reader.cancel().catch(noop);
      throw err;
    } finally {
      reader.releaseLock();
    }
    return;
  }

  for await (const chunk of stream as AsyncIterable<Uint8Array>) {
    if (signal?.aborted) {
      throw new StorageValidationError('Storage stream aborted');
    }
    yield chunk;
  }
}

async function readWithInactivityTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new StorageValidationError('Storage stream aborted');
  }

  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new StorageValidationError('Storage stream timed out due to inactivity'));
        }, timeoutMs);
        if (signal) {
          onAbort = () => {
            reject(new StorageValidationError('Storage stream aborted'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

async function deleteDirectoryTreeSafely(
  rootDir: string,
  dirPath: string,
  segments: readonly string[],
): Promise<number> {
  let lstatInfo;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
    lstatInfo = await fs.lstat(dirPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0;
    }
    throw err;
  }

  if (lstatInfo.isSymbolicLink() || !lstatInfo.isDirectory()) {
    throw new InvalidStorageKeyError(
      'Storage prefix target must be a regular non-symlink directory',
    );
  }

  await assertRealpathContainedSegments(rootDir, dirPath, segments);

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  let deletedFiles = 0;

  for (const entry of entries) {
    const childSegments = [...segments, entry.name];
    const childPath = resolveContainedPathFromSegments(rootDir, childSegments);
    if (entry.isSymbolicLink()) {
      throw new InvalidStorageKeyError('Storage prefix contains a disallowed symbolic link');
    }
    if (entry.isDirectory()) {
      deletedFiles += await deleteDirectoryTreeSafely(rootDir, childPath, childSegments);
    } else if (entry.isFile()) {
      await assertRealpathContainedSegments(rootDir, childPath, childSegments);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
      await fs.unlink(childPath);
      deletedFiles += 1;
    } else {
      throw new InvalidStorageKeyError('Storage prefix contains unsupported filesystem entry');
    }
  }

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
  await fs.rmdir(dirPath);
  return deletedFiles;
}

/**
 * Private local filesystem storage driver (outside `public/`).
 * Enforces restrictive directory/file permissions (`0700`/`0600`) and eliminates TOCTOU races
 * by opening file descriptors atomically with `O_NOFOLLOW` and inspecting `handle.stat()`.
 */
export function createLocalStorageDriver(config: LocalStorageDriverConfig): StorageDriverV2 {
  const rootDir = resolveDefaultLocalStorageRoot(config.storageDir, config.storageDirEnvKeys);
  const maxByteSize = config.maxByteSize ?? DEFAULT_MAX_STORAGE_BYTE_SIZE;
  const defaultStreamTimeoutMs = config.streamTimeoutMs ?? DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS;

  const openWritableNoFollow = async (
    targetPath: string,
    segments: readonly string[],
  ): Promise<fs.FileHandle> => {
    const parentDir = path.dirname(targetPath);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
    await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });

    const realRoot = await assertParentDirRealpathContained(rootDir, parentDir, segments);

    if (!O_NOFOLLOW_FLAG) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
      const existingTargetReal = await fs.realpath(targetPath).catch(() => null);
      if (
        existingTargetReal !== null &&
        existingTargetReal !== path.resolve(realRoot, ...segments)
      ) {
        throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
      }
    }

    const writeFlags =
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | O_NOFOLLOW_FLAG;

    let handle: fs.FileHandle;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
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
      return handle;
    } catch (err) {
      await handle.close().catch(noop);
      throw err;
    }
  };

  const openReadableNoFollow = async (
    targetPath: string,
    segments: readonly string[],
  ): Promise<{ handle: fs.FileHandle; byteSize: number }> => {
    const readFlags = fsConstants.O_RDONLY | O_NOFOLLOW_FLAG;
    let handle: fs.FileHandle;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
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
      await assertRealpathContainedSegments(rootDir, targetPath, segments);
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw new InvalidStorageKeyError('Storage target must be a regular non-symlink file');
      }
      return { handle, byteSize: stat.size };
    } catch (err) {
      await handle.close().catch(noop);
      throw err;
    }
  };

  const resolveUploadDirSegments = (uploadId: string): { segments: string[]; dirPath: string } => {
    const safeUploadId = validateUploadId(uploadId);
    const segments = ['galleries', 'uploads', safeUploadId];
    return {
      segments,
      dirPath: resolveContainedPathFromSegments(rootDir, segments),
    };
  };

  return {
    async putObject(storageKey: string, data: Buffer): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      if (data.byteLength > maxByteSize) {
        throw new StorageValidationError('Storage object exceeds maximum allowed byte size');
      }

      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const handle = await openWritableNoFollow(targetPath, safeKey.split('/'));
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
    },

    async getObject(storageKey: string): Promise<Buffer> {
      const safeKey = validateStorageKey(storageKey, config);
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const { handle, byteSize } = await openReadableNoFollow(targetPath, safeKey.split('/'));

      try {
        if (byteSize > maxByteSize) {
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

      let handle: fs.FileHandle;
      try {
        const opened = await openReadableNoFollow(targetPath, safeKey.split('/'));
        handle = opened.handle;
      } catch (err) {
        if (err instanceof StorageObjectNotFoundError) {
          return;
        }
        throw err;
      }

      await handle.close();

      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
        await fs.unlink(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return;
        }
        throw err;
      }
    },

    async headObject(storageKey: string): Promise<StorageHeadResult | null> {
      const safeKey = validateStorageKey(storageKey, config);
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);

      let opened: { handle: fs.FileHandle; byteSize: number };
      try {
        opened = await openReadableNoFollow(targetPath, safeKey.split('/'));
      } catch (err) {
        if (err instanceof StorageObjectNotFoundError) {
          return null;
        }
        throw err;
      }

      await opened.handle.close();
      return {
        byteSize: opened.byteSize,
        contentType: resolveContentTypeForKey(safeKey),
      };
    },

    async putStream(
      storageKey: string,
      stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
      options: StoragePutStreamOptions = {},
    ): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      if (options.contentLength !== undefined) {
        if (
          !Number.isInteger(options.contentLength) ||
          options.contentLength < 0 ||
          options.contentLength > maxByteSize
        ) {
          throw new StorageValidationError(
            'Declared contentLength is invalid or exceeds maxByteSize',
          );
        }
      }

      const timeoutMs = options.inactivityTimeoutMs ?? defaultStreamTimeoutMs;
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const handle = await openWritableNoFollow(targetPath, safeKey.split('/'));

      let totalBytes = 0;
      let failed = false;
      try {
        for await (const rawChunk of iterateStreamChunks(stream, timeoutMs, options.signal)) {
          const chunk = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
          if (chunk.byteLength === 0) continue;

          totalBytes += chunk.byteLength;
          if (totalBytes > maxByteSize) {
            throw new StorageValidationError('Storage object exceeds maximum allowed byte size');
          }
          await writeAllToFileHandle(handle, chunk);
        }

        if (options.contentLength !== undefined && totalBytes !== options.contentLength) {
          throw new StorageValidationError(
            'Stream byte size does not match declared contentLength',
          );
        }
      } catch (err) {
        failed = true;
        throw err;
      } finally {
        await handle.close().catch(noop);
        if (failed) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
          await fs.unlink(targetPath).catch(noop);
        }
      }
    },

    async getStream(
      storageKey: string,
      options: StorageGetStreamOptions = {},
    ): Promise<ReadableStream<Uint8Array>> {
      const safeKey = validateStorageKey(storageKey, config);
      const validRange = options.range ? validateByteRange(options.range) : undefined;
      const timeoutMs = options.inactivityTimeoutMs ?? defaultStreamTimeoutMs;
      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const { handle, byteSize } = await openReadableNoFollow(targetPath, safeKey.split('/'));

      let offset = 0;
      let remaining = byteSize;

      try {
        if (!validRange && byteSize > maxByteSize) {
          throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
        }

        if (validRange) {
          if (byteSize === 0 || validRange.start >= byteSize) {
            throw new StorageRangeNotSatisfiableError();
          }
          const effectiveEnd = Math.min(validRange.end, byteSize - 1);
          const sliceLength = effectiveEnd - validRange.start + 1;
          if (sliceLength > maxByteSize) {
            throw new StorageValidationError('Requested range exceeds maximum allowed byte size');
          }
          offset = validRange.start;
          remaining = sliceLength;
        }
      } catch (err) {
        await handle.close().catch(noop);
        throw err;
      }

      let closed = false;
      const closeHandleOnce = async (): Promise<void> => {
        if (!closed) {
          closed = true;
          await handle.close().catch(noop);
        }
      };

      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (remaining <= 0) {
            await closeHandleOnce();
            controller.close();
            return;
          }

          try {
            const toRead = Math.min(STREAM_CHUNK_BYTE_SIZE, remaining);
            const buf = Buffer.allocUnsafe(toRead);
            const { bytesRead } = await readWithInactivityTimeout(
              () => handle.read(buf, 0, toRead, offset),
              timeoutMs,
              options.signal,
            );
            if (bytesRead <= 0) {
              await closeHandleOnce();
              controller.close();
              return;
            }
            offset += bytesRead;
            remaining -= bytesRead;
            controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
            if (remaining <= 0) {
              await closeHandleOnce();
              controller.close();
            }
          } catch (err) {
            await closeHandleOnce();
            controller.error(err);
          }
        },
        async cancel() {
          await closeHandleOnce();
        },
      });
    },

    async createMultipartUpload(storageKey: string): Promise<string> {
      validateStorageKey(storageKey, config);
      const uploadId = randomUUID();
      const { segments, dirPath } = resolveUploadDirSegments(uploadId);

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
      await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
      await assertRealpathContainedSegments(rootDir, dirPath, segments);
      return uploadId;
    },

    async uploadPart(
      storageKey: string,
      uploadId: string,
      partNumber: number,
      body: Uint8Array | Buffer | ReadableStream<Uint8Array>,
    ): Promise<StorageMultipartUploadPartResult> {
      validateStorageKey(storageKey, config);
      validatePartNumber(partNumber);
      const { segments: uploadDirSegments, dirPath: uploadDirPath } =
        resolveUploadDirSegments(uploadId);

      try {
        await assertRealpathContainedSegments(rootDir, uploadDirPath, uploadDirSegments);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new StorageObjectNotFoundError('Multipart upload session not found');
        }
        throw err;
      }

      const partFilename = `part-${String(partNumber).padStart(4, '0')}`;
      const partSegments = [...uploadDirSegments, partFilename];
      const partPath = resolveContainedPathFromSegments(rootDir, partSegments);
      const handle = await openWritableNoFollow(partPath, partSegments);

      const hasher = createHash('sha256');
      let partBytes = 0;

      try {
        if (body instanceof Uint8Array) {
          if (body.byteLength > maxByteSize) {
            throw new StorageValidationError('Multipart part exceeds maximum allowed byte size');
          }
          partBytes = body.byteLength;
          hasher.update(body);
          await writeAllToFileHandle(handle, body);
        } else {
          for await (const chunk of iterateStreamChunks(body, defaultStreamTimeoutMs)) {
            if (chunk.byteLength === 0) continue;
            partBytes += chunk.byteLength;
            if (partBytes > maxByteSize) {
              throw new StorageValidationError('Multipart part exceeds maximum allowed byte size');
            }
            hasher.update(chunk);
            await writeAllToFileHandle(handle, chunk);
          }
        }
      } finally {
        await handle.close();
      }

      return { etag: hasher.digest('hex') };
    },

    async completeMultipartUpload(
      storageKey: string,
      uploadId: string,
      parts: readonly StorageMultipartPart[],
    ): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      if (parts.length === 0) {
        throw new StorageValidationError('completeMultipartUpload requires at least one part');
      }

      const { segments: uploadDirSegments, dirPath: uploadDirPath } =
        resolveUploadDirSegments(uploadId);
      await assertRealpathContainedSegments(rootDir, uploadDirPath, uploadDirSegments);

      const sortedParts = [...parts].sort((a, b) => a.partNumber - b.partNumber);
      const seenPartNumbers = new Set<number>();
      let totalBytes = 0;
      const verifiedPartPaths: { path: string; segments: string[]; expectedEtag: string }[] = [];

      for (const part of sortedParts) {
        validatePartNumber(part.partNumber);
        if (seenPartNumbers.has(part.partNumber)) {
          throw new StorageValidationError('Duplicate partNumber in completeMultipartUpload');
        }
        seenPartNumbers.add(part.partNumber);

        const partFilename = `part-${String(part.partNumber).padStart(4, '0')}`;
        const partSegments = [...uploadDirSegments, partFilename];
        const partPath = resolveContainedPathFromSegments(rootDir, partSegments);

        const { handle, byteSize } = await openReadableNoFollow(partPath, partSegments);
        await handle.close();

        totalBytes += byteSize;
        if (totalBytes > maxByteSize) {
          throw new StorageValidationError(
            'Assembled multipart upload exceeds maximum allowed byte size',
          );
        }

        verifiedPartPaths.push({
          path: partPath,
          segments: partSegments,
          expectedEtag: part.etag,
        });
      }

      const targetPath = resolveContainedLocalPath(rootDir, safeKey, config);
      const targetHandle = await openWritableNoFollow(targetPath, safeKey.split('/'));
      let assemblyFailed = false;

      try {
        const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTE_SIZE);
        for (const partInfo of verifiedPartPaths) {
          const { handle: partHandle } = await openReadableNoFollow(
            partInfo.path,
            partInfo.segments,
          );
          const partHasher = createHash('sha256');
          try {
            let offset = 0;
            for (;;) {
              const { bytesRead } = await partHandle.read(readBuf, 0, readBuf.byteLength, offset);
              if (bytesRead <= 0) break;
              const slice = new Uint8Array(readBuf.buffer, readBuf.byteOffset, bytesRead);
              partHasher.update(slice);
              await writeAllToFileHandle(targetHandle, slice);
              offset += bytesRead;
            }
          } finally {
            await partHandle.close();
          }

          if (partInfo.expectedEtag && partHasher.digest('hex') !== partInfo.expectedEtag) {
            throw new StorageValidationError('Multipart part ETag verification failed');
          }
        }
      } catch (err) {
        assemblyFailed = true;
        throw err;
      } finally {
        await targetHandle.close().catch(noop);
        if (assemblyFailed) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is strictly validated and root-contained
          await fs.unlink(targetPath).catch(noop);
        }
      }

      await deleteDirectoryTreeSafely(rootDir, uploadDirPath, uploadDirSegments);
    },

    async abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
      validateStorageKey(storageKey, config);
      const { segments: uploadDirSegments, dirPath: uploadDirPath } =
        resolveUploadDirSegments(uploadId);
      await deleteDirectoryTreeSafely(rootDir, uploadDirPath, uploadDirSegments);
    },

    async deletePrefix(prefix: string): Promise<number> {
      const safePrefix = validateStoragePrefix(prefix, config);
      const segments = safePrefix.slice(0, -1).split('/');
      const dirPath = resolveContainedPathFromSegments(rootDir, segments);
      return deleteDirectoryTreeSafely(rootDir, dirPath, segments);
    },
  };
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function md5Base64(input: string | Uint8Array): string {
  return createHash('md5').update(input).digest('base64');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function awsEncodeRfc3986(value: string): string {
  return encodeURIComponent(value).replaceAll(/[!'()*]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

function buildCanonicalUri(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => awsEncodeRfc3986(segment))
    .join('/');
}

function buildCanonicalQueryString(url: URL): string {
  const encodedPairs: [string, string][] = [];
  for (const [k, v] of url.searchParams.entries()) {
    encodedPairs.push([awsEncodeRfc3986(k), awsEncodeRfc3986(v)]);
  }
  encodedPairs.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    if (a[1] < b[1]) return -1;
    if (a[1] > b[1]) return 1;
    return 0;
  });
  return encodedPairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function signAwsSigV4Headers(params: {
  method: 'HEAD' | 'GET' | 'PUT' | 'POST' | 'DELETE';
  url: URL;
  region: string;
  accessKey: string;
  secretKey: string;
  payloadHash: string;
  amzDate: string;
  contentType?: string;
  range?: string;
  contentMd5?: string;
}): Record<string, string> {
  const dateStamp = params.amzDate.slice(0, 8);
  const host = params.url.host;
  const canonicalUri = buildCanonicalUri(params.url.pathname);
  const canonicalQueryString = buildCanonicalQueryString(params.url);

  const signedHeadersMap = new Map<string, string>([
    ['host', host],
    ['x-amz-content-sha256', params.payloadHash],
    ['x-amz-date', params.amzDate],
  ]);
  if (params.contentType) {
    signedHeadersMap.set('content-type', params.contentType);
  }
  if (params.range) {
    signedHeadersMap.set('range', params.range);
  }
  if (params.contentMd5) {
    signedHeadersMap.set('content-md5', params.contentMd5);
  }

  const sortedKeys = Array.from(signedHeadersMap.keys()).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${signedHeadersMap.get(k) ?? ''}\n`)
    .join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQueryString,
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

  const outputHeaders = new Map<string, string>([
    ['authorization', authorization],
    ['x-amz-content-sha256', params.payloadHash],
    ['x-amz-date', params.amzDate],
  ]);
  if (params.contentType) {
    outputHeaders.set('content-type', params.contentType);
  }
  if (params.range) {
    outputHeaders.set('range', params.range);
  }
  if (params.contentMd5) {
    outputHeaders.set('content-md5', params.contentMd5);
  }

  return Object.fromEntries(outputHeaders);
}

function formatAmzDate(date: Date = new Date()): string {
  return date
    .toISOString()
    .replaceAll(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function extractFirstXmlTag(xml: string, tagName: string): string | null {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const startIdx = xml.indexOf(openTag);
  if (startIdx < 0) return null;
  const contentStart = startIdx + openTag.length;
  const endIdx = xml.indexOf(closeTag, contentStart);
  if (endIdx < 0) return null;
  return decodeXmlEntities(xml.slice(contentStart, endIdx).trim());
}

function extractAllXmlTagValues(xml: string, tagName: string): string[] {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const results: string[] = [];
  let cursor = 0;
  for (;;) {
    const startIdx = xml.indexOf(openTag, cursor);
    if (startIdx < 0) break;
    const contentStart = startIdx + openTag.length;
    const endIdx = xml.indexOf(closeTag, contentStart);
    if (endIdx < 0) break;
    results.push(decodeXmlEntities(xml.slice(contentStart, endIdx).trim()));
    cursor = endIdx + closeTag.length;
  }
  return results;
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
          await reader.cancel().catch(noop);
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

function createBoundedReadableStream(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  maxBytes: number,
  inactivityTimeoutMs: number,
  expectedLength?: number,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const iterator = iterateStreamChunks(source, inactivityTimeoutMs, signal);
  let totalBytes = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          if (expectedLength !== undefined && totalBytes !== expectedLength) {
            controller.error(
              new StorageValidationError('Stream byte size does not match declared contentLength'),
            );
            return;
          }
          controller.close();
          return;
        }
        const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          await iterator.return(undefined).catch(noop);
          controller.error(
            new StorageValidationError('Storage object exceeds maximum allowed byte size'),
          );
          return;
        }
        controller.enqueue(chunk);
      } catch (err) {
        await iterator.return(undefined).catch(noop);
        controller.error(err);
      }
    },
    async cancel() {
      await iterator.return(undefined).catch(noop);
    },
  });
}

function createCombinedAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return timeoutSignal;
}

/**
 * S3/MinIO-compatible storage driver signed with AWS Signature Version 4 over standard fetch
 * (ADR-0009 / ADR-0019 §3.3 / ADR-0020 §6 / ADR-0023 §1), requiring zero external SDK dependencies.
 */
export function createS3StorageDriver(config: S3StorageDriverWithPolicyConfig): StorageDriverV2 {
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
  const defaultStreamTimeoutMs = config.streamTimeoutMs ?? DEFAULT_STREAM_INACTIVITY_TIMEOUT_MS;
  const basePath = parsedEndpoint.pathname.replace(/\/+$/, '');

  const buildBucketUrl = (): URL => {
    const bucketUrl = new URL(parsedEndpoint.origin);
    bucketUrl.pathname = `${basePath}/${config.bucket}`;
    return bucketUrl;
  };

  const buildObjectUrl = (storageKey: string): URL => {
    const safeKey = validateStorageKey(storageKey, config);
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

    async headObject(storageKey: string): Promise<StorageHeadResult | null> {
      const url = buildObjectUrl(storageKey);
      const headers = signAwsSigV4Headers({
        method: 'HEAD',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: sha256Hex(''),
        amzDate: formatAmzDate(),
      });

      const response = await fetchImpl(url.toString(), {
        method: 'HEAD',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });

      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`S3 HeadObject failed with status ${String(response.status)}`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      const parsedSize = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
      const byteSize = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;
      const contentType = response.headers.get('content-type') ?? undefined;

      return {
        byteSize,
        ...(contentType ? { contentType } : {}),
      };
    },

    async putStream(
      storageKey: string,
      stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
      options: StoragePutStreamOptions = {},
    ): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      if (options.contentLength !== undefined) {
        if (
          !Number.isInteger(options.contentLength) ||
          options.contentLength < 0 ||
          options.contentLength > maxByteSize
        ) {
          throw new StorageValidationError(
            'Declared contentLength is invalid or exceeds maxByteSize',
          );
        }
      }

      const timeoutMs = options.inactivityTimeoutMs ?? defaultStreamTimeoutMs;
      const url = buildObjectUrl(safeKey);
      const headers = signAwsSigV4Headers({
        method: 'PUT',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: 'UNSIGNED-PAYLOAD',
        amzDate: formatAmzDate(),
        contentType: options.contentType ?? resolveContentTypeForKey(safeKey),
      });

      const boundedStream = createBoundedReadableStream(
        stream,
        maxByteSize,
        timeoutMs,
        options.contentLength,
        options.signal,
      );

      const requestInit: RequestInit & { duplex: 'half' } = {
        method: 'PUT',
        headers,
        body: boundedStream,
        duplex: 'half',
        redirect: 'error',
        signal: createCombinedAbortSignal(timeoutMs, options.signal),
      };

      const response = await fetchImpl(url.toString(), requestInit);
      if (!response.ok) {
        throw new Error(`S3 PutStream failed with status ${String(response.status)}`);
      }
    },

    async getStream(
      storageKey: string,
      options: StorageGetStreamOptions = {},
    ): Promise<ReadableStream<Uint8Array>> {
      const safeKey = validateStorageKey(storageKey, config);
      const validRange = options.range ? validateByteRange(options.range) : undefined;
      const timeoutMs = options.inactivityTimeoutMs ?? defaultStreamTimeoutMs;
      const url = buildObjectUrl(safeKey);
      const rangeHeader = validRange
        ? `bytes=${String(validRange.start)}-${String(validRange.end)}`
        : undefined;

      const headers = signAwsSigV4Headers({
        method: 'GET',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: sha256Hex(''),
        amzDate: formatAmzDate(),
        range: rangeHeader,
      });

      const response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: createCombinedAbortSignal(timeoutMs, options.signal),
      });

      if (response.status === 404) {
        throw new StorageObjectNotFoundError();
      }
      if (response.status === 416) {
        throw new StorageRangeNotSatisfiableError();
      }
      if (!response.ok) {
        throw new Error(`S3 GetStream failed with status ${String(response.status)}`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredSize = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declaredSize) && declaredSize > maxByteSize) {
          throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
        }
      }

      if (response.body) {
        return createBoundedReadableStream(
          response.body,
          maxByteSize,
          timeoutMs,
          undefined,
          options.signal,
        );
      }

      const arr = await response.arrayBuffer();
      if (arr.byteLength > maxByteSize) {
        throw new StorageValidationError('Stored object exceeds maximum allowed byte size');
      }
      const bytes = new Uint8Array(arr);
      return new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes.byteLength > 0) {
            controller.enqueue(bytes);
          }
          controller.close();
        },
      });
    },

    async createMultipartUpload(storageKey: string, contentType?: string): Promise<string> {
      const safeKey = validateStorageKey(storageKey, config);
      const url = buildObjectUrl(safeKey);
      url.searchParams.set('uploads', '');

      const headers = signAwsSigV4Headers({
        method: 'POST',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: sha256Hex(''),
        amzDate: formatAmzDate(),
        contentType: contentType ?? resolveContentTypeForKey(safeKey),
      });

      const response = await fetchImpl(url.toString(), {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        throw new Error(`S3 CreateMultipartUpload failed with status ${String(response.status)}`);
      }

      const xml = await response.text();
      const uploadId = extractFirstXmlTag(xml, 'UploadId');
      if (!uploadId) {
        throw new Error('S3 CreateMultipartUpload response missing UploadId');
      }
      return uploadId;
    },

    async uploadPart(
      storageKey: string,
      uploadId: string,
      partNumber: number,
      body: Uint8Array | Buffer | ReadableStream<Uint8Array>,
    ): Promise<StorageMultipartUploadPartResult> {
      const safeKey = validateStorageKey(storageKey, config);
      const safeUploadId = validateUploadId(uploadId);
      const safePartNumber = validatePartNumber(partNumber);

      const url = buildObjectUrl(safeKey);
      url.searchParams.set('partNumber', String(safePartNumber));
      url.searchParams.set('uploadId', safeUploadId);

      let requestInit: RequestInit & { duplex?: 'half' };
      if (body instanceof Uint8Array) {
        if (body.byteLength > maxByteSize) {
          throw new StorageValidationError('Multipart part exceeds maximum allowed byte size');
        }
        const headers = signAwsSigV4Headers({
          method: 'PUT',
          url,
          region: config.region,
          accessKey: config.accessKey,
          secretKey: config.secretKey,
          payloadHash: sha256Hex(body),
          amzDate: formatAmzDate(),
        });
        requestInit = {
          method: 'PUT',
          headers,
          body: new Uint8Array(body),
          redirect: 'error',
          signal: AbortSignal.timeout(defaultStreamTimeoutMs),
        };
      } else {
        const headers = signAwsSigV4Headers({
          method: 'PUT',
          url,
          region: config.region,
          accessKey: config.accessKey,
          secretKey: config.secretKey,
          payloadHash: 'UNSIGNED-PAYLOAD',
          amzDate: formatAmzDate(),
        });
        const boundedStream = createBoundedReadableStream(
          body,
          maxByteSize,
          defaultStreamTimeoutMs,
        );
        requestInit = {
          method: 'PUT',
          headers,
          body: boundedStream,
          duplex: 'half',
          redirect: 'error',
          signal: AbortSignal.timeout(defaultStreamTimeoutMs),
        };
      }

      const response = await fetchImpl(url.toString(), requestInit);
      if (!response.ok) {
        throw new Error(`S3 UploadPart failed with status ${String(response.status)}`);
      }

      const etag = response.headers.get('etag')?.trim() ?? '';
      return { etag };
    },

    async completeMultipartUpload(
      storageKey: string,
      uploadId: string,
      parts: readonly StorageMultipartPart[],
    ): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      const safeUploadId = validateUploadId(uploadId);
      if (parts.length === 0) {
        throw new StorageValidationError('completeMultipartUpload requires at least one part');
      }

      const sortedParts = [...parts].sort((a, b) => a.partNumber - b.partNumber);
      const partsXml = sortedParts
        .map((p) => {
          validatePartNumber(p.partNumber);
          return `<Part><PartNumber>${String(p.partNumber)}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`;
        })
        .join('');
      const xmlBody = `<CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`;

      const url = buildObjectUrl(safeKey);
      url.searchParams.set('uploadId', safeUploadId);

      const headers = signAwsSigV4Headers({
        method: 'POST',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: sha256Hex(xmlBody),
        amzDate: formatAmzDate(),
        contentType: 'application/xml',
      });

      const response = await fetchImpl(url.toString(), {
        method: 'POST',
        headers,
        body: xmlBody,
        redirect: 'error',
        signal: AbortSignal.timeout(defaultStreamTimeoutMs),
      });

      if (!response.ok) {
        throw new Error(`S3 CompleteMultipartUpload failed with status ${String(response.status)}`);
      }

      const bodyText = await response.text();
      if (bodyText.includes('<Error>')) {
        throw new Error('S3 CompleteMultipartUpload returned XML error');
      }
    },

    async abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
      const safeKey = validateStorageKey(storageKey, config);
      const safeUploadId = validateUploadId(uploadId);

      const url = buildObjectUrl(safeKey);
      url.searchParams.set('uploadId', safeUploadId);

      const headers = signAwsSigV4Headers({
        method: 'DELETE',
        url,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        payloadHash: sha256Hex(''),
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
        throw new Error(`S3 AbortMultipartUpload failed with status ${String(response.status)}`);
      }
    },

    async deletePrefix(prefix: string): Promise<number> {
      const safePrefix = validateStoragePrefix(prefix, config);
      let continuationToken: string | undefined;
      let totalDeleted = 0;

      do {
        const listUrl = buildBucketUrl();
        listUrl.searchParams.set('list-type', '2');
        listUrl.searchParams.set('prefix', safePrefix);
        if (continuationToken) {
          listUrl.searchParams.set('continuation-token', continuationToken);
        }

        const listHeaders = signAwsSigV4Headers({
          method: 'GET',
          url: listUrl,
          region: config.region,
          accessKey: config.accessKey,
          secretKey: config.secretKey,
          payloadHash: sha256Hex(''),
          amzDate: formatAmzDate(),
        });

        const listRes = await fetchImpl(listUrl.toString(), {
          method: 'GET',
          headers: listHeaders,
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });

        if (!listRes.ok) {
          throw new Error(`S3 ListObjectsV2 failed with status ${String(listRes.status)}`);
        }

        const listXml = await listRes.text();
        const keys = extractAllXmlTagValues(listXml, 'Key').filter((k) => k.startsWith(safePrefix));

        if (keys.length > 0) {
          const deleteObjectsXml =
            `<Delete><Quiet>true</Quiet>` +
            keys.map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`).join('') +
            `</Delete>`;

          const deleteUrl = buildBucketUrl();
          deleteUrl.searchParams.set('delete', '');

          const deleteHeaders = signAwsSigV4Headers({
            method: 'POST',
            url: deleteUrl,
            region: config.region,
            accessKey: config.accessKey,
            secretKey: config.secretKey,
            payloadHash: sha256Hex(deleteObjectsXml),
            amzDate: formatAmzDate(),
            contentType: 'application/xml',
            contentMd5: md5Base64(deleteObjectsXml),
          });

          const deleteRes = await fetchImpl(deleteUrl.toString(), {
            method: 'POST',
            headers: deleteHeaders,
            body: deleteObjectsXml,
            redirect: 'error',
            signal: AbortSignal.timeout(30_000),
          });

          if (!deleteRes.ok) {
            throw new Error(`S3 DeleteObjects failed with status ${String(deleteRes.status)}`);
          }

          const deleteXml = await deleteRes.text();
          if (deleteXml.includes('<Error>')) {
            throw new Error('S3 DeleteObjects returned XML error');
          }

          totalDeleted += keys.length;
        }

        const isTruncated = extractFirstXmlTag(listXml, 'IsTruncated')?.toLowerCase() === 'true';
        const nextToken = extractFirstXmlTag(listXml, 'NextContinuationToken');
        continuationToken = isTruncated && nextToken ? nextToken : undefined;
      } while (continuationToken);

      return totalDeleted;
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
      streamTimeoutMs: options.streamTimeoutMs,
    });
  }

  return createLocalStorageDriver({
    storageDir: options.storageDir,
    allowedPrefix: options.allowedPrefix,
    allowedExtensions: options.allowedExtensions,
    minSegments: options.minSegments,
    maxSegments: options.maxSegments,
    maxByteSize: options.maxByteSize,
    streamTimeoutMs: options.streamTimeoutMs,
    storageDirEnvKeys: options.storageDirEnvKeys,
  });
}
