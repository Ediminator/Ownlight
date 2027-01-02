import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { clients } from '@/server/db/schema/clients';
import { pipelineStages, projects } from '@/server/db/schema/projects';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { galleries, galleryAssets } from '@/server/db/schema/galleries';
import {
  buildGalleryAssetStorageKey,
  resolveGalleryStorageDriver,
} from '@/server/galleries/storage';
import {
  runGalleryDerivativesWorkerTick,
  sanitizeDerivativeError,
} from '@/server/galleries/derivatives-worker';

describe('TASK-0119 AC-3: Gallery Derivatives Worker Integration (PostgreSQL + Local FS)', () => {
  let tmpStorageDir: string;
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-gallery-deriv-'));
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb.destroy();
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  async function seedGallery(options: { watermarkEnabled?: boolean; watermarkText?: string } = {}) {
    const [client] = await dbClient
      .insert(clients)
      .values({
        kind: 'person',
        displayName: 'Derivative Test Client',
        preferredLocale: 'en',
      })
      .returning();
    if (!client) throw new Error('Failed to create client');

    const [stage] = await dbClient
      .insert(pipelineStages)
      .values({
        key: 'delivery',
        name: 'Delivery',
        category: 'review',
        position: 50,
      })
      .returning();
    if (!stage) throw new Error('Failed to create stage');

    const [project] = await dbClient
      .insert(projects)
      .values({
        clientId: client.id,
        title: 'Derivative Shoot',
        projectTypeKey: 'wedding',
        stageId: stage.id,
      })
      .returning();
    if (!project) throw new Error('Failed to create project');

    const [gallery] = await dbClient
      .insert(galleries)
      .values({
        projectId: project.id,
        clientId: client.id,
        title: 'Summer Wedding Gallery',
        shareTokenHash: 'a'.repeat(64),
        watermarkEnabled: options.watermarkEnabled ?? false,
        watermarkText: options.watermarkText ?? 'Studio North',
        watermarkPosition: 'bottom_right',
        watermarkOpacity: 40,
      })
      .returning();
    if (!gallery) throw new Error('Failed to create gallery');

    return { client, project, gallery };
  }

  it('AC-3: processes pending image and video assets, uploads EXIF-stripped WebP derivatives, and sets ready status', async () => {
    const { client, gallery } = await seedGallery({
      watermarkEnabled: true,
      watermarkText: 'Studio Licht',
    });

    const driver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });

    const jpegFixture = await sharp({
      create: {
        width: 1800,
        height: 1200,
        channels: 3,
        background: { r: 70, g: 130, b: 180 },
      },
    })
      .jpeg({ quality: 85 })
      .withMetadata({ orientation: 6 })
      .withExif({
        IFD0: { Make: 'TestBody' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '52/1 31/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '13/1 24/1 0/1',
        },
      })
      .toBuffer();

    const imageAssetId = '01930000-0000-7000-8000-000000000101';
    const imageOrigKey = buildGalleryAssetStorageKey(gallery.id, 'orig', imageAssetId, '.jpg');
    await driver.putObject(imageOrigKey, jpegFixture);

    const videoAssetId = '01930000-0000-7000-8000-000000000102';
    const videoOrigKey = buildGalleryAssetStorageKey(gallery.id, 'orig', videoAssetId, '.mp4');
    const mp4Payload = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00,
      0x00,
    ]);
    await driver.putObject(videoOrigKey, mp4Payload);

    await dbClient.insert(galleryAssets).values([
      {
        id: imageAssetId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'photo-01.jpg',
        mimeType: 'image/jpeg',
        byteSize: jpegFixture.byteLength,
        sha256: '1'.repeat(64),
        storageKeyOriginal: imageOrigKey,
        derivativesStatus: 'pending',
      },
      {
        id: videoAssetId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'clip-01.mp4',
        mimeType: 'video/mp4',
        byteSize: mp4Payload.byteLength,
        sha256: '2'.repeat(64),
        storageKeyOriginal: videoOrigKey,
        derivativesStatus: 'pending',
      },
    ]);

    const result = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      ffmpegEnabled: false,
    });

    expect(result).toEqual({
      claimedCount: 2,
      readyCount: 2,
      failedCount: 0,
      retriedCount: 0,
    });

    const [updatedImage] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, imageAssetId));
    expect(updatedImage?.derivativesStatus).toBe('ready');
    expect(updatedImage?.exifStripped).toBe(true);
    expect(updatedImage?.width).toBe(1200);
    expect(updatedImage?.height).toBe(1800);
    expect(updatedImage?.storageKeyThumb).toBe(
      `galleries/${gallery.id}/thumb/${imageAssetId}.webp`,
    );
    expect(updatedImage?.storageKeyWeb).toBe(`galleries/${gallery.id}/web/${imageAssetId}.webp`);
    expect(updatedImage?.storageKeyPreview).toBe(
      `galleries/${gallery.id}/preview/${imageAssetId}.webp`,
    );

    // Verify stored WebP files have zero EXIF/GPS metadata
    const storedWeb = await driver.getObject(updatedImage?.storageKeyWeb ?? '');
    const webMeta = await sharp(storedWeb).metadata();
    expect(webMeta.format).toBe('webp');
    expect(webMeta.exif).toBeUndefined();
    expect(storedWeb.includes(Buffer.from('TestBody'))).toBe(false);

    const [updatedVideo] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, videoAssetId));
    expect(updatedVideo?.derivativesStatus).toBe('ready');
    expect(updatedVideo?.storageKeyPoster).toBeNull();
  });

  it('AC-3: extracts video poster when ffmpegEnabled=true and strips metadata via sharp', async () => {
    const { client, gallery } = await seedGallery();
    const driver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });

    const videoAssetId = '01930000-0000-7000-8000-000000000103';
    const videoOrigKey = buildGalleryAssetStorageKey(gallery.id, 'orig', videoAssetId, '.mp4');
    const mp4Payload = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
    ]);
    await driver.putObject(videoOrigKey, mp4Payload);

    await dbClient.insert(galleryAssets).values({
      id: videoAssetId,
      galleryId: gallery.id,
      clientId: client.id,
      mediaType: 'video',
      originalFilename: 'clip-02.mp4',
      mimeType: 'video/mp4',
      byteSize: mp4Payload.byteLength,
      sha256: '3'.repeat(64),
      storageKeyOriginal: videoOrigKey,
      derivativesStatus: 'pending',
    });

    const syntheticFramePng = await sharp({
      create: {
        width: 640,
        height: 360,
        channels: 3,
        background: { r: 20, g: 180, b: 90 },
      },
    })
      .png()
      .toBuffer();

    const result = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      ffmpegEnabled: true,
      extractPosterFn: vi.fn().mockResolvedValue(syntheticFramePng),
    });

    expect(result).toEqual({
      claimedCount: 1,
      readyCount: 1,
      failedCount: 0,
      retriedCount: 0,
    });

    const [updatedVideo] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, videoAssetId));
    expect(updatedVideo?.derivativesStatus).toBe('ready');
    expect(updatedVideo?.exifStripped).toBe(true);
    expect(updatedVideo?.width).toBe(640);
    expect(updatedVideo?.height).toBe(360);
    expect(updatedVideo?.storageKeyPoster).toBe(
      `galleries/${gallery.id}/poster/${videoAssetId}.webp`,
    );

    const posterBuf = await driver.getObject(updatedVideo?.storageKeyPoster ?? '');
    const posterMeta = await sharp(posterBuf).metadata();
    expect(posterMeta.format).toBe('webp');
    expect(posterMeta.exif).toBeUndefined();
  });

  it('AC-3: isolates corrupt inputs, increments attempts up to retry cap (3), records sanitized error, and marks failed without crashing loop', async () => {
    const { client, gallery } = await seedGallery();
    const driver = resolveGalleryStorageDriver({
      mediaType: 'image',
      storageDir: tmpStorageDir,
    });

    const corruptAssetId = '01930000-0000-7000-8000-000000000104';
    const corruptKey = buildGalleryAssetStorageKey(gallery.id, 'orig', corruptAssetId, '.jpg');
    await driver.putObject(corruptKey, Buffer.from('<svg><script>alert(1)</script></svg>'));

    const validAssetId = '01930000-0000-7000-8000-000000000105';
    const validKey = buildGalleryAssetStorageKey(gallery.id, 'orig', validAssetId, '.png');
    const validPng = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();
    await driver.putObject(validKey, validPng);

    await dbClient.insert(galleryAssets).values([
      {
        id: corruptAssetId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'evil.jpg',
        mimeType: 'image/jpeg',
        byteSize: 39,
        sha256: '4'.repeat(64),
        storageKeyOriginal: corruptKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:00:00Z'),
      },
      {
        id: validAssetId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'ok.png',
        mimeType: 'image/png',
        byteSize: validPng.byteLength,
        sha256: '5'.repeat(64),
        storageKeyOriginal: validKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:01:00Z'),
      },
    ]);

    const mockLogger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    };

    // Tick 1: corrupt fails (attempts=1, stays pending), valid succeeds
    const tick1 = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      logger: mockLogger as never,
    });
    expect(tick1).toEqual({ claimedCount: 2, readyCount: 1, failedCount: 0, retriedCount: 1 });

    // Tick 2: corrupt retried (attempts=2, stays pending)
    const tick2 = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      logger: mockLogger as never,
    });
    expect(tick2).toEqual({ claimedCount: 1, readyCount: 0, failedCount: 0, retriedCount: 1 });

    // Tick 3: corrupt hits retry cap 3 -> status becomes 'failed'
    const tick3 = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      logger: mockLogger as never,
    });
    expect(tick3).toEqual({ claimedCount: 1, readyCount: 0, failedCount: 1, retriedCount: 0 });

    const [failedRow] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, corruptAssetId));
    expect(failedRow?.derivativesStatus).toBe('failed');
    expect(failedRow?.derivativesAttempts).toBe(3);
    expect(failedRow?.derivativesError).toBeTruthy();

    // Tick 4: no pending items left
    const tick4 = await runGalleryDerivativesWorkerTick({
      dbClient,
      storageDir: tmpStorageDir,
      logger: mockLogger as never,
    });
    expect(tick4).toEqual({ claimedCount: 0, readyCount: 0, failedCount: 0, retriedCount: 0 });

    // Ensure sanitizeDerivativeError redacts emails, URLs, secrets, and paths
    const sanitized = sanitizeDerivativeError(
      new Error(
        'Failed reading https://s3.internal/secret token=abc123 client@example.org /app/.storage/x',
      ),
    );
    expect(sanitized).not.toContain('https://s3.internal');
    expect(sanitized).not.toContain('abc123');
    expect(sanitized).not.toContain('client@example.org');
    expect(sanitized).not.toContain('/app/.storage');
    expect(sanitizeDerivativeError('')).toBe('GalleryDerivativeError');
    expect(sanitizeDerivativeError('  plain error string  ')).toBe('  plain error string  ');
  });

  it('AC-3: falls back to studio_name for watermark, handles execFileFn + getObject fallback, corrupt video, and mid-batch abort', async () => {
    const { client, gallery } = await seedGallery({
      watermarkEnabled: true,
      watermarkText: '',
    });
    // Set blank watermarkText on gallery and provide studio_settings.studio_name
    await dbClient
      .update(galleries)
      .set({ watermarkText: null })
      .where(eq(galleries.id, gallery.id));
    await dbClient.insert(studioSettings).values({
      studio_name: 'Studio Sonnenschein',
    });

    const baseDriver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });
    // Driver without getStream to exercise getObject fallback paths
    const bufferOnlyDriver = {
      putObject: baseDriver.putObject.bind(baseDriver),
      getObject: baseDriver.getObject.bind(baseDriver),
      deleteObject: baseDriver.deleteObject.bind(baseDriver),
      headObject: baseDriver.headObject.bind(baseDriver),
      putStream: baseDriver.putStream.bind(baseDriver),
      createMultipartUpload: baseDriver.createMultipartUpload.bind(baseDriver),
      uploadPart: baseDriver.uploadPart.bind(baseDriver),
      completeMultipartUpload: baseDriver.completeMultipartUpload.bind(baseDriver),
      abortMultipartUpload: baseDriver.abortMultipartUpload.bind(baseDriver),
      deletePrefix: baseDriver.deletePrefix.bind(baseDriver),
    } as unknown as typeof baseDriver;

    const pngBuf = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 80, g: 80, b: 200 } },
    })
      .png()
      .toBuffer();

    const imgId = '01930000-0000-7000-8000-000000000201';
    const imgKey = buildGalleryAssetStorageKey(gallery.id, 'orig', imgId, '.png');
    await baseDriver.putObject(imgKey, pngBuf);

    const vidId = '01930000-0000-7000-8000-000000000202';
    const vidKey = buildGalleryAssetStorageKey(gallery.id, 'orig', vidId, '.mp4');
    await baseDriver.putObject(
      vidKey,
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
    );

    const badVidId = '01930000-0000-7000-8000-000000000203';
    const badVidKey = buildGalleryAssetStorageKey(gallery.id, 'orig', badVidId, '.mp4');
    await baseDriver.putObject(badVidKey, Buffer.from('not-a-valid-video'));

    await dbClient.insert(galleryAssets).values([
      {
        id: imgId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'image',
        originalFilename: 'studio-wm.png',
        mimeType: 'image/png',
        byteSize: pngBuf.byteLength,
        sha256: 'a'.repeat(64),
        storageKeyOriginal: imgKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:00:00Z'),
      },
      {
        id: vidId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'clip-exec.mp4',
        mimeType: 'video/mp4',
        byteSize: 12,
        sha256: 'b'.repeat(64),
        storageKeyOriginal: vidKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:01:00Z'),
      },
      {
        id: badVidId,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'bad-clip.mp4',
        mimeType: 'video/mp4',
        byteSize: 17,
        sha256: 'c'.repeat(64),
        storageKeyOriginal: badVidKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:02:00Z'),
      },
    ]);

    const prevFfmpeg = process.env.GALLERY_ENABLE_FFMPEG;
    process.env.GALLERY_ENABLE_FFMPEG = 'true';
    try {
      const tick1 = await runGalleryDerivativesWorkerTick({
        dbClient,
        driver: bufferOnlyDriver,
        batchSize: 2,
        ffmpegEnabled: true,
        execFileFn: vi.fn().mockResolvedValue(pngBuf),
      });
      expect(tick1).toEqual({ claimedCount: 2, readyCount: 2, failedCount: 0, retriedCount: 0 });

      // Corrupt video asset fails on next tick
      const tick2 = await runGalleryDerivativesWorkerTick({
        dbClient,
        driver: baseDriver,
        maxAttempts: 1,
      });
      expect(tick2).toEqual({ claimedCount: 1, readyCount: 0, failedCount: 1, retriedCount: 0 });
    } finally {
      if (prevFfmpeg === undefined) delete process.env.GALLERY_ENABLE_FFMPEG;
      else process.env.GALLERY_ENABLE_FFMPEG = prevFfmpeg;
    }

    // Mid-batch abort resets remaining claimed assets back to pending
    const abortId1 = '01930000-0000-7000-8000-000000000204';
    const abortId2 = '01930000-0000-7000-8000-000000000205';
    await dbClient.insert(galleryAssets).values([
      {
        id: abortId1,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'a1.mp4',
        mimeType: 'video/mp4',
        byteSize: 12,
        sha256: 'd'.repeat(64),
        storageKeyOriginal: vidKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:03:00Z'),
      },
      {
        id: abortId2,
        galleryId: gallery.id,
        clientId: client.id,
        mediaType: 'video',
        originalFilename: 'a2.mp4',
        mimeType: 'video/mp4',
        byteSize: 12,
        sha256: 'e'.repeat(64),
        storageKeyOriginal: vidKey,
        derivativesStatus: 'pending',
        createdAt: new Date('2026-06-01T10:04:00Z'),
      },
    ]);

    const abortController = new AbortController();
    const tickAborted = await runGalleryDerivativesWorkerTick({
      dbClient,
      driver: baseDriver,
      signal: abortController.signal,
      ffmpegEnabled: true,
      extractPosterFn: () => {
        abortController.abort();
        return Promise.resolve(pngBuf);
      },
    });
    expect(tickAborted.claimedCount).toBe(2);
    expect(tickAborted.readyCount).toBe(1);

    const [secondRow] = await dbClient
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.id, abortId2));
    expect(secondRow?.derivativesStatus).toBe('pending');
  });
});
