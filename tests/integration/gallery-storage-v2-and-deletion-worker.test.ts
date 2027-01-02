import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { asc } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { storageDeletionOutbox } from '@/server/db/schema/galleries';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageRangeNotSatisfiableError,
  StorageValidationError,
} from '@/server/storage/driver';
import {
  GALLERY_STORAGE_POLICY,
  buildGalleryAssetStorageKey,
  createGalleryStorageDeleter,
  getGalleryMaxImageBytes,
  getGalleryMaxVideoBytes,
  resolveGalleryStorageDriver,
  validateGalleryStorageKey,
  validateGalleryStoragePrefix,
} from '@/server/galleries/storage';
import {
  enqueueStorageDeletions,
  runStorageDeletionWorkerTick,
  sanitizeStorageDeletionError,
} from '@/server/galleries/deletion-worker';

const RECURSIVE_SRC_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js']);

function extractStaticSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const importRegex = /(?:from|import)\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(importRegex)) {
    const spec = match[1];
    if (spec) specifiers.push(spec);
  }
  return specifiers;
}

function makeStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.at(idx);
      if (chunk) {
        controller.enqueue(chunk);
        idx += 1;
      } else {
        controller.close();
      }
    },
  });
}

async function readStreamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

describe('TASK-0118 AC-1, AC-4, AC-5: Gallery Storage v2 Local FS, Deletion Worker & Retention Bundle', () => {
  let tmpStorageDir: string;
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  const originalGalleryDir = process.env.GALLERY_STORAGE_DIR;
  const originalStorageDir = process.env.STORAGE_LOCAL_DIR;
  const originalDriver = process.env.STORAGE_DRIVER;

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-gallery-v2-'));
    delete process.env.GALLERY_STORAGE_DIR;
    process.env.STORAGE_LOCAL_DIR = tmpStorageDir;
    process.env.STORAGE_DRIVER = 'local';
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb.destroy();
    if (originalGalleryDir === undefined) delete process.env.GALLERY_STORAGE_DIR;
    else process.env.GALLERY_STORAGE_DIR = originalGalleryDir;
    if (originalStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = originalStorageDir;
    if (originalDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = originalDriver;
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  it('AC-1: LocalStorageDriver v2 supports headObject, putStream, getStream({ range }), multipart assembly with identical SHA-256, and deletePrefix', async () => {
    const driver = resolveGalleryStorageDriver({
      mediaType: 'video',
      storageDir: tmpStorageDir,
    });

    const videoKey = buildGalleryAssetStorageKey(
      '01930000-0000-7000-8000-000000000010',
      'orig',
      '01930000-0000-7000-8000-000000000011',
      '.mp4',
    );
    expect(videoKey).toBe(
      'galleries/01930000-0000-7000-8000-000000000010/orig/01930000-0000-7000-8000-000000000011.mp4',
    );

    expect(await driver.headObject(videoKey)).toBeNull();

    // Stream write and exact bounded Range reads
    const fullVideo = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
    await driver.putStream(
      videoKey,
      makeStream([fullVideo.subarray(0, 20), fullVideo.subarray(20, 45), fullVideo.subarray(45)]),
      { contentLength: fullVideo.byteLength, contentType: 'video/mp4' },
    );

    const head = await driver.headObject(videoKey);
    expect(head).toEqual({
      byteSize: fullVideo.byteLength,
      contentType: 'video/mp4',
    });

    const fullRead = await readStreamToBuffer(await driver.getStream(videoKey));
    expect(fullRead.equals(fullVideo)).toBe(true);

    const slice1 = await readStreamToBuffer(
      await driver.getStream(videoKey, { range: { start: 10, end: 19 } }),
    );
    expect(slice1.toString('utf8')).toBe('abcdefghij');

    // End-of-file range clamping when end >= fileSize
    const tailSlice = await readStreamToBuffer(
      await driver.getStream(videoKey, { range: { start: 55, end: 999 } }),
    );
    expect(tailSlice.toString('utf8')).toBe('TUVWXYZ');

    // Out-of-bounds start throws 416 StorageRangeNotSatisfiableError
    await expect(
      driver.getStream(videoKey, { range: { start: fullVideo.byteLength, end: 200 } }),
    ).rejects.toThrow(StorageRangeNotSatisfiableError);
    await expect(driver.getStream(videoKey, { range: { start: 10, end: 5 } })).rejects.toThrow(
      StorageValidationError,
    );

    // Multipart upload lifecycle -> identical SHA-256 and temp part cleanup
    const assembledKey = buildGalleryAssetStorageKey(
      '01930000-0000-7000-8000-000000000010',
      'orig',
      '01930000-0000-7000-8000-000000000012',
      '.mov',
    );
    const partA = Buffer.alloc(1024, 0xaa);
    const partB = Buffer.alloc(777, 0xbb);
    const partC = Buffer.from('final-mov-trailer');
    const expectedCombined = Buffer.concat([partA, partB, partC]);
    const expectedSha = createHash('sha256').update(expectedCombined).digest('hex');

    const uploadId = await driver.createMultipartUpload(assembledKey, 'video/quicktime');
    const res1 = await driver.uploadPart(assembledKey, uploadId, 1, partA);
    const res2 = await driver.uploadPart(assembledKey, uploadId, 2, makeStream([partB]));
    const res3 = await driver.uploadPart(assembledKey, uploadId, 3, partC);

    // Verify temp part files follow galleries/uploads/<uploadId>/part-NNNN before complete
    const part1Path = path.join(tmpStorageDir, 'galleries', 'uploads', uploadId, 'part-0001');
    expect((await fs.stat(part1Path)).isFile()).toBe(true);

    await driver.completeMultipartUpload(assembledKey, uploadId, [
      { partNumber: 3, etag: res3.etag },
      { partNumber: 1, etag: res1.etag },
      { partNumber: 2, etag: res2.etag },
    ]);

    const assembledRead = await readStreamToBuffer(await driver.getStream(assembledKey));
    expect(createHash('sha256').update(assembledRead).digest('hex')).toBe(expectedSha);

    // Temp upload directory must be cleaned up after assembly
    await expect(
      fs.stat(path.join(tmpStorageDir, 'galleries', 'uploads', uploadId)),
    ).rejects.toThrow();

    // Abort cleans up temp parts cleanly
    const abortId = await driver.createMultipartUpload(assembledKey, 'video/quicktime');
    await driver.uploadPart(assembledKey, abortId, 1, Buffer.from('aborted-part'));
    await driver.abortMultipartUpload(assembledKey, abortId);
    await expect(
      fs.stat(path.join(tmpStorageDir, 'galleries', 'uploads', abortId)),
    ).rejects.toThrow();

    // deletePrefix cleans entire gallery folder and is idempotent
    const removed = await driver.deletePrefix('galleries/01930000-0000-7000-8000-000000000010/');
    expect(removed).toBe(2);
    expect(await driver.headObject(videoKey)).toBeNull();
    expect(await driver.headObject(assembledKey)).toBeNull();
    expect(await driver.deletePrefix('galleries/01930000-0000-7000-8000-000000000010/')).toBe(0);
  });

  it('AC-1: fails closed on path traversal, symlinks (O_NOFOLLOW), disallowed extensions, and policy resolution', async () => {
    // Env directory precedence: GALLERY_STORAGE_DIR over STORAGE_LOCAL_DIR
    const customGalleryDir = path.join(tmpStorageDir, 'custom-gallery-root');
    await fs.mkdir(customGalleryDir, { recursive: true });
    process.env.GALLERY_STORAGE_DIR = customGalleryDir;

    const envDriver = resolveGalleryStorageDriver({ mediaType: 'image' });
    const imgKey = 'galleries/g1/web/photo.webp';
    await envDriver.putStream(imgKey, makeStream([Buffer.from('RIFF\0\0\0\0WEBP')]));
    expect(await fs.stat(path.join(customGalleryDir, imgKey))).toBeDefined();

    // Reject invalid extensions (.svg, .html, .exe) and traversal
    for (const badKey of [
      'galleries/../secret.jpg',
      'galleries/g1/web/xss.svg',
      'galleries/g1/orig/payload.html',
      'galleries/g1/orig/malware.exe',
      'contracts/2026/c1.pdf',
      'galleries/g1/orig/.hidden.jpg',
    ]) {
      expect(() => validateGalleryStorageKey(badKey)).toThrow(InvalidStorageKeyError);
      await expect(envDriver.headObject(badKey)).rejects.toThrow(InvalidStorageKeyError);
      await expect(envDriver.getStream(badKey)).rejects.toThrow(InvalidStorageKeyError);
      await expect(envDriver.putStream(badKey, makeStream([Buffer.from('abc')]))).rejects.toThrow(
        InvalidStorageKeyError,
      );
    }

    // Reject root-level deletePrefix
    await expect(envDriver.deletePrefix('galleries/')).rejects.toThrow(InvalidStorageKeyError);
    await expect(envDriver.deletePrefix('galleries/../other/')).rejects.toThrow(
      InvalidStorageKeyError,
    );

    // Reject invalid STORAGE_DRIVER value
    process.env.STORAGE_DRIVER = 'unknown-driver';
    expect(() => resolveGalleryStorageDriver()).toThrow(StorageValidationError);
    process.env.STORAGE_DRIVER = 'local';

    // Symlink escape protection via O_NOFOLLOW / realpath containment
    const outsideTarget = path.join(tmpStorageDir, 'outside-secret.txt');
    await fs.writeFile(outsideTarget, Buffer.from('top-secret'));
    const symlinkKey = 'galleries/g1/orig/symlink.jpg';
    const symlinkPath = path.join(customGalleryDir, symlinkKey);
    await fs.mkdir(path.dirname(symlinkPath), { recursive: true });

    const oNoFollow = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    if (oNoFollow) {
      await fs.symlink(outsideTarget, symlinkPath);
      await expect(envDriver.headObject(symlinkKey)).rejects.toThrow(InvalidStorageKeyError);
      await expect(envDriver.getStream(symlinkKey)).rejects.toThrow(InvalidStorageKeyError);
      await expect(
        envDriver.putStream(symlinkKey, makeStream([Buffer.from('overwrite')])),
      ).rejects.toThrow(InvalidStorageKeyError);
    } else {
      const eloopErr = Object.assign(new Error('ELOOP: symlink'), { code: 'ELOOP' });
      const openSpy = vi.spyOn(fs, 'open').mockRejectedValueOnce(eloopErr);
      await expect(envDriver.headObject(imgKey)).rejects.toThrow(InvalidStorageKeyError);
      openSpy.mockRejectedValueOnce(eloopErr);
      await expect(envDriver.getStream(imgKey)).rejects.toThrow(InvalidStorageKeyError);
      openSpy.mockRestore();
    }

    expect(GALLERY_STORAGE_POLICY.allowedPrefix).toBe('galleries/');
  });

  it('AC-4: storage-deletion-worker deletes existing and 404 keys idempotently and backs off transient failures without throwing', async () => {
    const existingKey = 'galleries/g1/orig/photo-1.jpg';
    const missingKey = 'galleries/g1/orig/missing-404.jpg';
    const failingKey = 'galleries/g1/orig/transient-fail.jpg';
    const tempPrefix = 'galleries/uploads/abandoned-up-1/';

    const driver = resolveGalleryStorageDriver({ storageDir: tmpStorageDir });
    await driver.putObject(existingKey, Buffer.from('img-bytes'));
    await driver.putObject('galleries/uploads/abandoned-up-1/part-0001.jpg', Buffer.from('part'));

    // Also test direct prefix cleanup via createMultipartUpload + temp file
    const partDir = path.join(tmpStorageDir, 'galleries', 'uploads', 'abandoned-up-1');
    await fs.mkdir(partDir, { recursive: true });
    await fs.writeFile(path.join(partDir, 'part-0001'), Buffer.from('chunk'));

    // Enqueue with duplicate keys — deduplicated & idempotent
    const insertedCount = await enqueueStorageDeletions(dbClient, [
      existingKey,
      existingKey,
      missingKey,
      failingKey,
      tempPrefix,
    ]);
    expect(insertedCount).toBe(4);

    // Re-enqueuing same key is idempotent
    expect(await enqueueStorageDeletions(dbClient, [failingKey])).toBe(0);

    const t0 = new Date('2027-01-02T12:00:00.000Z');
    const customDeleter = async (key: string): Promise<void> => {
      if (key === failingKey) {
        throw new Error('S3 timeout https://secret-endpoint.internal?token=abc123');
      }
      if (key === missingKey) {
        throw new StorageObjectNotFoundError();
      }
      if (key.endsWith('/')) {
        await driver.deletePrefix(key);
        return;
      }
      await driver.deleteObject(key);
    };

    const tick1 = await runStorageDeletionWorkerTick({
      dbClient,
      now: t0,
      deleteStorageObject: customDeleter,
      backoffOptions: { baseDelayMs: 5_000, maxDelayMs: 60_000, randomFn: () => 0, now: t0 },
    });

    expect(tick1).toEqual({
      claimedCount: 4,
      deletedCount: 2,
      notFoundCount: 1,
      failedCount: 1,
      retriedCount: 1,
    });

    // Existing file and temp prefix are physically deleted
    expect(await driver.headObject(existingKey)).toBeNull();
    await expect(fs.stat(partDir)).rejects.toThrow();

    // Only failingKey remains in outbox with attempts=1 and backed-off nextAttemptAt
    const remaining = await dbClient
      .select()
      .from(storageDeletionOutbox)
      .orderBy(asc(storageDeletionOutbox.createdAt));

    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.storageKey).toBe(failingKey);
    expect(remaining[0]?.attempts).toBe(1);
    expect(remaining[0]?.nextAttemptAt.getTime()).toBe(t0.getTime() + 5_000);
    expect(remaining[0]?.lastError).not.toContain('abc123');
    expect(remaining[0]?.lastError).toContain('[REDACTED_URL]');

    // Before backoff expires, row is not reclaimed
    const tickEarly = await runStorageDeletionWorkerTick({
      dbClient,
      now: new Date(t0.getTime() + 2_000),
      deleteStorageObject: customDeleter,
    });
    expect(tickEarly.claimedCount).toBe(0);

    // Once backoff elapses and storage recovers, row is deleted cleanly (using default deleter)
    const tickRecovered = await runStorageDeletionWorkerTick({
      dbClient,
      now: new Date(t0.getTime() + 5_001),
      storageDir: tmpStorageDir,
    });
    expect(tickRecovered.deletedCount).toBe(1);
    expect(await dbClient.select().from(storageDeletionOutbox)).toHaveLength(0);
  });

  it('AC-1 & AC-4: covers gallery storage helpers, multipart/stream negative paths, and deletion-worker edge cases', async () => {
    // 1. gallery storage helpers & env bounds
    const prevImg = process.env.GALLERY_MAX_IMAGE_BYTES;
    const prevVid = process.env.GALLERY_MAX_VIDEO_BYTES;
    const prevEndpoint = process.env.STORAGE_ENDPOINT;
    try {
      process.env.GALLERY_MAX_IMAGE_BYTES = '2097152';
      process.env.GALLERY_MAX_VIDEO_BYTES = '4194304';
      expect(getGalleryMaxImageBytes()).toBe(2_097_152);
      expect(getGalleryMaxVideoBytes()).toBe(4_194_304);

      process.env.GALLERY_MAX_IMAGE_BYTES = 'not-a-num';
      process.env.GALLERY_MAX_VIDEO_BYTES = '100';
      expect(getGalleryMaxImageBytes()).toBe(104_857_600);
      expect(getGalleryMaxVideoBytes()).toBe(2_147_483_648);

      process.env.STORAGE_DRIVER = 's3';
      process.env.STORAGE_ENDPOINT = 'http://127.0.0.1:9000';
      const s3Driver = resolveGalleryStorageDriver({ mediaType: 'image' });
      expect(typeof s3Driver.headObject).toBe('function');
      process.env.STORAGE_DRIVER = 'local';

      const injected = resolveGalleryStorageDriver({ driver: s3Driver });
      expect(injected).toBe(s3Driver);
    } finally {
      if (prevImg === undefined) delete process.env.GALLERY_MAX_IMAGE_BYTES;
      else process.env.GALLERY_MAX_IMAGE_BYTES = prevImg;
      if (prevVid === undefined) delete process.env.GALLERY_MAX_VIDEO_BYTES;
      else process.env.GALLERY_MAX_VIDEO_BYTES = prevVid;
      if (prevEndpoint === undefined) delete process.env.STORAGE_ENDPOINT;
      else process.env.STORAGE_ENDPOINT = prevEndpoint;
    }

    expect(buildGalleryAssetStorageKey('g-1', 'thumb', 'a-1', 'jpg')).toBe(
      'galleries/g-1/thumb/a-1.jpg',
    );
    expect(() => buildGalleryAssetStorageKey('../bad', 'thumb', 'a-1', '.jpg')).toThrow(
      InvalidStorageKeyError,
    );
    expect(() => buildGalleryAssetStorageKey('g-1', 'badvar' as 'thumb', 'a-1', '.jpg')).toThrow(
      InvalidStorageKeyError,
    );
    expect(() => buildGalleryAssetStorageKey('g-1', 'thumb', 'a-1', '.svg')).toThrow(
      InvalidStorageKeyError,
    );
    expect(validateGalleryStoragePrefix('galleries/g-1/')).toBe('galleries/g-1/');

    // createGalleryStorageDeleter for both single object and prefix
    const localDriver = resolveGalleryStorageDriver({
      storageDir: tmpStorageDir,
      maxByteSize: 1024,
    });
    const deleter = createGalleryStorageDeleter({ storageDir: tmpStorageDir });
    await localDriver.putObject('galleries/g-del/web/p1.webp', Buffer.from('abc'));
    await deleter('galleries/g-del/web/p1.webp');
    expect(await localDriver.headObject('galleries/g-del/web/p1.webp')).toBeNull();
    await localDriver.putObject('galleries/g-del/web/p2.webp', Buffer.from('def'));
    await deleter('galleries/g-del/');
    expect(await localDriver.headObject('galleries/g-del/web/p2.webp')).toBeNull();

    // 2. Local FS stream & multipart negative branches
    const bigStreamKey = 'galleries/g-edge/orig/big.mp4';
    await expect(
      localDriver.putStream(bigStreamKey, makeStream([Buffer.alloc(2048)])),
    ).rejects.toThrow(StorageValidationError);
    expect(await localDriver.headObject(bigStreamKey)).toBeNull();

    await expect(
      localDriver.putStream(bigStreamKey, makeStream([Buffer.from('abc')]), {
        contentLength: 99,
      }),
    ).rejects.toThrow(StorageValidationError);
    expect(await localDriver.headObject(bigStreamKey)).toBeNull();

    // Cancel mid-stream on large file (> 64 KiB)
    const largeLocal = resolveGalleryStorageDriver({
      storageDir: tmpStorageDir,
      maxByteSize: 256 * 1024,
    });
    const bigKey = 'galleries/g-edge/orig/large.mp4';
    await largeLocal.putStream(bigKey, makeStream([Buffer.alloc(100 * 1024, 0x11)]));
    const readStream = await largeLocal.getStream(bigKey);
    const reader = readStream.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    await reader.cancel();

    // Multipart edge errors
    await expect(
      localDriver.uploadPart(
        bigStreamKey,
        '00000000-0000-4000-8000-000000000999',
        1,
        Buffer.from('x'),
      ),
    ).rejects.toThrow(StorageObjectNotFoundError);
    const upId = await localDriver.createMultipartUpload(bigStreamKey);
    await expect(localDriver.uploadPart(bigStreamKey, upId, 1, Buffer.alloc(2048))).rejects.toThrow(
      StorageValidationError,
    );
    const p1 = await localDriver.uploadPart(bigStreamKey, upId, 1, Buffer.from('hello'));
    await expect(localDriver.completeMultipartUpload(bigStreamKey, upId, [])).rejects.toThrow(
      StorageValidationError,
    );
    await expect(
      localDriver.completeMultipartUpload(bigStreamKey, upId, [
        { partNumber: 1, etag: p1.etag },
        { partNumber: 1, etag: p1.etag },
      ]),
    ).rejects.toThrow(StorageValidationError);
    await expect(
      localDriver.completeMultipartUpload(bigStreamKey, upId, [
        { partNumber: 1, etag: 'wrong-etag' },
      ]),
    ).rejects.toThrow(StorageValidationError);
    await localDriver.abortMultipartUpload(bigStreamKey, upId);

    // 3. deletion-worker edge cases: empty enqueue, invalid keys, 404 code/ENOENT, sanitize empty, abort signal
    expect(await enqueueStorageDeletions(dbClient, [])).toBe(0);
    await expect(enqueueStorageDeletions(dbClient, ['../escape.jpg'])).rejects.toThrow(
      InvalidStorageKeyError,
    );
    expect(sanitizeStorageDeletionError('')).toBe('StorageDeletionError');

    await enqueueStorageDeletions(dbClient, [
      'galleries/g-enoent/orig/a.jpg',
      'galleries/g-abort/orig/b.jpg',
    ]);
    const aborted = new AbortController();
    let calls = 0;
    const resMidAbort = await runStorageDeletionWorkerTick({
      dbClient,
      deleteStorageObject: () => {
        calls += 1;
        aborted.abort();
        if (calls === 1) {
          return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
        }
        return Promise.resolve();
      },
      signal: aborted.signal,
    });
    expect(resMidAbort.claimedCount).toBe(2);
    expect(resMidAbort.notFoundCount).toBe(1);
    expect(resMidAbort.deletedCount).toBe(0);
  });

  it('AC-5: galleries/storage and deletion-worker have zero next/headers transitive imports and pnpm retention:build bundles cleanly', async () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const srcRoot = path.resolve(rootDir, 'src');

    const roots = [
      path.resolve(srcRoot, 'server/storage/driver.ts'),
      path.resolve(srcRoot, 'server/galleries/storage.ts'),
      path.resolve(srcRoot, 'server/galleries/deletion-worker.ts'),
    ];

    const visited = new Set<string>();
    const queue = [...roots];

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || visited.has(current)) continue;
      visited.add(current);

      const content = await fs.readFile(current, 'utf8');
      for (const spec of extractStaticSpecifiers(content)) {
        expect(spec).not.toBe('next/headers');
        expect(spec).not.toMatch(/^next\//);

        let resolved: string | null = null;
        if (spec.startsWith('@/')) {
          resolved = path.resolve(srcRoot, spec.slice(2));
        } else if (spec.startsWith('.')) {
          resolved = path.resolve(path.dirname(current), spec);
        }

        if (resolved) {
          for (const candidate of [
            resolved,
            `${resolved}.ts`,
            `${resolved}.tsx`,
            path.join(resolved, 'index.ts'),
          ]) {
            if (!RECURSIVE_SRC_EXTENSIONS.has(path.extname(candidate))) continue;
            try {
              const stat = await fs.stat(candidate);
              if (stat.isFile()) {
                queue.push(candidate);
                break;
              }
            } catch {
              // continue probing
            }
          }
        }
      }
    }

    const buildRetentionMod = (await import('../../scripts/build-retention.mjs')) as {
      buildRetention: () => Promise<{ errors: unknown[] }>;
    };
    const result = await buildRetentionMod.buildRetention();
    expect(result.errors).toHaveLength(0);

    const workerBundle = await fs.readFile(
      path.resolve(rootDir, 'dist/retention/worker.mjs'),
      'utf8',
    );
    const cliBundle = await fs.readFile(path.resolve(rootDir, 'dist/retention/cli.mjs'), 'utf8');
    expect(workerBundle).not.toContain('next/headers');
    expect(cliBundle).not.toContain('next/headers');
  });
});
