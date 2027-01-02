import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  galleries,
  galleryAssets,
  galleryCollections,
  galleryUploadSessions,
  type GalleryAssetMimeType,
  type GalleryMediaType,
  type GalleryUploadedChunkMeta,
} from '@/server/db/schema/galleries';
import type { AuthContext } from '@/server/auth/guards';
import { audit } from '@/server/audit';
import { generateUuidV7 } from '@/lib/id';
import { logger as defaultLogger } from '@/server/log';
import { env } from '@/env';
import type { StorageDriverV2, StorageMultipartPart } from '@/server/storage/driver';
import {
  buildGalleryAssetStorageKey,
  getGalleryMaxImageBytes,
  getGalleryMaxVideoBytes,
  resolveGalleryStorageDriver,
  validateGalleryStoragePrefix,
} from './storage';
import { detectGalleryImageMimeType, detectGalleryVideoMimeType } from './derivatives';
import {
  MalformedUploadError,
  QuestionnaireFileTooLargeError,
  UnsupportedUploadTypeError,
  sanitizeAndStripMetadata,
} from '@/server/questionnaires/exif-strip';
import {
  GALLERY_POSTER_MAX_BYTES,
  GALLERY_UPLOAD_CHUNK_SIZE_BYTES,
  GALLERY_UPLOAD_SESSION_TTL_HOURS,
  MAX_GALLERY_UPLOAD_CHUNKS,
  chunkSha256Schema,
  completeGalleryUploadSchema,
  getCanonicalExtensionForMimeType,
  getMediaTypeForMimeType,
  initGalleryUploadSchema,
  isExtensionConsistentWithMimeType,
  sanitizeGalleryOriginalFilename,
  type CompleteGalleryUploadInput,
  type InitGalleryUploadInput,
} from './upload-schema';

function noop(): undefined {
  return undefined;
}

export class GalleryUploadError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code = 'GALLERY_UPLOAD_ERROR', statusCode = 400) {
    super(message);
    this.name = 'GalleryUploadError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class GalleryUploadValidationError extends GalleryUploadError {
  constructor(message: string, code = 'VALIDATION_FAILED') {
    super(message, code, 400);
    this.name = 'GalleryUploadValidationError';
  }
}

export class GalleryUploadForbiddenError extends GalleryUploadError {
  constructor(message = 'Owner role required for gallery uploads') {
    super(message, 'FORBIDDEN', 403);
    this.name = 'GalleryUploadForbiddenError';
  }
}

export class GalleryUploadNotFoundError extends GalleryUploadError {
  constructor(message = 'Gallery upload resource not found') {
    super(message, 'NOT_FOUND', 404);
    this.name = 'GalleryUploadNotFoundError';
  }
}

export class GalleryUploadConflictError extends GalleryUploadError {
  constructor(message: string, code = 'CONFLICT') {
    super(message, code, 409);
    this.name = 'GalleryUploadConflictError';
  }
}

export class GalleryUploadTooLargeError extends GalleryUploadError {
  constructor(
    message = 'Upload payload exceeds maximum permitted byte size',
    code = 'FILE_TOO_LARGE',
  ) {
    super(message, code, 413);
    this.name = 'GalleryUploadTooLargeError';
  }
}

export class GalleryUploadQuotaExceededError extends GalleryUploadError {
  constructor(message = 'Gallery storage quota exceeded') {
    super(message, 'STORAGE_QUOTA_EXCEEDED', 413);
    this.name = 'GalleryUploadQuotaExceededError';
  }
}

export class GalleryUploadUnsupportedTypeError extends GalleryUploadError {
  constructor(message = 'Unsupported or mismatched media file type') {
    super(message, 'UNSUPPORTED_MEDIA_TYPE', 415);
    this.name = 'GalleryUploadUnsupportedTypeError';
  }
}

export class GalleryUploadStorageError extends GalleryUploadError {
  constructor(message = 'Storage operation failed during gallery upload') {
    super(message, 'STORAGE_ERROR', 500);
    this.name = 'GalleryUploadStorageError';
  }
}

export interface GalleryUploadCommonOptions {
  auth: AuthContext;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
  now?: Date;
  logger?: typeof defaultLogger;
}

export interface InitGalleryUploadOptions extends GalleryUploadCommonOptions {
  galleryId: string;
  input: unknown;
  quotaBytes?: number | null;
  maxImageBytes?: number;
  maxVideoBytes?: number;
}

export interface InitGalleryUploadResult {
  uploadId: string;
  galleryId: string;
  collectionId: string | null;
  mediaType: GalleryMediaType;
  declaredMimeType: GalleryAssetMimeType;
  totalBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  status: 'uploading';
  expiresAt: string;
}

export interface ReceiveGalleryUploadChunkOptions extends GalleryUploadCommonOptions {
  galleryId: string;
  uploadId: string;
  chunkIndex: number;
  chunkSha256: string;
  chunkBuffer: Buffer;
}

export interface ReceiveGalleryUploadChunkResult {
  uploadId: string;
  galleryId: string;
  chunkIndex: number;
  byteSize: number;
  sha256: string;
  receivedCount: number;
  totalChunks: number;
}

export interface GetGalleryUploadStatusOptions {
  galleryId: string;
  uploadId: string;
  auth: AuthContext;
  client?: DbClient;
}

export interface GalleryUploadStatusResult {
  uploadId: string;
  galleryId: string;
  status: string;
  mediaType: GalleryMediaType;
  totalBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  receivedChunkIndices: number[];
  receivedBytes: number;
  expiresAt: string;
}

export interface CompleteGalleryUploadOptions extends GalleryUploadCommonOptions {
  galleryId: string;
  uploadId: string;
  input?: unknown;
  quotaBytes?: number | null;
}

