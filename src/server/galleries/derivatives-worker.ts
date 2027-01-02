import 'server-only';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq, inArray } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { galleries, galleryAssets, type GalleryAsset } from '@/server/db/schema/galleries';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { logger as defaultLogger } from '@/server/log';
import type { StorageDriverV2 } from '@/server/storage/driver';
import { buildGalleryAssetStorageKey, resolveGalleryStorageDriver } from './storage';
import {
  detectGalleryVideoMimeType,
  extractVideoPosterWithFfmpeg,
  generateImageDerivatives,
  isGalleryFfmpegEnabled,
  UnsupportedGalleryMediaError,
  type FfmpegExecFileFn,
} from './derivatives';
import sharp from 'sharp';

const DEFAULT_BATCH_SIZE = 2;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_DERIVATIVE_ERROR_LENGTH = 255;

export interface GalleryDerivativesWorkerTickOptions {
  dbClient?: DbClient;
  signal?: AbortSignal;
  logger?: typeof defaultLogger;
  batchSize?: number;
  maxAttempts?: number;
  driver?: StorageDriverV2;
  storageDir?: string;
  ffmpegEnabled?: boolean;
  execFileFn?: FfmpegExecFileFn;
  extractPosterFn?: (videoFilePath: string) => Promise<Buffer>;
}

export interface GalleryDerivativesWorkerTickResult {
  claimedCount: number;
  readyCount: number;
  failedCount: number;
  retriedCount: number;
}

/**
 * Sanitizes derivative processing errors before storing in `gallery_assets.derivatives_error`.
 * Redacts URLs, emails, credential patterns, and filesystem paths, capping at 255 chars.
 */
export function sanitizeDerivativeError(
  rawError: unknown,
  fallbackClass = 'GalleryDerivativeError',
): string {
  const message =
    rawError instanceof Error ? rawError.message : typeof rawError === 'string' ? rawError : '';
  if (!message.trim()) {
    return fallbackClass;
  }

  const redacted = message
    .replaceAll(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .replaceAll(/https?:\/\/[^\s]+/g, '[REDACTED_URL]')
    .replaceAll(
      /(?:password|pass|secret|token|key|signature|credential)[:=]\s*[^\s,;]+/gi,
      '$1=[REDACTED]',
    )
    .replaceAll(/(?:[A-Za-z]:\\|\/)[^\s,;]+/g, '[REDACTED_PATH]');

  return redacted.slice(0, MAX_DERIVATIVE_ERROR_LENGTH);
}

async function readVideoHeaderBytes(driver: StorageDriverV2, storageKey: string): Promise<Buffer> {
  if (typeof driver.getStream === 'function') {
    const stream = await driver.getStream(storageKey, { range: { start: 0, end: 63 } });
    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }
  const full = await driver.getObject(storageKey);
  return full.subarray(0, 64);
}

async function writeStreamToTempFile(
  driver: StorageDriverV2,
  storageKey: string,
  destPath: string,
): Promise<void> {
  if (typeof driver.getStream === 'function') {
    const stream = await driver.getStream(storageKey);
    const reader = stream.getReader();
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is created inside mkdtemp directory
    const handle = await fs.open(destPath, 'w', 0o600);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await handle.write(value);
      }
    } finally {
      reader.releaseLock();
      await handle.close();
    }
    return;
  }

  const full = await driver.getObject(storageKey);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Path is created inside mkdtemp directory
  await fs.writeFile(destPath, full, { mode: 0o600 });
}

