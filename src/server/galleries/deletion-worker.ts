import 'server-only';
import { asc, eq, inArray, lte } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { storageDeletionOutbox } from '@/server/db/schema/galleries';
import { generateUuidV7 } from '@/lib/id';
import { logger as defaultLogger } from '@/server/log';
import { calculateNextAttemptDate, type BackoffOptions } from '@/server/jobs/backoff';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  type StorageDriverV2,
} from '@/server/storage/driver';
import { createGalleryStorageDeleter } from './storage';

const DEFAULT_BATCH_SIZE = 25;
const PROCESSING_LEASE_MS = 60_000;
const MAX_OUTBOX_ERROR_LENGTH = 255;
const MAX_STORAGE_KEY_LENGTH = 255;

export interface StorageDeletionWorkerTickOptions {
  dbClient?: DbClient;
  signal?: AbortSignal;
  logger?: typeof defaultLogger;
  batchSize?: number;
  now?: Date;
  backoffOptions?: BackoffOptions;
  deleteStorageObject?: (storageKey: string) => Promise<void>;
  driver?: StorageDriverV2;
  storageDir?: string;
}

export interface StorageDeletionWorkerTickResult {
  claimedCount: number;
  deletedCount: number;
  notFoundCount: number;
  failedCount: number;
  retriedCount: number;
}

/**
 * Sanitizes storage deletion errors before persisting to `storage_deletion_outbox.last_error`.
 * Strips URLs, email addresses, and credential-like key/token substrings.
 */
export function sanitizeStorageDeletionError(
  rawError: unknown,
  fallbackClass = 'StorageDeletionError',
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
    );

  return redacted.slice(0, MAX_OUTBOX_ERROR_LENGTH);
}

function validateOutboxKeyShape(rawKey: string): string {
  const key = rawKey.trim();
  if (
    !key ||
    key.length > MAX_STORAGE_KEY_LENGTH ||
    key.includes('\0') ||
    key.includes('\\') ||
    key.includes('..') ||
    key.startsWith('/') ||
    key.includes('//')
  ) {
    throw new InvalidStorageKeyError('Invalid storage key for deletion outbox');
  }
  return key;
}

function isStorageNotFoundError(err: unknown): boolean {
  if (err instanceof StorageObjectNotFoundError) {
    return true;
  }
  if (typeof err === 'object' && err !== null) {
    const statusCode = (err as { statusCode?: unknown }).statusCode;
    const code = (err as { code?: unknown }).code;
    if (statusCode === 404 || code === 'ENOENT' || code === 'STORAGE_OBJECT_NOT_FOUND') {
      return true;
    }
  }
  return false;
}

/**
 * Atomically enqueues one or more storage keys/prefixes into `storage_deletion_outbox`
 * inside an active database transaction (idempotent on duplicate keys).
 */
export async function enqueueStorageDeletions(
  tx: DbClient,
  keys: readonly string[],
): Promise<number> {
  const uniqueKeys = Array.from(
    new Set(
      keys
        .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        .map(validateOutboxKeyShape),
    ),
  );

  if (uniqueKeys.length === 0) {
    return 0;
  }

  const now = new Date();
  const inserted = await tx
    .insert(storageDeletionOutbox)
    .values(
      uniqueKeys.map((storageKey) => ({
        id: generateUuidV7(),
        storageKey,
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      })),
    )
    .onConflictDoNothing({ target: storageDeletionOutbox.storageKey })
    .returning({ id: storageDeletionOutbox.id });

  return inserted.length;
}

/**
 * Background worker tick (`storage-deletion-worker`) that drains due rows from
 * `storage_deletion_outbox` in bounded batches with `FOR UPDATE SKIP LOCKED`,
 * treating 404/not-found as idempotent success and backing off transient failures.
 */
export async function runStorageDeletionWorkerTick(
  options: StorageDeletionWorkerTickOptions = {},
): Promise<StorageDeletionWorkerTickResult> {
  if (options.signal?.aborted) {
    return {
      claimedCount: 0,
      deletedCount: 0,
      notFoundCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  const dbClient = options.dbClient ?? defaultDb;
  const log = options.logger ?? defaultLogger;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const now = options.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + PROCESSING_LEASE_MS);

  const claimedRows = await dbClient.transaction(async (tx) => {
    const dueRows = await tx
      .select()
      .from(storageDeletionOutbox)
      .where(lte(storageDeletionOutbox.nextAttemptAt, now))
      .orderBy(
        asc(storageDeletionOutbox.nextAttemptAt),
        asc(storageDeletionOutbox.createdAt),
        asc(storageDeletionOutbox.id),
      )
      .limit(batchSize)
      .for('update', { skipLocked: true });

    if (dueRows.length === 0) {
      return [];
    }

    await tx
      .update(storageDeletionOutbox)
      .set({ nextAttemptAt: leaseUntil })
      .where(
        inArray(
          storageDeletionOutbox.id,
          dueRows.map((r) => r.id),
        ),
      );

    return dueRows;
  });

  if (claimedRows.length === 0) {
    return {
      claimedCount: 0,
      deletedCount: 0,
      notFoundCount: 0,
      failedCount: 0,
      retriedCount: 0,
    };
  }

  const deleter =
    options.deleteStorageObject ??
    createGalleryStorageDeleter({
      driver: options.driver,
      storageDir: options.storageDir,
    });

  let deletedCount = 0;
  let notFoundCount = 0;
  let failedCount = 0;
  let retriedCount = 0;

  for (const row of claimedRows) {
    if (options.signal?.aborted) {
      break;
    }

    try {
      await deleter(row.storageKey);
      await dbClient.delete(storageDeletionOutbox).where(eq(storageDeletionOutbox.id, row.id));
      deletedCount += 1;
    } catch (err) {
      if (isStorageNotFoundError(err)) {
        await dbClient.delete(storageDeletionOutbox).where(eq(storageDeletionOutbox.id, row.id));
        notFoundCount += 1;
        continue;
      }

      failedCount += 1;
      retriedCount += 1;
      const nextAttempts = row.attempts + 1;
      const nextAttemptAt = calculateNextAttemptDate(nextAttempts, {
        ...options.backoffOptions,
        now,
      });
      const lastError = sanitizeStorageDeletionError(err);
      const errorClass = err instanceof Error ? err.name : 'UnknownError';

      await dbClient
        .update(storageDeletionOutbox)
        .set({
          attempts: nextAttempts,
          nextAttemptAt,
          lastError,
        })
        .where(eq(storageDeletionOutbox.id, row.id));

      log.error(
        {
          outboxId: row.id,
          storageKey: row.storageKey,
          attempts: nextAttempts,
          errorClass,
        },
        'Storage deletion outbox item failed; scheduled retry with backoff',
      );
    }
  }

  return {
    claimedCount: claimedRows.length,
    deletedCount,
    notFoundCount,
    failedCount,
    retriedCount,
  };
}