export interface CompleteGalleryUploadResult {
  assetId: string;
  uploadId: string;
  galleryId: string;
  collectionId: string | null;
  mediaType: GalleryMediaType;
  mimeType: GalleryAssetMimeType;
  byteSize: number;
  sha256: string;
  storageKeyOriginal: string;
  storageKeyPoster: string | null;
  derivativesStatus: 'pending';
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
}

export interface AbortGalleryUploadOptions extends GalleryUploadCommonOptions {
  galleryId: string;
  uploadId: string;
}

export interface AbortGalleryUploadResult {
  uploadId: string;
  galleryId: string;
  status: 'aborted';
}

export interface UploadGalleryPosterOptions extends GalleryUploadCommonOptions {
  galleryId: string;
  assetId: string;
  posterBuffer: Buffer;
}

export interface UploadGalleryPosterResult {
  assetId: string;
  galleryId: string;
  storageKeyPoster: string;
  mimeType: 'image/jpeg' | 'image/webp';
  byteSize: number;
  exifStripped: true;
}

function assertOwnerAuth(auth: AuthContext): void {
  if (auth.user.role !== 'owner') {
    throw new GalleryUploadForbiddenError();
  }
}

function resolveConfiguredQuotaBytes(explicit?: number | null): number | null {
  if (explicit !== undefined) {
    return explicit;
  }
  const rawQuota = process.env.GALLERY_STORAGE_QUOTA_BYTES?.trim();
  if (rawQuota) {
    const parsed = Number(rawQuota);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  try {
    const configured = env.GALLERY_STORAGE_QUOTA_BYTES;
    return typeof configured === 'number' && Number.isSafeInteger(configured) && configured > 0
      ? configured
      : null;
  } catch {
    return null;
  }
}

async function calculateUsedGalleryBytes(client: DbClient, now: Date): Promise<number> {
  const [assetsRow] = await client
    .select({
      total: sql<string>`coalesce(sum(${galleryAssets.byteSize}), 0)`,
    })
    .from(galleryAssets);

  const [sessionsRow] = await client
    .select({
      total: sql<string>`coalesce(sum(${galleryUploadSessions.totalBytes}), 0)`,
    })
    .from(galleryUploadSessions)
    .where(
      and(
        inArray(galleryUploadSessions.status, ['uploading', 'assembling']),
        gt(galleryUploadSessions.expiresAt, now),
      ),
    );

  return Number(assetsRow?.total ?? 0) + Number(sessionsRow?.total ?? 0);
}

function buildTempPrefix(driverUploadId: string, sessionId: string): string {
  const isS3 = process.env.STORAGE_DRIVER?.trim() === 's3';
  if (!isS3 && /^[A-Za-z0-9._-]{8,128}$/.test(driverUploadId)) {
    return validateGalleryStoragePrefix(`galleries/uploads/${driverUploadId}/`);
  }
  return validateGalleryStoragePrefix(`galleries/uploads/${sessionId}/`);
}

function expectedChunkByteSize(
  totalBytes: number,
  chunkSizeBytes: number,
  totalChunks: number,
  chunkIndex: number,
): number {
  if (chunkIndex < totalChunks - 1) {
    return chunkSizeBytes;
  }
  return totalBytes - (totalChunks - 1) * chunkSizeBytes;
}

function detectMagicMimeForDeclared(
  headerBytes: Uint8Array | Buffer,
  mediaType: GalleryMediaType,
): GalleryAssetMimeType | null {
  if (mediaType === 'image') {
    return detectGalleryImageMimeType(headerBytes);
  }
  return detectGalleryVideoMimeType(headerBytes);
}

function decodeBase64PosterPayload(rawPoster: string): Buffer {
  let base64Part = rawPoster.trim();
  if (base64Part.startsWith('data:')) {
    const markerIdx = base64Part.indexOf(';base64,');
    if (markerIdx < 0) {
      throw new GalleryUploadValidationError('Invalid poster data URI encoding');
    }
    const mimePrefix = base64Part.slice(5, markerIdx).toLowerCase();
    if (mimePrefix !== 'image/jpeg' && mimePrefix !== 'image/webp') {
      throw new GalleryUploadUnsupportedTypeError('Poster image must be JPEG or WebP');
    }
    base64Part = base64Part.slice(markerIdx + 8);
  }

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Part)) {
    throw new GalleryUploadValidationError('Invalid base64 poster payload');
  }

  const estimatedBytes = Math.floor((base64Part.length * 3) / 4);
  if (estimatedBytes > GALLERY_POSTER_MAX_BYTES + 4) {
    throw new GalleryUploadTooLargeError('Poster payload exceeds maximum allowed size');
  }

  const decoded = Buffer.from(base64Part, 'base64');
  if (decoded.byteLength === 0) {
    throw new GalleryUploadValidationError('Poster payload must not be empty');
  }
  if (decoded.byteLength > GALLERY_POSTER_MAX_BYTES) {
    throw new GalleryUploadTooLargeError('Poster payload exceeds maximum allowed size');
  }
  return decoded;
}

function stripPosterImageBuffer(rawBuffer: Buffer) {
  try {
    return sanitizeAndStripMetadata(rawBuffer, GALLERY_POSTER_MAX_BYTES, [
      'image/jpeg',
      'image/webp',
    ]);
  } catch (err) {
    if (err instanceof UnsupportedUploadTypeError) {
      throw new GalleryUploadUnsupportedTypeError(err.message);
    }
    if (err instanceof QuestionnaireFileTooLargeError) {
      throw new GalleryUploadTooLargeError(err.message);
    }
    if (err instanceof MalformedUploadError) {
      throw new GalleryUploadValidationError(err.message);
    }
    throw err;
  }
}

