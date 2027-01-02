import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

const mockCookiesStore = new Map<string, string>();
const mockHeadersStore = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesStore.get(name);
        return val ? { name, value: val } : undefined;
      },
      set: (name: string, value: string) => {
        mockCookiesStore.set(name, value);
      },
      delete: (name: string) => {
        mockCookiesStore.delete(name);
      },
    }),
  headers: () =>
    Promise.resolve({
      get: (name: string) => mockHeadersStore.get(name.toLowerCase()) ?? null,
    }),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { clients } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import {
  galleries,
  galleryAssets,
  galleryCollections,
  galleryUploadSessions,
} from '@/server/db/schema/galleries';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { createApiKey } from '@/server/auth/api-keys';
import { generateUuidV7 } from '@/lib/id';
import { resolveGalleryStorageDriver } from '@/server/galleries/storage';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageValidationError,
} from '@/server/storage/driver';
import {
  mapGalleryUploadErrorResponse,
  verifyGalleryUploadSameOrigin,
} from '@/server/galleries/upload-route-helpers';
import { GALLERY_POSTER_MAX_BYTES } from '@/server/galleries/upload-schema';
import {
  GalleryUploadConflictError,
  GalleryUploadForbiddenError,
  GalleryUploadNotFoundError,
  GalleryUploadQuotaExceededError,
  GalleryUploadStorageError,
  GalleryUploadTooLargeError,
  GalleryUploadUnsupportedTypeError,
  GalleryUploadValidationError,
  abortGalleryUpload,
  assertGalleryUploadSessionAcceptingChunk,
  completeGalleryUpload,
  initGalleryUpload,
  readBoundedPosterBody,
  readBoundedRequestBody,
  receiveGalleryUploadChunk,
  uploadGalleryPoster,
} from '@/server/galleries/uploads';
import { POST as initUploadRoute } from '@/app/api/galleries/[id]/uploads/route';
import { PUT as putChunkRoute } from '@/app/api/galleries/[id]/uploads/[uploadId]/chunks/[index]/route';
import {
  GET as getUploadStatusRoute,
  DELETE as deleteUploadRoute,
} from '@/app/api/galleries/[id]/uploads/[uploadId]/route';
import { POST as completeUploadRoute } from '@/app/api/galleries/[id]/uploads/[uploadId]/complete/route';
import { POST as uploadPosterRoute } from '@/app/api/galleries/[id]/assets/[assetId]/poster/route';

