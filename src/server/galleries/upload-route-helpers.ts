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

/**
 * Checks whether a request declares `Content-Type: application/json`.
 */
export function isJsonContentType(request: NextRequest): boolean {
  const raw = request.headers.get('content-type')?.trim().toLowerCase() ?? '';
  const mediaType = raw.split(';')[0]?.trim() ?? '';
  return mediaType === 'application/json';
}

/**
 * Verifies same-origin `Sec-Fetch-Site`, `Origin`, or `Referer` against `AUTH_URL`,
 * `NEXT_PUBLIC_APP_URL`, and request host/origin for cookie-authenticated mutations.
 * Fails closed (`false`) on missing or mismatched origin metadata.
 */
export function verifyGalleryUploadSameOrigin(request: NextRequest): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }

  const allowedOrigins = new Set<string>();
  const addOrigin = (raw: string | null | undefined): void => {
    if (!raw) return;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedOrigins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin candidates
    }
  };

  addOrigin(process.env.AUTH_URL);
  addOrigin(process.env.NEXT_PUBLIC_APP_URL);
  addOrigin(request.nextUrl.origin);

  const hostHeader = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  const protoHeader = request.headers.get('x-forwarded-proto');
  if (hostHeader) {
    const cleanHost = hostHeader.split(',')[0]?.trim();
    const cleanProto = protoHeader?.split(',')[0]?.trim();
    if (cleanHost) {
      let validHost = false;
      try {
        const parsedHostUrl = new URL(`http://${cleanHost}`);
        validHost = parsedHostUrl.host === cleanHost && parsedHostUrl.pathname === '/';
      } catch {
        validHost = false;
      }
      if (validHost) {
        if (cleanProto === 'http' || cleanProto === 'https') {
          addOrigin(`${cleanProto}://${cleanHost}`);
        } else {
          addOrigin(`http://${cleanHost}`);
          addOrigin(`https://${cleanHost}`);
        }
      }
    }
  }

  if (allowedOrigins.size === 0) {
    return false;
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (originHeader) {
    if (originHeader === 'null') {
      return false;
    }
    try {
      return allowedOrigins.has(new URL(originHeader).origin);
    } catch {
      return false;
    }
  }

  const refererHeader = request.headers.get('referer')?.trim();
  if (refererHeader) {
    try {
      return allowedOrigins.has(new URL(refererHeader).origin);
    } catch {
      return false;
    }
  }

  return false;
}

export async function authenticateGalleryUploadOwner(
  request: NextRequest,
  client: DbClient,
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: NextResponse }> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ headers: request.headers, client });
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

  const method = request.method.toUpperCase();
  if (auth.authType === 'session' && method !== 'GET' && method !== 'HEAD') {
    if (!verifyGalleryUploadSameOrigin(request)) {
      return {
        ok: false,
        response: galleryUploadErrorJson(403, 'FORBIDDEN', 'Cross-origin request forbidden'),
      };
    }
  }

  return { ok: true, auth };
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