async function computeStreamHashAndHeader(
  driver: StorageDriverV2,
  storageKey: string,
): Promise<{ sha256: string; headerBytes: Buffer; totalBytes: number }> {
  const hasher = createHash('sha256');
  const headerChunks: Buffer[] = [];
  let headerBytesCollected = 0;
  let totalBytes = 0;

  if (typeof driver.getStream === 'function') {
    const stream = await driver.getStream(storageKey);
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        hasher.update(value);
        totalBytes += value.byteLength;
        if (headerBytesCollected < 64) {
          const needed = 64 - headerBytesCollected;
          const slice = value.subarray(0, needed);
          headerChunks.push(Buffer.from(slice));
          headerBytesCollected += slice.byteLength;
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const full = await driver.getObject(storageKey);
    hasher.update(full);
    totalBytes = full.byteLength;
    headerChunks.push(full.subarray(0, 64));
  }

  return {
    sha256: hasher.digest('hex'),
    headerBytes: Buffer.concat(headerChunks),
    totalBytes,
  };
}

/**
 * Reads a request body safely with a hard byte cap so oversized streams fail
 * closed with `413` before buffering unbounded payloads into memory.
 */
export async function readBoundedRequestBody(request: Request, maxBytes: number): Promise<Buffer> {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new GalleryUploadValidationError('Invalid maxBytes bound');
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const parsedLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new GalleryUploadTooLargeError(
        `Request payload exceeds maximum allowed size of ${String(maxBytes)} bytes`,
      );
    }
  }

  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(noop);
          throw new GalleryUploadTooLargeError(
            `Request payload exceeds maximum allowed size of ${String(maxBytes)} bytes`,
          );
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes);
  }

  const arr = await request.arrayBuffer();
  if (arr.byteLength > maxBytes) {
    throw new GalleryUploadTooLargeError(
      `Request payload exceeds maximum allowed size of ${String(maxBytes)} bytes`,
    );
  }
  return Buffer.from(arr);
}

/**
 * Reads and parses a bounded JSON request body. Returns `undefined` when the body is empty.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ hasBody: boolean; data: unknown }> {
  const buf = await readBoundedRequestBody(request, maxBytes);
  if (buf.byteLength === 0) {
    return { hasBody: false, data: undefined };
  }
  const text = buf.toString('utf8').trim();
  if (text.length === 0) {
    return { hasBody: false, data: undefined };
  }
  try {
    return { hasBody: true, data: JSON.parse(text) as unknown };
  } catch {
    throw new GalleryUploadValidationError('Invalid JSON request payload', 'INVALID_JSON');
  }
}

/**
 * Reads a bounded binary or `multipart/form-data` poster upload payload.
 */
export async function readBoundedPosterBody(
  request: Request,
  maxBytes: number = GALLERY_POSTER_MAX_BYTES,
): Promise<Buffer> {
  const rawContentType = request.headers.get('content-type')?.trim() ?? '';
  const contentType = rawContentType.toLowerCase();
  if (contentType.startsWith('multipart/form-data')) {
    const maxMultipartBytes = maxBytes + 65_536;
    const boundedBuffer = await readBoundedRequestBody(request, maxMultipartBytes);

    let formData: FormData;
    try {
      const boundedReq = new Request(request.url, {
        method: 'POST',
        headers: { 'content-type': rawContentType },
        body: new Uint8Array(boundedBuffer),
      });
      formData = await boundedReq.formData();
    } catch {
      throw new GalleryUploadValidationError('Invalid multipart/form-data poster payload');
    }

    const entry = formData.get('file') ?? formData.get('poster');
    if (!entry || typeof entry === 'string') {
      throw new GalleryUploadValidationError('Missing poster file field');
    }
    if (entry.size <= 0) {
      throw new GalleryUploadValidationError('Poster payload must not be empty');
    }
    if (entry.size > maxBytes) {
      throw new GalleryUploadTooLargeError('Poster upload exceeds maximum allowed size');
    }
    return Buffer.from(await entry.arrayBuffer());
  }

  const buf = await readBoundedRequestBody(request, maxBytes);
  if (buf.byteLength === 0) {
    throw new GalleryUploadValidationError('Poster payload must not be empty');
  }
  return buf;
}

/**
 * Verifies upload session preconditions before reading a chunk request body stream.
 */
export async function assertGalleryUploadSessionAcceptingChunk(options: {
  galleryId: string;
  uploadId: string;
  chunkIndex: number;
  auth: AuthContext;
  client?: DbClient;
  now?: Date;
}): Promise<{ chunkSizeBytes: number; totalChunks: number }> {
  assertOwnerAuth(options.auth);
  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();

  const [session] = await dbClient
    .select({
      id: galleryUploadSessions.id,
      status: galleryUploadSessions.status,
      expiresAt: galleryUploadSessions.expiresAt,
      chunkSizeBytes: galleryUploadSessions.chunkSizeBytes,
      totalChunks: galleryUploadSessions.totalChunks,
    })
    .from(galleryUploadSessions)
    .where(
      and(
        eq(galleryUploadSessions.id, options.uploadId),
        eq(galleryUploadSessions.galleryId, options.galleryId),
      ),
    )
    .limit(1);

  if (!session) {
    throw new GalleryUploadNotFoundError('Upload session not found');
  }

  if (session.status !== 'uploading') {
    throw new GalleryUploadConflictError(
      'Upload session is no longer accepting chunks',
      'SESSION_NOT_UPLOADING',
    );
  }

  if (session.expiresAt.getTime() <= now.getTime()) {
    throw new GalleryUploadConflictError('Upload session has expired', 'SESSION_EXPIRED');
  }

  if (options.chunkIndex < 0 || options.chunkIndex >= session.totalChunks) {
    throw new GalleryUploadValidationError('Chunk index out of bounds for upload session');
  }

  return {
    chunkSizeBytes: session.chunkSizeBytes,
    totalChunks: session.totalChunks,
  };
}