function sha256Hex(buf: Uint8Array | Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function assertSecurityHeaders(response: Response): void {
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
}

describe('TASK-0120: Resumable Chunked Upload Backend & Owner Routes Integration Tests', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let tmpStorageDir: string;
  let ownerUserId: string;
  let ownerSessionToken: string;
  let clientSessionToken: string;
  let nonAdminApiKey: string;
  let galleryId: string;
  let otherGalleryId: string;
  let collectionId: string;
  let otherCollectionId: string;

  const origStorageDir = process.env.STORAGE_LOCAL_DIR;
  const origStorageDriver = process.env.STORAGE_DRIVER;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-task0120-'));
    process.env.STORAGE_LOCAL_DIR = tmpStorageDir;
    process.env.STORAGE_DRIVER = 'local';

    mockCookiesStore.clear();
    mockHeadersStore.clear();

    const [owner] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Studio Owner',
        email: 'owner@example.org',
        role: 'owner',
        emailVerified: true,
      })
      .returning();
    if (!owner) throw new Error('Owner creation failed');
    ownerUserId = owner.id;
    ownerSessionToken = (await createSession(ownerUserId, dbClient)).token;

    const [nonOwner] = await dbClient
      .insert(user)
      .values({
        id: generateUuidV7(),
        name: 'Client User',
        email: 'client@example.com',
        role: 'client',
        emailVerified: true,
      })
      .returning();
    if (!nonOwner) throw new Error('Client user creation failed');
    clientSessionToken = (await createSession(nonOwner.id, dbClient)).token;

    nonAdminApiKey = (
      await createApiKey({
        userId: ownerUserId,
        name: 'Read-only key',
        scopes: ['clients:read'],
        client: dbClient,
      })
    ).apiKey;

    const [client] = await dbClient
      .insert(clients)
      .values({
        id: generateUuidV7(),
        kind: 'person',
        displayName: 'Maya & Jonas Weber',
        preferredLocale: 'en',
      })
      .returning();
    if (!client) throw new Error('Client creation failed');

    const [stage] = await dbClient
      .insert(pipelineStages)
      .values({
        id: generateUuidV7(),
        key: 'delivery',
        name: 'Delivery',
        category: 'review',
        position: 50,
      })
      .returning();
    if (!stage) throw new Error('Stage creation failed');

    const [project] = await dbClient
      .insert(projects)
      .values({
        id: generateUuidV7(),
        clientId: client.id,
        title: 'Weber Wedding',
        projectTypeKey: 'wedding',
        stageId: stage.id,
      })
      .returning();
    if (!project) throw new Error('Project creation failed');

    const [g1] = await dbClient
      .insert(galleries)
      .values({
        id: generateUuidV7(),
        projectId: project.id,
        clientId: client.id,
        title: 'Main Wedding Gallery',
        shareTokenHash: 'a'.repeat(64),
        status: 'draft',
      })
      .returning();
    const [g2] = await dbClient
      .insert(galleries)
      .values({
        id: generateUuidV7(),
        projectId: project.id,
        clientId: client.id,
        title: 'Secondary Gallery',
        shareTokenHash: 'b'.repeat(64),
        status: 'draft',
      })
      .returning();
    if (!g1 || !g2) throw new Error('Gallery creation failed');
    galleryId = g1.id;
    otherGalleryId = g2.id;

    const [c1] = await dbClient
      .insert(galleryCollections)
      .values({
        id: generateUuidV7(),
        galleryId,
        title: 'Ceremony',
        position: 0,
      })
      .returning();
    const [c2] = await dbClient
      .insert(galleryCollections)
      .values({
        id: generateUuidV7(),
        galleryId: otherGalleryId,
        title: 'Other Collection',
        position: 0,
      })
      .returning();
    if (!c1 || !c2) throw new Error('Collection creation failed');
    collectionId = c1.id;
    otherCollectionId = c2.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb.destroy();
    if (origStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = origStorageDir;
    if (origStorageDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = origStorageDriver;
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  it('AC-1: rejects unauthenticated and non-owner requests on all 5 upload/poster endpoints without touching DB or storage', async () => {
    const fakeUploadId = generateUuidV7();
    const fakeAssetId = generateUuidV7();

    const invokeAll = async (headers: Record<string, string>) => {
      const r1 = await initUploadRoute(
        new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            originalFilename: 'photo.jpg',
            declaredMimeType: 'image/jpeg',
            totalBytes: 1024,
          }),
        }),
        { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
      );

      const chunk = Buffer.from('test-chunk');
      const r2 = await putChunkRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/uploads/${fakeUploadId}/chunks/0`,
          {
            method: 'PUT',
            headers: {
              ...headers,
              'x-chunk-sha256': sha256Hex(chunk),
            },
            body: new Uint8Array(chunk),
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, uploadId: fakeUploadId, index: '0' }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );

      const r3 = await getUploadStatusRoute(
        new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${fakeUploadId}`, {
          method: 'GET',
          headers,
        }),
        {
          params: Promise.resolve({ id: galleryId, uploadId: fakeUploadId }),
          client: dbClient,
        },
      );

      const r4 = await deleteUploadRoute(
        new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${fakeUploadId}`, {
          method: 'DELETE',
          headers,
        }),
        {
          params: Promise.resolve({ id: galleryId, uploadId: fakeUploadId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );

      const r5 = await completeUploadRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/uploads/${fakeUploadId}/complete`,
          {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: '{}',
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, uploadId: fakeUploadId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );

      const r6 = await uploadPosterRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/assets/${fakeAssetId}/poster`,
          {
            method: 'POST',
            headers: { ...headers, 'content-type': 'image/jpeg' },
            body: new Uint8Array([0xff, 0xd8, 0xff]),
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, assetId: fakeAssetId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );

      return [r1, r2, r3, r4, r5, r6];
    };

    // 1. Unauthenticated -> 401
    mockCookiesStore.clear();
    for (const res of await invokeAll({})) {
      expect(res.status).toBe(401);
      assertSecurityHeaders(res);
    }

    // 2. Non-owner client session -> 403
    for (const res of await invokeAll({
      cookie: `${SESSION_COOKIE_NAME}=${clientSessionToken}`,
    })) {
      expect(res.status).toBe(403);
      assertSecurityHeaders(res);
    }

    // 3. Owner API key lacking admin/* scope -> 403
    for (const res of await invokeAll({
      authorization: `Bearer ${nonAdminApiKey}`,
    })) {
      expect(res.status).toBe(403);
      assertSecurityHeaders(res);
    }

    expect(await dbClient.select().from(galleryUploadSessions)).toHaveLength(0);
    expect(await dbClient.select().from(galleryAssets)).toHaveLength(0);
    expect(await fs.readdir(tmpStorageDir)).toHaveLength(0);
  });

  it('AC-2: uploads multi-chunk synthetic JPEG and MP4 with resume check, reassembles with exact SHA-256, creates pending gallery_assets, and removes temp parts', async () => {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const jpegBuffer = await sharp({
      create: {
        width: 160,
        height: 120,
        channels: 3,
        background: { r: 20, g: 110, b: 190 },
      },
    })
      .jpeg({ quality: 90 })
      .toBuffer();

    const jpegChunkSize = Math.ceil(jpegBuffer.byteLength / 2);
    const jpegChunk0 = jpegBuffer.subarray(0, jpegChunkSize);
    const jpegChunk1 = jpegBuffer.subarray(jpegChunkSize);

    const sessionOrigin = { origin: 'http://localhost' };

    // 1. Init JPEG upload with traversal-like filename (must be sanitized and never used in storage key)
    const initJpegRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: '../../client/ceremony-01.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: jpegBuffer.byteLength,
          collectionId,
          chunkSizeBytes: jpegChunkSize,
        }),
      }),
      {
        params: Promise.resolve({ id: galleryId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(initJpegRes.status).toBe(201);
    assertSecurityHeaders(initJpegRes);
    const jpegInitBody = (await initJpegRes.json()) as {
      uploadId: string;
      chunkSizeBytes: number;
      totalChunks: number;
    };
    expect(jpegInitBody.totalChunks).toBe(2);
    expect(jpegInitBody.chunkSizeBytes).toBe(jpegChunkSize);

    // 2. PUT chunk 0
    const putJpeg0 = await putChunkRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${jpegInitBody.uploadId}/chunks/0`,
        {
          method: 'PUT',
          headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(jpegChunk0) },
          body: new Uint8Array(jpegChunk0),
        },
      ),
      {
        params: Promise.resolve({
          id: galleryId,
          uploadId: jpegInitBody.uploadId,
          index: '0',
        }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(putJpeg0.status).toBe(200);
    assertSecurityHeaders(putJpeg0);

    // 3. GET resume check
    const statusRes = await getUploadStatusRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${jpegInitBody.uploadId}`,
        { method: 'GET' },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: jpegInitBody.uploadId }),
        client: dbClient,
      },
    );
    expect(statusRes.status).toBe(200);
    assertSecurityHeaders(statusRes);
    const statusBody = (await statusRes.json()) as {
      status: string;
      totalChunks: number;
      receivedChunkIndices: number[];
    };
    expect(statusBody.status).toBe('uploading');
    expect(statusBody.totalChunks).toBe(2);
    expect(statusBody.receivedChunkIndices).toEqual([0]);

    // 4. PUT chunk 1
    const putJpeg1 = await putChunkRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${jpegInitBody.uploadId}/chunks/1`,
        {
          method: 'PUT',
          headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(jpegChunk1) },
          body: new Uint8Array(jpegChunk1),
        },
      ),
      {
        params: Promise.resolve({
          id: galleryId,
          uploadId: jpegInitBody.uploadId,
          index: '1',
        }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(putJpeg1.status).toBe(200);

    // 5. POST complete
    const completeJpegRes = await completeUploadRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${jpegInitBody.uploadId}/complete`,
        {
          method: 'POST',
          headers: { ...sessionOrigin, 'content-type': 'application/json' },
          body: JSON.stringify({ width: 160, height: 120 }),
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: jpegInitBody.uploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(completeJpegRes.status).toBe(201);
    assertSecurityHeaders(completeJpegRes);
    const jpegCompleteBody = (await completeJpegRes.json()) as {
      assetId: string;
      sha256: string;
      storageKeyOriginal: string;
      derivativesStatus: string;
    };
    expect(jpegCompleteBody.sha256).toBe(sha256Hex(jpegBuffer));
    expect(jpegCompleteBody.derivativesStatus).toBe('pending');
    expect(jpegCompleteBody.storageKeyOriginal).toBe(
      `galleries/${galleryId}/orig/${jpegCompleteBody.assetId}.jpg`,
    );

    const [jpegSession] = await dbClient
      .select()
      .from(galleryUploadSessions)
      .where(eq(galleryUploadSessions.id, jpegInitBody.uploadId));
    expect(jpegSession?.status).toBe('completed');
    expect(jpegSession?.originalFilename).toBe('ceremony-01.jpg');

    const [jpegAsset] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, jpegCompleteBody.assetId));
    expect(jpegAsset?.derivativesStatus).toBe('pending');
    expect(jpegAsset?.originalFilename).toBe('ceremony-01.jpg');
    expect(jpegAsset?.collectionId).toBe(collectionId);
    expect(jpegAsset?.sha256).toBe(sha256Hex(jpegBuffer));

    const driver = resolveGalleryStorageDriver({ mediaType: 'video', storageDir: tmpStorageDir });
    const storedJpeg = await driver.getObject(jpegCompleteBody.storageKeyOriginal);
    expect(storedJpeg.equals(jpegBuffer)).toBe(true);

    // Temp parts dir must be cleaned up
    await expect(
      fs.stat(path.join(tmpStorageDir, jpegSession?.tempPrefix ?? 'missing')),
    ).rejects.toThrow();

    // 6. Multi-chunk synthetic MP4 upload
    const mp4Buffer = Buffer.concat([
      Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00,
        0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
      ]),
      Buffer.alloc(400, 0x42),
    ]);
    const mp4ChunkSize = 256;
    const mp4Chunk0 = mp4Buffer.subarray(0, mp4ChunkSize);
    const mp4Chunk1 = mp4Buffer.subarray(mp4ChunkSize);

    const initMp4Res = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'highlight-reel.mp4',
          declaredMimeType: 'video/mp4',
          totalBytes: mp4Buffer.byteLength,
          durationSeconds: 45,
          chunkSizeBytes: mp4ChunkSize,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initMp4Res.status).toBe(201);
    const mp4InitBody = (await initMp4Res.json()) as { uploadId: string };

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${mp4InitBody.uploadId}/chunks/0`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(mp4Chunk0) },
              body: new Uint8Array(mp4Chunk0),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: mp4InitBody.uploadId, index: '0' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${mp4InitBody.uploadId}/chunks/1`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(mp4Chunk1) },
              body: new Uint8Array(mp4Chunk1),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: mp4InitBody.uploadId, index: '1' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    const completeMp4Res = await completeUploadRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${mp4InitBody.uploadId}/complete`,
        {
          method: 'POST',
          headers: { ...sessionOrigin, 'content-type': 'application/json' },
          body: JSON.stringify({ durationSeconds: 45 }),
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: mp4InitBody.uploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(completeMp4Res.status).toBe(201);
    const mp4CompleteBody = (await completeMp4Res.json()) as {
      assetId: string;
      sha256: string;
      storageKeyOriginal: string;
      derivativesStatus: string;
    };
    expect(mp4CompleteBody.sha256).toBe(sha256Hex(mp4Buffer));
    expect(mp4CompleteBody.derivativesStatus).toBe('pending');
    expect((await driver.getObject(mp4CompleteBody.storageKeyOriginal)).equals(mp4Buffer)).toBe(
      true,
    );
  });

  it('AC-3: rejects corrupt SHA-256, oversized chunks, SVG/HTML polyglots, missing chunks, quota/limit overflows, expired sessions, and cross-gallery IDOR', async () => {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const sessionOrigin = { origin: 'http://localhost' };

    // 1. Cross-gallery collectionId IDOR rejected
    const badCollectionRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: 1024,
          collectionId: otherCollectionId,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(badCollectionRes.status).toBe(404);

    // 2. Exceeds GALLERY_MAX_IMAGE_BYTES -> 413
    const tooLargeImageRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'huge.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: 2_000_000,
        }),
      }),
      {
        params: Promise.resolve({ id: galleryId }),
        client: dbClient,
        storageDir: tmpStorageDir,
        maxImageBytes: 1_048_576,
      },
    );
    expect(tooLargeImageRes.status).toBe(413);

    // 3. Exceeds GALLERY_STORAGE_QUOTA_BYTES -> 413
    const quotaExceededRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'over-quota.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: 5_000,
        }),
      }),
      {
        params: Promise.resolve({ id: galleryId }),
        client: dbClient,
        storageDir: tmpStorageDir,
        quotaBytes: 4_096,
      },
    );
    expect(quotaExceededRes.status).toBe(413);

    // 4. SVG/HTML masquerading as .jpg -> 415 on chunk 0
    const svgPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const initSvgRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'masquerade.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: svgPayload.byteLength,
          chunkSizeBytes: svgPayload.byteLength,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initSvgRes.status).toBe(201);
    const { uploadId: svgUploadId } = (await initSvgRes.json()) as { uploadId: string };

    const putSvgChunk = await putChunkRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${svgUploadId}/chunks/0`,
        {
          method: 'PUT',
          headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(svgPayload) },
          body: new Uint8Array(svgPayload),
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: svgUploadId, index: '0' }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(putSvgChunk.status).toBe(415);

    // 5. Corrupt X-Chunk-Sha256, chunk > chunkSizeBytes (413), missing middle chunk (409), missing etag (409)
    const validJpeg = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .jpeg()
      .toBuffer();
    const chunkLen = Math.ceil(validJpeg.byteLength / 3);
    const c0 = validJpeg.subarray(0, chunkLen);
    const c1 = validJpeg.subarray(chunkLen, chunkLen * 2);
    const c2 = validJpeg.subarray(chunkLen * 2);

    const initMultiRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'multi.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: validJpeg.byteLength,
          chunkSizeBytes: chunkLen,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initMultiRes.status).toBe(201);
    const { uploadId: multiId } = (await initMultiRes.json()) as { uploadId: string };

    // Corrupt SHA-256 -> 400
    const badHashRes = await putChunkRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/0`, {
        method: 'PUT',
        headers: { ...sessionOrigin, 'x-chunk-sha256': 'f'.repeat(64) },
        body: new Uint8Array(c0),
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '0' }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(badHashRes.status).toBe(400);

    // Oversized chunk (> chunkSizeBytes) -> 413
    const oversizedChunk = Buffer.concat([c0, Buffer.alloc(64, 0x01)]);
    const overChunkRes = await putChunkRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/0`, {
        method: 'PUT',
        headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(oversizedChunk) },
        body: new Uint8Array(oversizedChunk),
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '0' }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(overChunkRes.status).toBe(413);

    // Upload chunk 0 and chunk 2 (skip middle chunk 1)
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/0`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(c0) },
              body: new Uint8Array(c0),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '0' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/2`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(c2) },
              body: new Uint8Array(c2),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '2' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    // Cross-gallery uploadId IDOR -> 404
    const crossGalleryRes = await getUploadStatusRoute(
      new NextRequest(`http://localhost/api/galleries/${otherGalleryId}/uploads/${multiId}`, {
        method: 'GET',
      }),
      { params: Promise.resolve({ id: otherGalleryId, uploadId: multiId }), client: dbClient },
    );
    expect(crossGalleryRes.status).toBe(404);

    // Missing middle chunk 1 on complete -> 409
    const missingChunkComplete = await completeUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${multiId}/complete`, {
        method: 'POST',
        headers: sessionOrigin,
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: multiId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(missingChunkComplete.status).toBe(409);

    // Upload chunk 1, then strip its etag in DB to verify TASK-0118 I1-S01 guard -> 409
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/1`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(c1) },
              body: new Uint8Array(c1),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '1' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    const [sessionBeforeCorrupt] = await dbClient
      .select()
      .from(galleryUploadSessions)
      .where(eq(galleryUploadSessions.id, multiId));
    const withoutEtag = (sessionBeforeCorrupt?.receivedChunksJson ?? []).map((c) =>
      c.index === 1 ? { index: c.index, byteSize: c.byteSize, sha256: c.sha256, etag: '' } : c,
    );
    await dbClient
      .update(galleryUploadSessions)
      .set({ receivedChunksJson: withoutEtag })
      .where(eq(galleryUploadSessions.id, multiId));

    const missingEtagComplete = await completeUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${multiId}/complete`, {
        method: 'POST',
        headers: sessionOrigin,
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: multiId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(missingEtagComplete.status).toBe(409);

    // 6. Expired upload session -> 409
    await dbClient
      .update(galleryUploadSessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(galleryUploadSessions.id, multiId));

    const expiredPut = await putChunkRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${multiId}/chunks/1`, {
        method: 'PUT',
        headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(c1) },
        body: new Uint8Array(c1),
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: multiId, index: '1' }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(expiredPut.status).toBe(409);

    // Zero orphaned gallery_assets created
    expect(await dbClient.select().from(galleryAssets)).toHaveLength(0);
  });

  it('AC-4: DELETE /api/galleries/[id]/uploads/[uploadId] transitions session to aborted and deletes temp part objects under temp_prefix', async () => {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const sessionOrigin = { origin: 'http://localhost' };

    const jpegBuf = await sharp({
      create: { width: 80, height: 80, channels: 3, background: { r: 200, g: 50, b: 50 } },
    })
      .jpeg()
      .toBuffer();
    const chunkSize = Math.ceil(jpegBuf.byteLength / 2);
    const chunk0 = jpegBuf.subarray(0, chunkSize);

    const initRes = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'aborted-photo.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: jpegBuf.byteLength,
          chunkSizeBytes: chunkSize,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initRes.status).toBe(201);
    const { uploadId } = (await initRes.json()) as { uploadId: string };

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${uploadId}/chunks/0`,
            {
              method: 'PUT',
              headers: { ...sessionOrigin, 'x-chunk-sha256': sha256Hex(chunk0) },
              body: new Uint8Array(chunk0),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId, index: '0' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(200);

    const [beforeDelete] = await dbClient
      .select()
      .from(galleryUploadSessions)
      .where(eq(galleryUploadSessions.id, uploadId));
    const tempDirPath = path.join(tmpStorageDir, beforeDelete?.tempPrefix ?? '');
    const filesBefore = await fs.readdir(tempDirPath);
    expect(filesBefore.length).toBeGreaterThan(0);

    const deleteRes = await deleteUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${uploadId}`, {
        method: 'DELETE',
        headers: sessionOrigin,
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(deleteRes.status).toBe(200);
    assertSecurityHeaders(deleteRes);
    const deleteBody = (await deleteRes.json()) as { status: string };
    expect(deleteBody.status).toBe('aborted');

    const [afterDelete] = await dbClient
      .select()
      .from(galleryUploadSessions)
      .where(eq(galleryUploadSessions.id, uploadId));
    expect(afterDelete?.status).toBe('aborted');

    await expect(fs.stat(tempDirPath)).rejects.toThrow();
    expect(await dbClient.select().from(galleryAssets)).toHaveLength(0);
  });

  it('AC-5: POST /api/galleries/[id]/assets/[assetId]/poster validates magic bytes, strips EXIF/GPS metadata, and updates storage_key_poster', async () => {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);
    const sessionOrigin = { origin: 'http://localhost' };

    const [client] = await dbClient.select().from(clients).limit(1);
    if (!client) throw new Error('Client missing');

    const videoAssetId = generateUuidV7();
    const imageAssetId = generateUuidV7();
    await dbClient.insert(galleryAssets).values([
      {
        id: videoAssetId,
        galleryId,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'ceremony-clip.mp4',
        mimeType: 'video/mp4',
        byteSize: 2048,
        sha256: 'c'.repeat(64),
        storageKeyOriginal: `galleries/${galleryId}/orig/${videoAssetId}.mp4`,
        derivativesStatus: 'pending',
      },
      {
        id: imageAssetId,
        galleryId,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'still-photo.jpg',
        mimeType: 'image/jpeg',
        byteSize: 1024,
        sha256: 'd'.repeat(64),
        storageKeyOriginal: `galleries/${galleryId}/orig/${imageAssetId}.jpg`,
        derivativesStatus: 'ready',
      },
    ]);

    const posterWithExif = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 30, g: 60, b: 90 } },
    })
      .jpeg({ quality: 85 })
      .withExif({
        IFD0: { Make: 'SecretCameraModel' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '52/1 31/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '13/1 24/1 0/1',
        },
      })
      .toBuffer();

    expect(posterWithExif.includes(Buffer.from('SecretCameraModel'))).toBe(true);

    // Reject SVG masquerading as poster -> 415
    const badPosterRes = await uploadPosterRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/assets/${videoAssetId}/poster`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'image/jpeg' },
        body: Buffer.from('<svg><script>alert(1)</script></svg>'),
      }),
      {
        params: Promise.resolve({ id: galleryId, assetId: videoAssetId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(badPosterRes.status).toBe(415);

    // Reject poster on image asset -> 400
    const imageAssetRes = await uploadPosterRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/assets/${imageAssetId}/poster`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'image/jpeg' },
        body: new Uint8Array(posterWithExif),
      }),
      {
        params: Promise.resolve({ id: galleryId, assetId: imageAssetId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(imageAssetRes.status).toBe(400);

    // Valid JPEG poster with EXIF/GPS -> stripped and saved
    const posterRes = await uploadPosterRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/assets/${videoAssetId}/poster`, {
        method: 'POST',
        headers: { ...sessionOrigin, 'content-type': 'image/jpeg' },
        body: new Uint8Array(posterWithExif),
      }),
      {
        params: Promise.resolve({ id: galleryId, assetId: videoAssetId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(posterRes.status).toBe(200);
    assertSecurityHeaders(posterRes);
    const posterBody = (await posterRes.json()) as {
      storageKeyPoster: string;
      exifStripped: boolean;
      mimeType: string;
    };
    expect(posterBody.storageKeyPoster).toBe(`galleries/${galleryId}/poster/${videoAssetId}.jpg`);
    expect(posterBody.exifStripped).toBe(true);
    expect(posterBody.mimeType).toBe('image/jpeg');

    const [updatedAsset] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, videoAssetId));
    expect(updatedAsset?.storageKeyPoster).toBe(posterBody.storageKeyPoster);
    expect(updatedAsset?.exifStripped).toBe(true);

    const driver = resolveGalleryStorageDriver({ mediaType: 'image', storageDir: tmpStorageDir });
    const storedPoster = await driver.getObject(posterBody.storageKeyPoster);
    expect(storedPoster.includes(Buffer.from('SecretCameraModel'))).toBe(false);
    const storedMeta = await sharp(storedPoster).metadata();
    expect(storedMeta.exif).toBeUndefined();

    // Replacing existing .jpg poster with multipart/form-data WebP poster cleans up old .jpg file
    const webpPoster = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 60, g: 120, b: 80 } },
    })
      .webp({ quality: 80 })
      .withExif({ IFD0: { Make: 'WebpCameraSecret' } })
      .toBuffer();

    const formData = new FormData();
    formData.append(
      'file',
      new Blob([new Uint8Array(webpPoster)], { type: 'image/webp' }),
      'poster.webp',
    );
    const multipartPosterRes = await uploadPosterRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/assets/${videoAssetId}/poster`, {
        method: 'POST',
        headers: sessionOrigin,
        body: formData,
      }),
      {
        params: Promise.resolve({ id: galleryId, assetId: videoAssetId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(multipartPosterRes.status).toBe(200);
    const multipartBody = (await multipartPosterRes.json()) as {
      storageKeyPoster: string;
      mimeType: string;
    };
    expect(multipartBody.storageKeyPoster).toBe(
      `galleries/${galleryId}/poster/${videoAssetId}.webp`,
    );
    expect(multipartBody.mimeType).toBe('image/webp');

    // Old .jpg poster removed and new .webp poster stripped
    await expect(driver.getObject(posterBody.storageKeyPoster)).rejects.toThrow();
    const storedWebp = await driver.getObject(multipartBody.storageKeyPoster);
    expect(storedWebp.includes(Buffer.from('WebpCameraSecret'))).toBe(false);
  });

  it('AC-2, AC-3, AC-4, AC-5: covers admin API key, inline base64 poster, route param/body bounds, error mapping, and idempotent abort/retry edge cases', async () => {
    mockCookiesStore.clear();
    const adminApiKey = (
      await createApiKey({
        userId: ownerUserId,
        name: 'Admin Upload Key',
        scopes: ['admin'],
        client: dbClient,
      })
    ).apiKey;
    const authHeader = { authorization: `Bearer ${adminApiKey}` };

    // 1. Invalid UUID path params & invalid headers on all 5 routes -> 400
    expect(
      (
        await initUploadRoute(
          new NextRequest('http://localhost/api/galleries/bad-uuid/uploads', {
            method: 'POST',
            headers: authHeader,
          }),
          { params: Promise.resolve({ id: 'bad-uuid' }), client: dbClient },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await initUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
            method: 'POST',
            headers: { ...authHeader, 'content-type': 'application/json' },
            body: '',
          }),
          { params: Promise.resolve({ id: galleryId }), client: dbClient },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await initUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
            method: 'POST',
            headers: { ...authHeader, 'content-type': 'application/json' },
            body: '{broken-json',
          }),
          { params: Promise.resolve({ id: galleryId }), client: dbClient },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${generateUuidV7()}/chunks/bad`,
            {
              method: 'PUT',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: generateUuidV7(), index: 'bad' }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${generateUuidV7()}/chunks/0`,
            {
              method: 'PUT',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: generateUuidV7(), index: '0' }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await getUploadStatusRoute(
          new NextRequest(`http://localhost/api/galleries/bad-uuid/uploads/${generateUuidV7()}`, {
            method: 'GET',
            headers: authHeader,
          }),
          {
            params: Promise.resolve({ id: 'bad-uuid', uploadId: generateUuidV7() }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await deleteUploadRoute(
          new NextRequest(`http://localhost/api/galleries/bad-uuid/uploads/${generateUuidV7()}`, {
            method: 'DELETE',
            headers: authHeader,
          }),
          {
            params: Promise.resolve({ id: 'bad-uuid', uploadId: generateUuidV7() }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await completeUploadRoute(
          new NextRequest(
            `http://localhost/api/galleries/bad-uuid/uploads/${generateUuidV7()}/complete`,
            {
              method: 'POST',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: 'bad-uuid', uploadId: generateUuidV7() }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/bad-uuid/assets/${generateUuidV7()}/poster`,
            {
              method: 'POST',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: 'bad-uuid', assetId: generateUuidV7() }),
            client: dbClient,
          },
        )
      ).status,
    ).toBe(400);

    // 2. Non-existent gallery, archived gallery, and too-many-chunks checks
    const missingGalleryId = generateUuidV7();
    expect(
      (
        await initUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${missingGalleryId}/uploads`, {
            method: 'POST',
            headers: { ...authHeader, 'content-type': 'application/json' },
            body: JSON.stringify({
              originalFilename: 'photo.jpg',
              declaredMimeType: 'image/jpeg',
              totalBytes: 1024,
            }),
          }),
          {
            params: Promise.resolve({ id: missingGalleryId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(404);

    // Too many chunks (> 10_000) -> 400
    expect(
      (
        await initUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
            method: 'POST',
            headers: { ...authHeader, 'content-type': 'application/json' },
            body: JSON.stringify({
              originalFilename: 'photo.jpg',
              declaredMimeType: 'image/jpeg',
              totalBytes: 200_000,
              chunkSizeBytes: 16,
            }),
          }),
          {
            params: Promise.resolve({ id: galleryId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    // Archived gallery -> 409
    await dbClient
      .update(galleries)
      .set({ status: 'archived' })
      .where(eq(galleries.id, otherGalleryId));
    expect(
      (
        await initUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${otherGalleryId}/uploads`, {
            method: 'POST',
            headers: { ...authHeader, 'content-type': 'application/json' },
            body: JSON.stringify({
              originalFilename: 'photo.jpg',
              declaredMimeType: 'image/jpeg',
              totalBytes: 1024,
            }),
          }),
          {
            params: Promise.resolve({ id: otherGalleryId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(409);

    // 3. Complete WebM upload via Admin API key with inline data:image/webp;base64 poster & empty ETag rejection
    const webmPayload = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
      Buffer.alloc(100, 0x11),
    ]);
    const posterJpeg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 40, b: 140 } },
    })
      .jpeg()
      .toBuffer();

    const initWebm = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { ...authHeader, 'content-type': 'application/json' },
        body: JSON.stringify({
          originalFilename: 'clip.webm',
          declaredMimeType: 'video/webm',
          totalBytes: webmPayload.byteLength,
          chunkSizeBytes: webmPayload.byteLength,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initWebm.status).toBe(201);
    const { uploadId: webmUploadId } = (await initWebm.json()) as { uploadId: string };

    // Out-of-bounds chunk index -> 400
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/chunks/1`,
            {
              method: 'PUT',
              headers: { ...authHeader, 'x-chunk-sha256': sha256Hex(webmPayload) },
              body: new Uint8Array(webmPayload),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId, index: '1' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    // Wrong chunk byte length -> 400
    const shortChunk = webmPayload.subarray(0, 32);
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/chunks/0`,
            {
              method: 'PUT',
              headers: { ...authHeader, 'x-chunk-sha256': sha256Hex(shortChunk) },
              body: new Uint8Array(shortChunk),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId, index: '0' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    // Content-Length > chunkSizeBytes -> 413
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/chunks/0`,
            {
              method: 'PUT',
              headers: {
                ...authHeader,
                'x-chunk-sha256': sha256Hex(webmPayload),
                'content-length': String(webmPayload.byteLength + 100),
              },
              body: new Uint8Array(webmPayload),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId, index: '0' }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(413);

    // Driver returning empty etag -> 500
    const realDriver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });
    const emptyEtagDriver = {
      ...realDriver,
      uploadPart: () => Promise.resolve({ etag: '   ' }),
    };
    expect(
      (
        await putChunkRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/chunks/0`,
            {
              method: 'PUT',
              headers: { ...authHeader, 'x-chunk-sha256': sha256Hex(webmPayload) },
              body: new Uint8Array(webmPayload),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId, index: '0' }),
            client: dbClient,
            driver: emptyEtagDriver,
          },
        )
      ).status,
    ).toBe(500);

    // Upload valid chunk 0 and idempotently re-upload chunk 0
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        (
          await putChunkRoute(
            new NextRequest(
              `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/chunks/0`,
              {
                method: 'PUT',
                headers: { ...authHeader, 'x-chunk-sha256': sha256Hex(webmPayload) },
                body: new Uint8Array(webmPayload),
              },
            ),
            {
              params: Promise.resolve({ id: galleryId, uploadId: webmUploadId, index: '0' }),
              client: dbClient,
              storageDir: tmpStorageDir,
            },
          )
        ).status,
      ).toBe(200);
    }

    // SVG data URI poster on complete -> 415 (keep session? Note failed complete marks session failed, so test invalid complete on a separate upload or complete valid now!)
    const validComplete = await completeUploadRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/complete`,
        {
          method: 'POST',
          headers: { ...authHeader, 'content-type': 'application/json' },
          body: JSON.stringify({
            durationSeconds: 12,
            posterBase64: `data:image/jpeg;base64,${posterJpeg.toString('base64')}`,
          }),
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: webmUploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(validComplete.status).toBe(201);
    const completedWebm = (await validComplete.json()) as {
      storageKeyPoster: string | null;
      durationSeconds: number | null;
    };
    expect(completedWebm.storageKeyPoster).toBe(
      `galleries/${galleryId}/poster/${webmUploadId}.jpg`,
    );
    expect(completedWebm.durationSeconds).toBe(12);

    // Cannot abort or re-complete an already completed session -> 409
    expect(
      (
        await deleteUploadRoute(
          new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}`, {
            method: 'DELETE',
            headers: authHeader,
          }),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(409);

    expect(
      (
        await completeUploadRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${webmUploadId}/complete`,
            {
              method: 'POST',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(409);

    // 4. Poster route validation edges: non-existent asset (404), empty body (400), missing multipart field (400), truncated JPEG (400), oversized content-length (413)
    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/assets/${generateUuidV7()}/poster`,
            {
              method: 'POST',
              headers: authHeader,
              body: new Uint8Array(posterJpeg),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, assetId: generateUuidV7() }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/assets/${webmUploadId}/poster`,
            {
              method: 'POST',
              headers: authHeader,
              body: new Uint8Array(0),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, assetId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    const emptyForm = new FormData();
    emptyForm.append('other', 'value');
    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/assets/${webmUploadId}/poster`,
            {
              method: 'POST',
              headers: authHeader,
              body: emptyForm,
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, assetId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/assets/${webmUploadId}/poster`,
            {
              method: 'POST',
              headers: authHeader,
              body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, assetId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await uploadPosterRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/assets/${webmUploadId}/poster`,
            {
              method: 'POST',
              headers: {
                ...authHeader,
                'content-length': String(GALLERY_POSTER_MAX_BYTES + 1),
              },
              body: new Uint8Array(posterJpeg),
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, assetId: webmUploadId }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(413);

    // 5. Idempotent abort & abort non-existent session -> 404
    expect(
      (
        await deleteUploadRoute(
          new NextRequest(
            `http://localhost/api/galleries/${galleryId}/uploads/${generateUuidV7()}`,
            {
              method: 'DELETE',
              headers: authHeader,
            },
          ),
          {
            params: Promise.resolve({ id: galleryId, uploadId: generateUuidV7() }),
            client: dbClient,
            storageDir: tmpStorageDir,
          },
        )
      ).status,
    ).toBe(404);

    // 6. Error mapping helper branches
    expect(
      mapGalleryUploadErrorResponse(
        new InvalidStorageKeyError('bad key'),
        { galleryId },
        'fallback',
      ).status,
    ).toBe(400);
    expect(
      mapGalleryUploadErrorResponse(
        new StorageObjectNotFoundError('missing'),
        { galleryId },
        'fallback',
      ).status,
    ).toBe(404);
    expect(
      mapGalleryUploadErrorResponse(
        new StorageValidationError('invalid'),
        { galleryId },
        'fallback',
      ).status,
    ).toBe(400);
    expect(
      mapGalleryUploadErrorResponse(new Error('unexpected'), { galleryId }, 'fallback').status,
    ).toBe(500);
  });

  it('AC-2, AC-3, AC-4, AC-5: exercises bounded stream readers, env quota resolution, assembly failure rollback, and direct service guards', async () => {
    const ownerAuth = {
      user: {
        id: ownerUserId,
        name: 'Studio Owner',
        email: 'owner@example.org',
        role: 'owner',
        emailVerified: true,
        image: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        mfaEnabled: false,
        mfaPostponedUntil: null,
      },
      authType: 'session' as const,
      scopes: ['*'],
    };
    const nonOwnerAuth = {
      ...ownerAuth,
      user: { ...ownerAuth.user, role: 'client' },
    };

    // 1. Non-owner rejected at service layer (defense in depth)
    await expect(
      initGalleryUpload({
        galleryId,
        auth: nonOwnerAuth,
        input: { originalFilename: 'a.jpg', declaredMimeType: 'image/jpeg', totalBytes: 100 },
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadForbiddenError);

    await expect(
      assertGalleryUploadSessionAcceptingChunk({
        galleryId,
        uploadId: generateUuidV7(),
        chunkIndex: 0,
        auth: ownerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadNotFoundError);

    // 2. Bounded stream reader: streaming > maxBytes without Content-Length, and null body fallback
    const streamOverLimit = new Request('http://localhost/chunk', {
      method: 'PUT',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(64));
          controller.enqueue(new Uint8Array(64));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    await expect(readBoundedRequestBody(streamOverLimit, 100)).rejects.toThrow(
      GalleryUploadTooLargeError,
    );

    await expect(
      readBoundedRequestBody(new Request('http://localhost/x', { method: 'POST' }), 0),
    ).rejects.toThrow(GalleryUploadValidationError);

    const fakeNullBodyReq = {
      headers: new Headers(),
      body: null,
      arrayBuffer: () => Promise.resolve(new Uint8Array(128).buffer),
    } as unknown as Request;
    await expect(readBoundedRequestBody(fakeNullBodyReq, 64)).rejects.toThrow(
      GalleryUploadTooLargeError,
    );

    // 3. readBoundedPosterBody edge cases
    await expect(
      readBoundedPosterBody(
        new Request('http://localhost/poster', {
          method: 'POST',
          headers: {
            'content-type': 'multipart/form-data; boundary=abc',
            'content-length': String(GALLERY_POSTER_MAX_BYTES + 100_000),
          },
          body: 'x',
        }),
        GALLERY_POSTER_MAX_BYTES,
      ),
    ).rejects.toThrow(GalleryUploadTooLargeError);

    await expect(
      readBoundedPosterBody(
        new Request('http://localhost/poster', {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=abc' },
          body: 'invalid-multipart-body',
        }),
        GALLERY_POSTER_MAX_BYTES,
      ),
    ).rejects.toThrow(GalleryUploadValidationError);

    const oversizedForm = new FormData();
    oversizedForm.append(
      'poster',
      new Blob([new Uint8Array(32)], { type: 'image/jpeg' }),
      'poster.jpg',
    );
    await expect(
      readBoundedPosterBody(
        new Request('http://localhost/poster', {
          method: 'POST',
          body: oversizedForm,
        }),
        16,
      ),
    ).rejects.toThrow(GalleryUploadTooLargeError);

    // 4. Env quota resolution + S3 tempPrefix branch
    const origQuota = process.env.GALLERY_STORAGE_QUOTA_BYTES;
    const origDriver = process.env.STORAGE_DRIVER;
    try {
      process.env.GALLERY_STORAGE_QUOTA_BYTES = '500';
      await expect(
        initGalleryUpload({
          galleryId,
          auth: ownerAuth,
          input: {
            originalFilename: 'env-quota.jpg',
            declaredMimeType: 'image/jpeg',
            totalBytes: 600,
          },
          client: dbClient,
          storageDir: tmpStorageDir,
        }),
      ).rejects.toThrow(GalleryUploadQuotaExceededError);

      delete process.env.GALLERY_STORAGE_QUOTA_BYTES;
      const baseLocalDriver = resolveGalleryStorageDriver({
        mediaType: 'image',
        storageDir: tmpStorageDir,
      });
      process.env.STORAGE_DRIVER = 's3';
      const mockS3Driver = {
        ...baseLocalDriver,
        createMultipartUpload: () => Promise.resolve('s3/upload+id=with/special+chars'),
        abortMultipartUpload: () => Promise.resolve(undefined),
        deletePrefix: () => Promise.resolve(0),
      };
      const s3Init = await initGalleryUpload({
        galleryId,
        auth: ownerAuth,
        input: { originalFilename: 's3.jpg', declaredMimeType: 'image/jpeg', totalBytes: 256 },
        client: dbClient,
        driver: mockS3Driver,
      });
      const [s3Session] = await dbClient
        .select()
        .from(galleryUploadSessions)
        .where(eq(galleryUploadSessions.id, s3Init.uploadId));
      expect(s3Session?.tempPrefix).toBe(`galleries/uploads/${s3Init.uploadId}/`);
      await abortGalleryUpload({
        galleryId,
        uploadId: s3Init.uploadId,
        auth: ownerAuth,
        client: dbClient,
        driver: mockS3Driver,
      });
      // Idempotent second abort returns aborted
      const secondAbort = await abortGalleryUpload({
        galleryId,
        uploadId: s3Init.uploadId,
        auth: ownerAuth,
        client: dbClient,
        driver: mockS3Driver,
      });
      expect(secondAbort.status).toBe('aborted');
    } finally {
      if (origQuota === undefined) delete process.env.GALLERY_STORAGE_QUOTA_BYTES;
      else process.env.GALLERY_STORAGE_QUOTA_BYTES = origQuota;
      if (origDriver === undefined) delete process.env.STORAGE_DRIVER;
      else process.env.STORAGE_DRIVER = origDriver;
    }

    // 5. receiveGalleryUploadChunk direct guards & completeGalleryUpload failure rollback
    const jpegBuf = await sharp({
      create: { width: 48, height: 48, channels: 3, background: { r: 15, g: 25, b: 35 } },
    })
      .jpeg()
      .toBuffer();

    const initForFail = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'rollback.jpg',
        declaredMimeType: 'image/jpeg',
        totalBytes: jpegBuf.byteLength,
        chunkSizeBytes: jpegBuf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });

    await expect(
      receiveGalleryUploadChunk({
        galleryId,
        uploadId: initForFail.uploadId,
        chunkIndex: 0,
        chunkSha256: 'not-hex',
        chunkBuffer: jpegBuf,
        auth: ownerAuth,
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadValidationError);

    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: initForFail.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(jpegBuf),
      chunkBuffer: jpegBuf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });

    // Reject posterBase64 on image upload
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: initForFail.uploadId,
        auth: ownerAuth,
        input: { posterBase64: 'AAAA' },
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadValidationError);

    // Prepare a fresh video upload for base64 poster validation + head mismatch + magic mismatch
    const mp4Buf = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
      Buffer.alloc(32, 0x55),
    ]);
    const vidInit = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });

    // headObject byteSize mismatch -> marks failed & cleans up
    const realDriver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit.uploadId,
        auth: ownerAuth,
        client: dbClient,
        driver: {
          ...realDriver,
          headObject: () => Promise.resolve({ byteSize: 999 }),
        },
      }),
    ).rejects.toThrow(GalleryUploadConflictError);

    // Re-init and test bad posterBase64 SVG data URI -> 415
    const vidInit2 = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid2.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit2.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });

    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit2.uploadId,
        auth: ownerAuth,
        input: { posterBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadUnsupportedTypeError);

    // Missing s3UploadId on session -> GalleryUploadStorageError
    const vidInit3 = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid3.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit3.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await dbClient
      .update(galleryUploadSessions)
      .set({ s3UploadId: null })
      .where(eq(galleryUploadSessions.id, vidInit3.uploadId));
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit3.uploadId,
        auth: ownerAuth,
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadStorageError);

    // uploadGalleryPoster oversized buffer (> 10 MiB) -> 413
    const [clientRow] = await dbClient.select().from(clients).limit(1);
    if (!clientRow) throw new Error('Client missing');
    const vidAssetId = generateUuidV7();
    await dbClient.insert(galleryAssets).values({
      id: vidAssetId,
      galleryId,
      clientId: clientRow.id,
      mediaType: 'video',
      originalFilename: 'poster-target.mp4',
      mimeType: 'video/mp4',
      byteSize: 128,
      sha256: 'e'.repeat(64),
      storageKeyOriginal: `galleries/${galleryId}/orig/${vidAssetId}.mp4`,
      derivativesStatus: 'pending',
    });
    await expect(
      uploadGalleryPoster({
        galleryId,
        assetId: vidAssetId,
        posterBuffer: Buffer.alloc(GALLERY_POSTER_MAX_BYTES + 1, 0xff),
        auth: ownerAuth,
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadTooLargeError);

    // Non-owner guard on receiveGalleryUploadChunk, completeGalleryUpload, abortGalleryUpload, uploadGalleryPoster
    await expect(
      receiveGalleryUploadChunk({
        galleryId,
        uploadId: vidInit2.uploadId,
        chunkIndex: 0,
        chunkSha256: sha256Hex(mp4Buf),
        chunkBuffer: mp4Buf,
        auth: nonOwnerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadForbiddenError);

    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit2.uploadId,
        auth: nonOwnerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadForbiddenError);

    await expect(
      abortGalleryUpload({
        galleryId,
        uploadId: vidInit2.uploadId,
        auth: nonOwnerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadForbiddenError);

    await expect(
      uploadGalleryPoster({
        galleryId,
        assetId: vidAssetId,
        posterBuffer: jpegBuf,
        auth: nonOwnerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadForbiddenError);

    // Missing session on receiveGalleryUploadChunk and completeGalleryUpload -> 404
    await expect(
      receiveGalleryUploadChunk({
        galleryId,
        uploadId: generateUuidV7(),
        chunkIndex: 0,
        chunkSha256: sha256Hex(mp4Buf),
        chunkBuffer: mp4Buf,
        auth: ownerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadNotFoundError);

    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: generateUuidV7(),
        auth: ownerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadNotFoundError);

    // Receive chunk on failed/non-uploading session (vidInit2 failed earlier) -> 409
    await expect(
      receiveGalleryUploadChunk({
        galleryId,
        uploadId: vidInit2.uploadId,
        chunkIndex: 0,
        chunkSha256: sha256Hex(mp4Buf),
        chunkBuffer: mp4Buf,
        auth: ownerAuth,
        client: dbClient,
      }),
    ).rejects.toThrow(GalleryUploadConflictError);

    // decodeBase64PosterPayload validation branches (missing ;base64, & invalid chars) + complete magic-byte mismatch + getObject fallback
    const vidInit4 = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid4.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit4.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });

    // Test invalid base64 data URI -> ValidationError (marks vidInit4 failed)
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit4.uploadId,
        auth: ownerAuth,
        input: { posterBase64: 'data:image/jpeg,not-base64' },
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadValidationError);

    // Test invalid base64 chars -> ValidationError
    const vidInit5 = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid5.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit5.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit5.uploadId,
        auth: ownerAuth,
        input: { posterBase64: 'not!valid!base64!' },
        client: dbClient,
        storageDir: tmpStorageDir,
      }),
    ).rejects.toThrow(GalleryUploadValidationError);

    // Test completeGalleryUpload with getObject fallback (driver without getStream) + quota exceeded at complete time
    const vidInit6 = await initGalleryUpload({
      galleryId,
      auth: ownerAuth,
      input: {
        originalFilename: 'vid6.mp4',
        declaredMimeType: 'video/mp4',
        totalBytes: mp4Buf.byteLength,
        chunkSizeBytes: mp4Buf.byteLength,
      },
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    await receiveGalleryUploadChunk({
      galleryId,
      uploadId: vidInit6.uploadId,
      chunkIndex: 0,
      chunkSha256: sha256Hex(mp4Buf),
      chunkBuffer: mp4Buf,
      auth: ownerAuth,
      client: dbClient,
      storageDir: tmpStorageDir,
    });
    const noStreamDriver = {
      ...realDriver,
      getStream: undefined as unknown as typeof realDriver.getStream,
    };
    await expect(
      completeGalleryUpload({
        galleryId,
        uploadId: vidInit6.uploadId,
        auth: ownerAuth,
        client: dbClient,
        driver: noStreamDriver,
        quotaBytes: 10,
      }),
    ).rejects.toThrow(GalleryUploadQuotaExceededError);
  });

  it('I1-S01, I1-S02, I1-S03: enforces same-origin CSRF on cookie-authenticated mutations, 415 Content-Type on JSON routes, bounded multipart stream in readBoundedPosterBody, and 409 on archived gallery poster', async () => {
    mockCookiesStore.set(SESSION_COOKIE_NAME, ownerSessionToken);

    const [clientRow] = await dbClient.select().from(clients).limit(1);
    if (!clientRow) throw new Error('Client missing');

    // Prepare an active video asset + an active upload session + an archived gallery video asset
    const activeUploadId = generateUuidV7();
    const videoAssetId = generateUuidV7();
    const archivedVideoAssetId = generateUuidV7();

    await dbClient.insert(galleryAssets).values([
      {
        id: videoAssetId,
        galleryId,
        clientId: clientRow.id,
        mediaType: 'video',
        originalFilename: 'active.mp4',
        mimeType: 'video/mp4',
        byteSize: 256,
        sha256: 'a'.repeat(64),
        storageKeyOriginal: `galleries/${galleryId}/orig/${videoAssetId}.mp4`,
        derivativesStatus: 'pending',
      },
      {
        id: archivedVideoAssetId,
        galleryId: otherGalleryId,
        clientId: clientRow.id,
        mediaType: 'video',
        originalFilename: 'archived.mp4',
        mimeType: 'video/mp4',
        byteSize: 256,
        sha256: 'b'.repeat(64),
        storageKeyOriginal: `galleries/${otherGalleryId}/orig/${archivedVideoAssetId}.mp4`,
        derivativesStatus: 'pending',
      },
    ]);
    await dbClient
      .update(galleries)
      .set({ status: 'archived' })
      .where(eq(galleries.id, otherGalleryId));

    const validChunk = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00,
      0x00,
    ]);
    const posterJpeg = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 50, b: 90 } },
    })
      .jpeg()
      .toBuffer();

    // I1-S01(a): Cookie-authenticated state-changing requests with missing Origin/Referer, cross-origin Origin, null Origin, cross-origin Referer, or Sec-Fetch-Site: cross-site -> 403
    const csrfBadHeaderSets: Record<string, string>[] = [
      {},
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { referer: 'https://evil.example/csrf.html' },
      { origin: 'http://localhost', 'sec-fetch-site': 'cross-site' },
    ];

    for (const badHeaders of csrfBadHeaderSets) {
      const rInit = await initUploadRoute(
        new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
          method: 'POST',
          headers: { ...badHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({
            originalFilename: 'csrf.jpg',
            declaredMimeType: 'image/jpeg',
            totalBytes: 128,
          }),
        }),
        { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
      );
      expect(rInit.status).toBe(403);
      assertSecurityHeaders(rInit);

      const rChunk = await putChunkRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/uploads/${activeUploadId}/chunks/0`,
          {
            method: 'PUT',
            headers: { ...badHeaders, 'x-chunk-sha256': sha256Hex(validChunk) },
            body: new Uint8Array(validChunk),
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, uploadId: activeUploadId, index: '0' }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );
      expect(rChunk.status).toBe(403);
      assertSecurityHeaders(rChunk);

      const rDel = await deleteUploadRoute(
        new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${activeUploadId}`, {
          method: 'DELETE',
          headers: badHeaders,
        }),
        {
          params: Promise.resolve({ id: galleryId, uploadId: activeUploadId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );
      expect(rDel.status).toBe(403);
      assertSecurityHeaders(rDel);

      const rComplete = await completeUploadRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/uploads/${activeUploadId}/complete`,
          {
            method: 'POST',
            headers: { ...badHeaders, 'content-type': 'application/json' },
            body: '{}',
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, uploadId: activeUploadId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );
      expect(rComplete.status).toBe(403);
      assertSecurityHeaders(rComplete);

      const rPoster = await uploadPosterRoute(
        new NextRequest(
          `http://localhost/api/galleries/${galleryId}/assets/${videoAssetId}/poster`,
          {
            method: 'POST',
            headers: { ...badHeaders, 'content-type': 'image/jpeg' },
            body: new Uint8Array(posterJpeg),
          },
        ),
        {
          params: Promise.resolve({ id: galleryId, assetId: videoAssetId }),
          client: dbClient,
          storageDir: tmpStorageDir,
        },
      );
      expect(rPoster.status).toBe(403);
      assertSecurityHeaders(rPoster);
    }

    // Same-origin Referer (without Origin) on cookie-authenticated mutation succeeds, and GET does not require Origin/Referer
    const initWithReferer = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: {
          referer: 'http://localhost/en/galleries',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          originalFilename: 'same-origin-referer.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: 256,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(initWithReferer.status).toBe(201);
    const { uploadId: refererUploadId } = (await initWithReferer.json()) as { uploadId: string };

    const getNoOrigin = await getUploadStatusRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${refererUploadId}`, {
        method: 'GET',
      }),
      { params: Promise.resolve({ id: galleryId, uploadId: refererUploadId }), client: dbClient },
    );
    expect(getNoOrigin.status).toBe(200);

    // I1-S01(b): Content-Type: application/json enforced (415) on JSON endpoints
    const badContentTypeInit = await initUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads`, {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'text/plain' },
        body: JSON.stringify({
          originalFilename: 'text-plain.jpg',
          declaredMimeType: 'image/jpeg',
          totalBytes: 256,
        }),
      }),
      { params: Promise.resolve({ id: galleryId }), client: dbClient, storageDir: tmpStorageDir },
    );
    expect(badContentTypeInit.status).toBe(415);
    assertSecurityHeaders(badContentTypeInit);

    const badContentTypeComplete = await completeUploadRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${refererUploadId}/complete`,
        {
          method: 'POST',
          headers: { origin: 'http://localhost', 'content-type': 'text/plain' },
          body: '{}',
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: refererUploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(badContentTypeComplete.status).toBe(415);
    assertSecurityHeaders(badContentTypeComplete);

    const bodyWithoutContentTypeComplete = await completeUploadRoute(
      new NextRequest(
        `http://localhost/api/galleries/${galleryId}/uploads/${refererUploadId}/complete`,
        {
          method: 'POST',
          headers: { origin: 'http://localhost' },
          body: new Uint8Array(Buffer.from('{"width":100}', 'utf8')),
        },
      ),
      {
        params: Promise.resolve({ id: galleryId, uploadId: refererUploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(bodyWithoutContentTypeComplete.status).toBe(415);
    assertSecurityHeaders(bodyWithoutContentTypeComplete);

    // verifyGalleryUploadSameOrigin proxy header and malformed origin/referer branches
    expect(
      verifyGalleryUploadSameOrigin(
        new NextRequest('http://127.0.0.1/api/galleries/x/uploads', {
          method: 'POST',
          headers: {
            'x-forwarded-host': 'studio.example.com',
            'x-forwarded-proto': 'https',
            origin: 'https://studio.example.com',
          },
        }),
      ),
    ).toBe(true);
    expect(
      verifyGalleryUploadSameOrigin(
        new NextRequest('http://127.0.0.1/api/galleries/x/uploads', {
          method: 'POST',
          headers: {
            host: 'studio.example.com',
            origin: 'https://studio.example.com',
          },
        }),
      ),
    ).toBe(true);
    expect(
      verifyGalleryUploadSameOrigin(
        new NextRequest('http://127.0.0.1/api/galleries/x/uploads', {
          method: 'POST',
          headers: {
            'x-forwarded-host': 'bad/host/path',
            origin: 'not-a-valid-url',
          },
        }),
      ),
    ).toBe(false);
    expect(
      verifyGalleryUploadSameOrigin(
        new NextRequest('http://127.0.0.1/api/galleries/x/uploads', {
          method: 'POST',
          headers: {
            referer: 'not-a-valid-referer',
          },
        }),
      ),
    ).toBe(false);

    // Clean up refererUploadId via DELETE with same-origin Referer
    const delWithReferer = await deleteUploadRoute(
      new NextRequest(`http://localhost/api/galleries/${galleryId}/uploads/${refererUploadId}`, {
        method: 'DELETE',
        headers: { referer: 'http://localhost/en/galleries' },
      }),
      {
        params: Promise.resolve({ id: galleryId, uploadId: refererUploadId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(delWithReferer.status).toBe(200);

    // I1-S02: readBoundedPosterBody cancels chunked multipart stream without Content-Length once > maxBytes + 65_536
    let chunkedReadCalls = 0;
    let streamCancelled = false;
    const chunkedMultipartReq = new Request('http://localhost/poster', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=----ownlightBoundary',
      },
      body: new ReadableStream({
        pull(controller) {
          chunkedReadCalls += 1;
          if (chunkedReadCalls <= 4) {
            controller.enqueue(new Uint8Array(32_768));
          } else {
            controller.close();
          }
        },
        cancel() {
          streamCancelled = true;
        },
      }),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });

    await expect(readBoundedPosterBody(chunkedMultipartReq, 1024)).rejects.toThrow(
      GalleryUploadTooLargeError,
    );
    expect(streamCancelled).toBe(true);

    // I1-S03: uploadGalleryPoster rejects archived galleries with 409 Conflict without writing to storage
    const archivedPosterRes = await uploadPosterRoute(
      new NextRequest(
        `http://localhost/api/galleries/${otherGalleryId}/assets/${archivedVideoAssetId}/poster`,
        {
          method: 'POST',
          headers: { origin: 'http://localhost', 'content-type': 'image/jpeg' },
          body: new Uint8Array(posterJpeg),
        },
      ),
      {
        params: Promise.resolve({ id: otherGalleryId, assetId: archivedVideoAssetId }),
        client: dbClient,
        storageDir: tmpStorageDir,
      },
    );
    expect(archivedPosterRes.status).toBe(409);
    assertSecurityHeaders(archivedPosterRes);
  });
});