async function processImageAsset(
  dbClient: DbClient,
  driver: StorageDriverV2,
  asset: GalleryAsset,
): Promise<void> {
  const originalBuffer = await driver.getObject(asset.storageKeyOriginal);

  const [gallery] = await dbClient
    .select({
      watermarkEnabled: galleries.watermarkEnabled,
      watermarkText: galleries.watermarkText,
      watermarkPosition: galleries.watermarkPosition,
      watermarkOpacity: galleries.watermarkOpacity,
    })
    .from(galleries)
    .where(eq(galleries.id, asset.galleryId))
    .limit(1);

  let watermarkText = gallery?.watermarkText?.trim() ?? '';
  if (gallery?.watermarkEnabled && !watermarkText) {
    const [studio] = await dbClient
      .select({ studioName: studioSettings.studio_name })
      .from(studioSettings)
      .limit(1);
    watermarkText = studio?.studioName.trim() ?? '';
  }

  const generated = await generateImageDerivatives(originalBuffer, {
    watermark: {
      enabled: Boolean(gallery?.watermarkEnabled && watermarkText.length > 0),
      text: watermarkText,
      position: gallery?.watermarkPosition ?? 'center',
      opacity: gallery?.watermarkOpacity ?? 35,
    },
  });

  const thumbKey = buildGalleryAssetStorageKey(asset.galleryId, 'thumb', asset.id, '.webp');
  const webKey = buildGalleryAssetStorageKey(asset.galleryId, 'web', asset.id, '.webp');
  const previewKey = buildGalleryAssetStorageKey(asset.galleryId, 'preview', asset.id, '.webp');

  await driver.putObject(thumbKey, generated.thumb);
  await driver.putObject(webKey, generated.web);
  await driver.putObject(previewKey, generated.preview);

  await dbClient
    .update(galleryAssets)
    .set({
      storageKeyThumb: thumbKey,
      storageKeyWeb: webKey,
      storageKeyPreview: previewKey,
      width: generated.width,
      height: generated.height,
      derivativesStatus: 'ready',
      derivativesError: null,
      exifStripped: true,
      updatedAt: new Date(),
    })
    .where(eq(galleryAssets.id, asset.id));
}