/**
 * Initializes a resumable chunked gallery upload session, validating file limits,
 * storage quota (`GALLERY_STORAGE_QUOTA_BYTES`), and initializing multipart storage.
 */
export async function initGalleryUpload(
  options: InitGalleryUploadOptions,
): Promise<InitGalleryUploadResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();
  const log = options.logger ?? defaultLogger;

  const parsed = initGalleryUploadSchema.safeParse(options.input);
  if (!parsed.success) {
    throw new GalleryUploadValidationError('Invalid upload initialization payload');
  }

  const input: InitGalleryUploadInput = parsed.data;

  let sanitizedFilename: string;
  try {
    sanitizedFilename = sanitizeGalleryOriginalFilename(input.originalFilename);
  } catch {
    throw new GalleryUploadValidationError('Invalid originalFilename');
  }

  if (!isExtensionConsistentWithMimeType(sanitizedFilename, input.declaredMimeType)) {
    throw new GalleryUploadUnsupportedTypeError(
      'Filename extension is disallowed or does not match declaredMimeType',
    );
  }

  const mediaType = getMediaTypeForMimeType(input.declaredMimeType);
  const maxFileBytes =
    mediaType === 'image'
      ? (options.maxImageBytes ?? getGalleryMaxImageBytes())
      : (options.maxVideoBytes ?? getGalleryMaxVideoBytes());

  if (input.totalBytes > maxFileBytes) {
    throw new GalleryUploadTooLargeError(`File size exceeds configured ${mediaType} upload limit`);
  }

  const chunkSizeBytes = input.chunkSizeBytes ?? GALLERY_UPLOAD_CHUNK_SIZE_BYTES;
  const totalChunks = Math.ceil(input.totalBytes / chunkSizeBytes);
  if (
    !Number.isSafeInteger(totalChunks) ||
    totalChunks < 1 ||
    totalChunks > MAX_GALLERY_UPLOAD_CHUNKS
  ) {
    throw new GalleryUploadValidationError(
      'Chunk count exceeds maximum supported parts; increase chunkSizeBytes',
    );
  }

  const [gallery] = await dbClient
    .select({
      id: galleries.id,
      status: galleries.status,
    })
    .from(galleries)
    .where(eq(galleries.id, options.galleryId))
    .limit(1);

  if (!gallery) {
    throw new GalleryUploadNotFoundError('Gallery not found');
  }

  if (gallery.status === 'archived') {
    throw new GalleryUploadConflictError('Cannot upload assets to an archived gallery');
  }

  if (input.collectionId) {
    const [collection] = await dbClient
      .select({ id: galleryCollections.id })
      .from(galleryCollections)
      .where(
        and(
          eq(galleryCollections.id, input.collectionId),
          eq(galleryCollections.galleryId, gallery.id),
        ),
      )
      .limit(1);

    if (!collection) {
      throw new GalleryUploadNotFoundError('Gallery collection not found');
    }
  }

  const quotaBytes = resolveConfiguredQuotaBytes(options.quotaBytes);
  if (quotaBytes !== null) {
    const usedBytes = await calculateUsedGalleryBytes(dbClient, now);
    if (usedBytes + input.totalBytes > quotaBytes) {
      throw new GalleryUploadQuotaExceededError();
    }
  }

  const sessionId = generateUuidV7();
  const canonicalExt = getCanonicalExtensionForMimeType(input.declaredMimeType);
  const targetStorageKey = buildGalleryAssetStorageKey(gallery.id, 'orig', sessionId, canonicalExt);
  const driver = resolveGalleryStorageDriver({
    mediaType,
    driver: options.driver,
    storageDir: options.storageDir,
  });

  const driverUploadId = await driver.createMultipartUpload(
    targetStorageKey,
    input.declaredMimeType,
  );
  const tempPrefix = buildTempPrefix(driverUploadId, sessionId);
  const expiresAt = new Date(now.getTime() + GALLERY_UPLOAD_SESSION_TTL_HOURS * 60 * 60 * 1000);

  try {
    await dbClient.insert(galleryUploadSessions).values({
      id: sessionId,
      galleryId: gallery.id,
      collectionId: input.collectionId ?? null,
      ownerId: options.auth.user.id,
      originalFilename: sanitizedFilename,
      declaredMimeType: input.declaredMimeType,
      mediaType,
      totalBytes: input.totalBytes,
      chunkSizeBytes,
      totalChunks,
      receivedChunksJson: [],
      s3UploadId: driverUploadId,
      tempPrefix,
      status: 'uploading',
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    await driver.abortMultipartUpload(targetStorageKey, driverUploadId).catch(noop);
    await driver.deletePrefix(tempPrefix).catch(noop);
    throw err;
  }

  await audit(
    {
      actorType: 'owner',
      actorId: options.auth.user.id,
      action: 'gallery.upload_initialized',
      targetType: 'gallery_upload_session',
      targetId: sessionId,
      outcome: 'success',
      metadata: {
        gallery_id: gallery.id,
        upload_id: sessionId,
        media_type: mediaType,
        total_bytes: input.totalBytes,
        total_chunks: totalChunks,
      },
    },
    dbClient,
  );

  log.info(
    {
      uploadId: sessionId,
      galleryId: gallery.id,
      mediaType,
      totalBytes: input.totalBytes,
      totalChunks,
    },
    'Initialized gallery chunked upload session',
  );

  return {
    uploadId: sessionId,
    galleryId: gallery.id,
    collectionId: input.collectionId ?? null,
    mediaType,
    declaredMimeType: input.declaredMimeType,
    totalBytes: input.totalBytes,
    chunkSizeBytes,
    totalChunks,
    status: 'uploading',
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Validates and persists a single upload chunk via Storage Driver v2 `uploadPart()`,
 * enforcing `X-Chunk-Sha256`, chunk bounds, magic-byte inspection on chunk 0, and
 * non-empty part ETag persistence.
 */
export async function receiveGalleryUploadChunk(
  options: ReceiveGalleryUploadChunkOptions,
): Promise<ReceiveGalleryUploadChunkResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();
  const log = options.logger ?? defaultLogger;

  const shaParsed = chunkSha256Schema.safeParse(options.chunkSha256);
  if (!shaParsed.success) {
    throw new GalleryUploadValidationError('Invalid or missing X-Chunk-Sha256 header');
  }
  const expectedSha256 = shaParsed.data;

  const [session] = await dbClient
    .select()
    .from(galleryUploadSessions)
    .where(
      and(
        eq(galleryUploadSessions.id, options.uploadId),
        eq(galleryUploadSessions.galleryId, options.galleryId),
      ),
    )
    .limit(1);

  if (!session) {
    throw new GalleryUploadNotFoundError('Upload session not found');
  }

  if (session.status !== 'uploading') {
    throw new GalleryUploadConflictError(
      'Upload session is no longer accepting chunks',
      'SESSION_NOT_UPLOADING',
    );
  }

  if (session.expiresAt.getTime() <= now.getTime()) {
    throw new GalleryUploadConflictError('Upload session has expired', 'SESSION_EXPIRED');
  }

  if (
    !Number.isInteger(options.chunkIndex) ||
    options.chunkIndex < 0 ||
    options.chunkIndex >= session.totalChunks
  ) {
    throw new GalleryUploadValidationError('Chunk index out of bounds');
  }

  if (
    options.chunkBuffer.byteLength > session.chunkSizeBytes ||
    options.chunkBuffer.byteLength > GALLERY_UPLOAD_CHUNK_SIZE_BYTES
  ) {
    throw new GalleryUploadTooLargeError('Chunk payload exceeds session chunk_size_bytes');
  }

  const expectedSize = expectedChunkByteSize(
    session.totalBytes,
    session.chunkSizeBytes,
    session.totalChunks,
    options.chunkIndex,
  );
  if (options.chunkBuffer.byteLength <= 0 || options.chunkBuffer.byteLength !== expectedSize) {
    throw new GalleryUploadValidationError(
      'Chunk byte length does not match expected chunk size',
      'INVALID_CHUNK_SIZE',
    );
  }

  const actualSha256 = createHash('sha256').update(options.chunkBuffer).digest('hex');
  const expectedHashBuf = Buffer.from(expectedSha256, 'utf8');
  const actualHashBuf = Buffer.from(actualSha256, 'utf8');
  if (
    expectedHashBuf.byteLength !== actualHashBuf.byteLength ||
    !timingSafeEqual(expectedHashBuf, actualHashBuf)
  ) {
    throw new GalleryUploadValidationError(
      'Chunk SHA-256 verification failed',
      'CHUNK_SHA256_MISMATCH',
    );
  }

  const declaredMimeType = session.declaredMimeType as GalleryAssetMimeType;
  if (options.chunkIndex === 0) {
    const detectedMime = detectMagicMimeForDeclared(options.chunkBuffer, session.mediaType);
    if (!detectedMime || detectedMime !== declaredMimeType) {
      throw new GalleryUploadUnsupportedTypeError(
        'Initial chunk magic bytes do not match an allowed media format for declaredMimeType',
      );
    }
  }

  if (!session.s3UploadId) {
    throw new GalleryUploadStorageError('Upload session missing storage multipart upload ID');
  }

  const canonicalExt = getCanonicalExtensionForMimeType(declaredMimeType);
  const targetStorageKey = buildGalleryAssetStorageKey(
    session.galleryId,
    'orig',
    session.id,
    canonicalExt,
  );
  const driver = resolveGalleryStorageDriver({
    mediaType: session.mediaType,
    driver: options.driver,
    storageDir: options.storageDir,
  });

  const partResult = await driver.uploadPart(
    targetStorageKey,
    session.s3UploadId,
    options.chunkIndex + 1,
    options.chunkBuffer,
  );
  const etag = partResult.etag.trim();
  if (!etag) {
    throw new GalleryUploadStorageError('Storage driver failed to return a non-empty part ETag');
  }

  const updatedChunks = await dbClient.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(galleryUploadSessions)
      .where(
        and(
          eq(galleryUploadSessions.id, session.id),
          eq(galleryUploadSessions.galleryId, session.galleryId),
        ),
      )
      .for('update');

    if (!locked) {
      throw new GalleryUploadNotFoundError('Upload session not found');
    }
    if (locked.status !== 'uploading') {
      throw new GalleryUploadConflictError(
        'Upload session is no longer accepting chunks',
        'SESSION_NOT_UPLOADING',
      );
    }
    if (locked.expiresAt.getTime() <= now.getTime()) {
      throw new GalleryUploadConflictError('Upload session has expired', 'SESSION_EXPIRED');
    }

    const existingMap = new Map<number, GalleryUploadedChunkMeta>();
    for (const item of locked.receivedChunksJson) {
      existingMap.set(item.index, item);
    }
    existingMap.set(options.chunkIndex, {
      index: options.chunkIndex,
      byteSize: options.chunkBuffer.byteLength,
      sha256: actualSha256,
      etag,
    });

    const nextChunks = Array.from(existingMap.values()).sort((a, b) => a.index - b.index);

    await tx
      .update(galleryUploadSessions)
      .set({
        receivedChunksJson: nextChunks,
        updatedAt: now,
      })
      .where(eq(galleryUploadSessions.id, locked.id));

    return nextChunks;
  });

  log.info(
    {
      uploadId: session.id,
      galleryId: session.galleryId,
      chunkIndex: options.chunkIndex,
      byteSize: options.chunkBuffer.byteLength,
    },
    'Received and stored gallery upload chunk',
  );

  return {
    uploadId: session.id,
    galleryId: session.galleryId,
    chunkIndex: options.chunkIndex,
    byteSize: options.chunkBuffer.byteLength,
    sha256: actualSha256,
    receivedCount: updatedChunks.length,
    totalChunks: session.totalChunks,
  };
}

