import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import type { DbClient } from '@/server/db/client';
import { ForbiddenError, requireOwner, type AuthContext } from '@/server/auth/guards';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageValidationError,
} from '@/server/storage/driver';
import { logger } from '@/server/log';
import { GalleryUploadError } from './uploads';

export const GALLERY_UPLOAD_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
} as const;

export function galleryUploadErrorJson(
  status: number,
  code: string,
  message: string,
): NextResponse {
  return NextResponse.json(
    { error: code, code, message },
    { status, headers: GALLERY_UPLOAD_SECURITY_HEADERS },
  );
}

export async function authenticateGalleryUploadOwner(
  request: NextRequest,
  client: DbClient,
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: NextResponse }> {
  try {
    const auth = await requireOwner({ headers: request.headers, client });
    return { ok: true, auth };
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return {
        ok: false,
        response: galleryUploadErrorJson(403, 'FORBIDDEN', 'Owner role required'),
      };
    }
    return {
      ok: false,
      response: galleryUploadErrorJson(401, 'UNAUTHORIZED', 'Authentication required'),
    };
  }
}

export function mapGalleryUploadErrorResponse(
  err: unknown,
  contextMeta: { galleryId?: string; uploadId?: string; assetId?: string },
  fallbackMessage: string,
): NextResponse {
  if (err instanceof GalleryUploadError) {
    return galleryUploadErrorJson(err.statusCode, err.code, err.message);
  }
  if (err instanceof InvalidStorageKeyError) {
    return galleryUploadErrorJson(400, err.code, err.message);
  }
  if (err instanceof StorageObjectNotFoundError) {
    return galleryUploadErrorJson(404, err.code, err.message);
  }
  if (err instanceof StorageValidationError) {
    return galleryUploadErrorJson(400, err.code, err.message);
  }

  logger.error(
    {
      ...contextMeta,
      errorClass: err instanceof Error ? err.name : 'UnknownError',
    },
    fallbackMessage,
  );
  return galleryUploadErrorJson(500, 'INTERNAL_ERROR', fallbackMessage);
}