async function processVideoAsset(
  dbClient: DbClient,
  driver: StorageDriverV2,
  asset: GalleryAsset,
  options: {
    ffmpegEnabled: boolean;
    execFileFn?: FfmpegExecFileFn;
    extractPosterFn?: (videoFilePath: string) => Promise<Buffer>;
  },
): Promise<void> {
  const headerBytes = await readVideoHeaderBytes(driver, asset.storageKeyOriginal);
  if (!detectGalleryVideoMimeType(headerBytes)) {
    throw new UnsupportedGalleryMediaError('Unsupported or corrupt video file header');
  }

  if (asset.storageKeyPoster || !options.ffmpegEnabled) {
    await dbClient
      .update(galleryAssets)
      .set({
        derivativesStatus: 'ready',
        derivativesError: null,
        updatedAt: new Date(),
      })
      .where(eq(galleryAssets.id, asset.id));
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-video-poster-'));
  const tmpVideoPath = path.join(tmpDir, 'input.bin');

  try {
    await writeStreamToTempFile(driver, asset.storageKeyOriginal, tmpVideoPath);

    let posterBuffer: Buffer;
    let width: number | null = asset.width;
    let height: number | null = asset.height;

    if (options.extractPosterFn) {
      const rawFrame = await options.extractPosterFn(tmpVideoPath);
      const { data, info } = await sharp(rawFrame, {
        failOn: 'error',
        limitInputPixels: 100_000_000,
        animated: false,
      })
        .rotate()
        .resize({ width: 1600, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
      posterBuffer = data;
      width = info.width;
      height = info.height;
    } else {
      const extracted = await extractVideoPosterWithFfmpeg(tmpVideoPath, {
        execFileFn: options.execFileFn,
      });
      posterBuffer = extracted.poster;
      width = extracted.width;
      height = extracted.height;
    }

    const posterKey = buildGalleryAssetStorageKey(asset.galleryId, 'poster', asset.id, '.webp');
    await driver.putObject(posterKey, posterBuffer);

    await dbClient
      .update(galleryAssets)
      .set({
        storageKeyPoster: posterKey,
        width,
        height,
        derivativesStatus: 'ready',
        derivativesError: null,
        exifStripped: true,
        updatedAt: new Date(),
      })
      .where(eq(galleryAssets.id, asset.id));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Background worker tick (`gallery-derivatives-worker`) that claims pending `gallery_assets`
 * in bounded batches (`2`) using `FOR UPDATE SKIP LOCKED`, processes them sequentially,
 * uploads EXIF-stripped WebP derivatives, and records bounded retries/failures cleanly.
 */
export async function runGalleryDerivativesWorkerTick(
  options: GalleryDerivativesWorkerTickOptions = {},
): Promise<GalleryDerivativesWorkerTickResult> {
  if (options.signal?.aborted) {
    return {
      claimedCount: 0,
      readyCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  const dbClient = options.dbClient ?? defaultDb;
  const log = options.logger ?? defaultLogger;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const ffmpegEnabled = options.ffmpegEnabled ?? isGalleryFfmpegEnabled();

  const claimedAssets = await dbClient.transaction(async (tx) => {
    const pendingRows = await tx
      .select()
      .from(galleryAssets)
      .where(eq(galleryAssets.derivativesStatus, 'pending'))
      .orderBy(asc(galleryAssets.createdAt), asc(galleryAssets.id))
      .limit(batchSize)
      .for('update', { skipLocked: true });

    if (pendingRows.length === 0) {
      return [];
    }

    await tx
      .update(galleryAssets)
      .set({
        derivativesStatus: 'processing',
        updatedAt: new Date(),
      })
      .where(
        inArray(
          galleryAssets.id,
          pendingRows.map((r) => r.id),
        ),
      );

    return pendingRows;
  });

  if (claimedAssets.length === 0) {
    return {
      claimedCount: 0,
      readyCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  let readyCount = 0;
  let failedCount = 0;
  let retriedCount = 0;

  for (const [i, asset] of claimedAssets.entries()) {
    if (options.signal?.aborted) {
      const remainingIds = claimedAssets.slice(i).map((a) => a.id);
      if (remainingIds.length > 0) {
        await dbClient
          .update(galleryAssets)
          .set({ derivativesStatus: 'pending', updatedAt: new Date() })
          .where(inArray(galleryAssets.id, remainingIds));
      }
      break;
    }

    try {
      const driver = resolveGalleryStorageDriver({
        mediaType: asset.mediaType,
        driver: options.driver,
        storageDir: options.storageDir,
      });

      if (asset.mediaType === 'image') {
        await processImageAsset(dbClient, driver, asset);
      } else {
        await processVideoAsset(dbClient, driver, asset, {
          ffmpegEnabled,
          execFileFn: options.execFileFn,
          extractPosterFn: options.extractPosterFn,
        });
      }

      readyCount += 1;
      log.info(
        {
          assetId: asset.id,
          galleryId: asset.galleryId,
          mediaType: asset.mediaType,
        },
        'Gallery asset derivatives processed',
      );
    } catch (err) {
      const nextAttempts = asset.derivativesAttempts + 1;
      const isTerminal = nextAttempts >= maxAttempts;
      const sanitizedError = sanitizeDerivativeError(err);
      const errorClass = err instanceof Error ? err.name : 'UnknownError';

      await dbClient
        .update(galleryAssets)
        .set({
          derivativesStatus: isTerminal ? 'failed' : 'pending',
          derivativesAttempts: nextAttempts,
          derivativesError: sanitizedError,
          updatedAt: new Date(),
        })
        .where(eq(galleryAssets.id, asset.id));

      if (isTerminal) {
        failedCount += 1;
      } else {
        retriedCount += 1;
      }

      log.error(
        {
          assetId: asset.id,
          galleryId: asset.galleryId,
          attempts: nextAttempts,
          terminal: isTerminal,
          errorClass,
        },
        'Gallery asset derivative processing failed',
      );
    }
  }

  return {
    claimedCount: claimedAssets.length,
    readyCount,
    failedCount,
    retriedCount,
  };
}