/**
 * Returns resumable chunk upload status for an active or completed upload session.
 */
export async function getGalleryUploadStatus(
  options: GetGalleryUploadStatusOptions,
): Promise<GalleryUploadStatusResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;

  const [session] = await dbClient
    .select()
    .from(galleryUploadSessions)
    .where(
      and(
        eq(galleryUploadSessions.id, options.uploadId),
        eq(galleryUploadSessions.galleryId, options.galleryId),
      ),
    )
    .limit(1);

  if (!session) {
    throw new GalleryUploadNotFoundError('Upload session not found');
  }

  const sortedChunks = [...session.receivedChunksJson].sort((a, b) => a.index - b.index);
  const receivedChunkIndices = sortedChunks.map((c) => c.index);
  const receivedBytes = sortedChunks.reduce((acc, c) => acc + c.byteSize, 0);

  return {
    uploadId: session.id,
    galleryId: session.galleryId,
    status: session.status,
    mediaType: session.mediaType,
    totalBytes: session.totalBytes,
    chunkSizeBytes: session.chunkSizeBytes,
    totalChunks: session.totalChunks,
    receivedChunkIndices,
    receivedBytes,
    expiresAt: session.expiresAt.toISOString(),
  };
}

/**
 * Verifies contiguous chunk receipt (`0..totalChunks - 1`) and non-empty ETags,
 * assembles multipart storage, verifies magic bytes + full SHA-256, optionally
 * strips/stores a video poster, inserts `gallery_assets` (`pending`), and marks
 * the session `'completed'`.
 */
export async function completeGalleryUpload(
  options: CompleteGalleryUploadOptions,
): Promise<CompleteGalleryUploadResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();
  const log = options.logger ?? defaultLogger;

  const parsedInput = completeGalleryUploadSchema.safeParse(options.input ?? {});
  if (!parsedInput.success) {
    throw new GalleryUploadValidationError('Invalid upload completion payload');
  }
  const metadata: CompleteGalleryUploadInput = parsedInput.data;

  // Lock session and validate contiguous chunk coverage + non-empty ETags before assembly
  const lockedSession = await dbClient.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(galleryUploadSessions)
      .where(
        and(
          eq(galleryUploadSessions.id, options.uploadId),
          eq(galleryUploadSessions.galleryId, options.galleryId),
        ),
      )
      .for('update');

    if (!session) {
      throw new GalleryUploadNotFoundError('Upload session not found');
    }
    if (session.status !== 'uploading') {
      throw new GalleryUploadConflictError(
        'Upload session is not in uploading state',
        'SESSION_NOT_UPLOADING',
      );
    }
    if (session.expiresAt.getTime() <= now.getTime()) {
      throw new GalleryUploadConflictError('Upload session has expired', 'SESSION_EXPIRED');
    }

    const chunkMap = new Map<number, GalleryUploadedChunkMeta>();
    for (const chunk of session.receivedChunksJson) {
      chunkMap.set(chunk.index, chunk);
    }

    let sumBytes = 0;
    const parts: StorageMultipartPart[] = [];
    for (let i = 0; i < session.totalChunks; i += 1) {
      const chunk = chunkMap.get(i);
      if (!chunk) {
        throw new GalleryUploadConflictError(
          'Cannot complete upload: one or more chunks are missing',
          'INCOMPLETE_CHUNKS',
        );
      }
      const etag = typeof chunk.etag === 'string' ? chunk.etag.trim() : '';
      if (!etag) {
        throw new GalleryUploadConflictError(
          'Cannot complete upload: chunk missing required storage ETag',
          'MISSING_CHUNK_ETAG',
        );
      }
      sumBytes += chunk.byteSize;
      parts.push({ partNumber: i + 1, etag });
    }

    if (sumBytes !== session.totalBytes) {
      throw new GalleryUploadConflictError(
        'Uploaded chunk bytes do not match declared totalBytes',
        'BYTE_SIZE_MISMATCH',
      );
    }

    await tx
      .update(galleryUploadSessions)
      .set({
        status: 'assembling',
        updatedAt: now,
      })
      .where(eq(galleryUploadSessions.id, session.id));

    return { session, parts };
  });

  const { session, parts } = lockedSession;
  if (metadata.posterBase64 && session.mediaType !== 'video') {
    await dbClient
      .update(galleryUploadSessions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(galleryUploadSessions.id, session.id));
    throw new GalleryUploadValidationError('Poster image is only supported for video uploads');
  }

  if (!session.s3UploadId) {
    await dbClient
      .update(galleryUploadSessions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(galleryUploadSessions.id, session.id));
    throw new GalleryUploadStorageError('Upload session missing multipart upload ID');
  }

  const declaredMimeType = session.declaredMimeType as GalleryAssetMimeType;
  const canonicalExt = getCanonicalExtensionForMimeType(declaredMimeType);
  const assetId = session.id;
  const targetStorageKey = buildGalleryAssetStorageKey(
    session.galleryId,
    'orig',
    assetId,
    canonicalExt,
  );
  const driver = resolveGalleryStorageDriver({
    mediaType: session.mediaType,
    driver: options.driver,
    storageDir: options.storageDir,
  });

  let posterKey: string | null = null;
  let posterSanitized = false;

  try {
    await driver.completeMultipartUpload(targetStorageKey, session.s3UploadId, parts);

    const head = await driver.headObject(targetStorageKey);
    if (head?.byteSize !== session.totalBytes) {
      throw new GalleryUploadConflictError(
        'Assembled object byte size does not match declared totalBytes',
        'ASSEMBLED_SIZE_MISMATCH',
      );
    }

    const { sha256, headerBytes, totalBytes } = await computeStreamHashAndHeader(
      driver,
      targetStorageKey,
    );
    if (totalBytes !== session.totalBytes) {
      throw new GalleryUploadConflictError(
        'Assembled stream byte size does not match declared totalBytes',
        'ASSEMBLED_SIZE_MISMATCH',
      );
    }

    const detectedMime = detectMagicMimeForDeclared(headerBytes, session.mediaType);
    if (!detectedMime || detectedMime !== declaredMimeType) {
      throw new GalleryUploadUnsupportedTypeError(
        'Assembled media payload failed magic-byte validation',
      );
    }

    if (metadata.posterBase64) {
      const posterRaw = decodeBase64PosterPayload(metadata.posterBase64);
      const sanitized = stripPosterImageBuffer(posterRaw);
      posterKey = buildGalleryAssetStorageKey(
        session.galleryId,
        'poster',
        assetId,
        sanitized.extension,
      );
      await driver.putObject(posterKey, sanitized.sanitizedBuffer);
      posterSanitized = true;
    }

    await dbClient.transaction(async (tx) => {
      const [gallery] = await tx
        .select({
          id: galleries.id,
          clientId: galleries.clientId,
          status: galleries.status,
        })
        .from(galleries)
        .where(eq(galleries.id, session.galleryId))
        .limit(1);

      if (!gallery) {
        throw new GalleryUploadNotFoundError('Gallery not found');
      }
      if (gallery.status === 'archived') {
        throw new GalleryUploadConflictError('Cannot complete upload on an archived gallery');
      }

      const quotaBytes = resolveConfiguredQuotaBytes(options.quotaBytes);
      if (quotaBytes !== null) {
        const usedAssetsRow = await tx
          .select({ total: sql<string>`coalesce(sum(${galleryAssets.byteSize}), 0)` })
          .from(galleryAssets);
        const existingBytes = Number(usedAssetsRow[0]?.total ?? 0);
        if (existingBytes + session.totalBytes > quotaBytes) {
          throw new GalleryUploadQuotaExceededError();
        }
      }

      const [maxPosRow] = await tx
        .select({
          maxPos: sql<number>`coalesce(max(${galleryAssets.position}), -1)`,
        })
        .from(galleryAssets)
        .where(eq(galleryAssets.galleryId, gallery.id));
      const nextPosition = (maxPosRow?.maxPos ?? -1) + 1;

      await tx.insert(galleryAssets).values({
        id: assetId,
        galleryId: gallery.id,
        collectionId: session.collectionId,
        clientId: gallery.clientId,
        mediaType: session.mediaType,
        originalFilename: session.originalFilename,
        mimeType: declaredMimeType,
        byteSize: session.totalBytes,
        width: metadata.width ?? null,
        height: metadata.height ?? null,
        durationSeconds: session.mediaType === 'video' ? (metadata.durationSeconds ?? null) : null,
        sha256,
        storageKeyOriginal: targetStorageKey,
        storageKeyPoster: posterKey,
        derivativesStatus: 'pending',
        exifStripped: posterSanitized,
        position: nextPosition,
        createdAt: now,
        updatedAt: now,
      });

      await tx
        .update(galleryUploadSessions)
        .set({
          status: 'completed',
          updatedAt: now,
        })
        .where(eq(galleryUploadSessions.id, session.id));
    });

    await driver.deletePrefix(session.tempPrefix).catch(noop);

    await audit(
      {
        actorType: 'owner',
        actorId: options.auth.user.id,
        action: 'gallery.upload_completed',
        targetType: 'gallery_asset',
        targetId: assetId,
        outcome: 'success',
        metadata: {
          gallery_id: session.galleryId,
          upload_id: session.id,
          asset_id: assetId,
          media_type: session.mediaType,
          byte_size: session.totalBytes,
        },
      },
      dbClient,
    );

    log.info(
      {
        uploadId: session.id,
        assetId,
        galleryId: session.galleryId,
        mediaType: session.mediaType,
        byteSize: session.totalBytes,
      },
      'Completed gallery chunked upload',
    );

    return {
      assetId,
      uploadId: session.id,
      galleryId: session.galleryId,
      collectionId: session.collectionId,
      mediaType: session.mediaType,
      mimeType: declaredMimeType,
      byteSize: session.totalBytes,
      sha256,
      storageKeyOriginal: targetStorageKey,
      storageKeyPoster: posterKey,
      derivativesStatus: 'pending',
      width: metadata.width ?? null,
      height: metadata.height ?? null,
      durationSeconds: session.mediaType === 'video' ? (metadata.durationSeconds ?? null) : null,
    };
  } catch (err) {
    await driver.deleteObject(targetStorageKey).catch(noop);
    if (posterKey) {
      await driver.deleteObject(posterKey).catch(noop);
    }
    await driver.deletePrefix(session.tempPrefix).catch(noop);
    await dbClient
      .update(galleryUploadSessions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(galleryUploadSessions.id, session.id))
      .catch(noop);
    throw err;
  }
}

/**
 * Aborts an in-progress gallery upload session, transitioning status to `'aborted'`
 * and deleting all temporary part objects under `temp_prefix`.
 */
export async function abortGalleryUpload(
  options: AbortGalleryUploadOptions,
): Promise<AbortGalleryUploadResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();
  const log = options.logger ?? defaultLogger;

  const session = await dbClient.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(galleryUploadSessions)
      .where(
        and(
          eq(galleryUploadSessions.id, options.uploadId),
          eq(galleryUploadSessions.galleryId, options.galleryId),
        ),
      )
      .for('update');

    if (!locked) {
      throw new GalleryUploadNotFoundError('Upload session not found');
    }

    if (locked.status === 'completed') {
      throw new GalleryUploadConflictError(
        'Cannot abort an already completed upload session',
        'ALREADY_COMPLETED',
      );
    }

    return locked;
  });

  const declaredMimeType = session.declaredMimeType as GalleryAssetMimeType;
  const canonicalExt = getCanonicalExtensionForMimeType(declaredMimeType);
  const targetStorageKey = buildGalleryAssetStorageKey(
    session.galleryId,
    'orig',
    session.id,
    canonicalExt,
  );
  const driver = resolveGalleryStorageDriver({
    mediaType: session.mediaType,
    driver: options.driver,
    storageDir: options.storageDir,
  });

  if (session.s3UploadId) {
    await driver.abortMultipartUpload(targetStorageKey, session.s3UploadId).catch(noop);
  }
  await driver.deletePrefix(session.tempPrefix);

  await dbClient
    .update(galleryUploadSessions)
    .set({
      status: 'aborted',
      updatedAt: now,
    })
    .where(eq(galleryUploadSessions.id, session.id));

  await audit(
    {
      actorType: 'owner',
      actorId: options.auth.user.id,
      action: 'gallery.upload_aborted',
      targetType: 'gallery_upload_session',
      targetId: session.id,
      outcome: 'success',
      metadata: {
        gallery_id: session.galleryId,
        upload_id: session.id,
      },
    },
    dbClient,
  );

  log.info(
    {
      uploadId: session.id,
      galleryId: session.galleryId,
    },
    'Aborted gallery chunked upload and removed temp parts',
  );

  return {
    uploadId: session.id,
    galleryId: session.galleryId,
    status: 'aborted',
  };
}

/**
 * Validates and strips EXIF/GPS/XMP metadata from a client-captured JPEG/WebP
 * video poster via `exif-strip.ts`, stores it under `galleries/<galleryId>/poster/`,
 * and updates `gallery_assets.storage_key_poster`.
 */
export async function uploadGalleryPoster(
  options: UploadGalleryPosterOptions,
): Promise<UploadGalleryPosterResult> {
  assertOwnerAuth(options.auth);

  const dbClient = options.client ?? defaultDb;
  const now = options.now ?? new Date();
  const log = options.logger ?? defaultLogger;

  const [asset] = await dbClient
    .select({
      id: galleryAssets.id,
      galleryId: galleryAssets.galleryId,
      mediaType: galleryAssets.mediaType,
      storageKeyPoster: galleryAssets.storageKeyPoster,
      galleryStatus: galleries.status,
    })
    .from(galleryAssets)
    .innerJoin(galleries, eq(galleryAssets.galleryId, galleries.id))
    .where(
      and(eq(galleryAssets.id, options.assetId), eq(galleryAssets.galleryId, options.galleryId)),
    )
    .limit(1);

  if (!asset) {
    throw new GalleryUploadNotFoundError('Gallery asset not found');
  }

  if (asset.galleryStatus === 'archived') {
    throw new GalleryUploadConflictError('Cannot upload poster for an archived gallery');
  }

  if (asset.mediaType !== 'video') {
    throw new GalleryUploadValidationError(
      'Poster upload is only permitted for video assets',
      'POSTER_ONLY_FOR_VIDEO',
    );
  }

  const sanitized = stripPosterImageBuffer(options.posterBuffer);

  const posterKey = buildGalleryAssetStorageKey(
    asset.galleryId,
    'poster',
    asset.id,
    sanitized.extension,
  );
  const driver = resolveGalleryStorageDriver({
    mediaType: 'image',
    driver: options.driver,
    storageDir: options.storageDir,
  });

  await driver.putObject(posterKey, sanitized.sanitizedBuffer);
  if (asset.storageKeyPoster && asset.storageKeyPoster !== posterKey) {
    await driver.deleteObject(asset.storageKeyPoster).catch(noop);
  }

  await dbClient
    .update(galleryAssets)
    .set({
      storageKeyPoster: posterKey,
      exifStripped: true,
      updatedAt: now,
    })
    .where(eq(galleryAssets.id, asset.id));

  await audit(
    {
      actorType: 'owner',
      actorId: options.auth.user.id,
      action: 'gallery.poster_uploaded',
      targetType: 'gallery_asset',
      targetId: asset.id,
      outcome: 'success',
      metadata: {
        gallery_id: asset.galleryId,
        asset_id: asset.id,
        mime_type: sanitized.mimeType,
        byte_size: sanitized.byteSize,
        exif_stripped: true,
      },
    },
    dbClient,
  );

  log.info(
    {
      galleryId: asset.galleryId,
      assetId: asset.id,
      byteSize: sanitized.byteSize,
    },
    'Uploaded EXIF-stripped video poster',
  );

  return {
    assetId: asset.id,
    galleryId: asset.galleryId,
    storageKeyPoster: posterKey,
    mimeType: sanitized.mimeType as 'image/jpeg' | 'image/webp',
    byteSize: sanitized.byteSize,
    exifStripped: true,
  };
}
