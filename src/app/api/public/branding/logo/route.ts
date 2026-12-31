import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { studioSettings } from '@/server/db/schema/studio-settings';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import {
  PORTAL_LOGO_ALLOWED_MIME_TYPES,
  BrandingFileNotFoundError,
  TamperedBrandingFileError,
  BrandingStorageValidationError,
  readPortalLogo,
  type PortalLogoAllowedMimeType,
} from '@/server/portal/storage';

export const dynamic = 'force-dynamic';

export interface BrandingLogoRouteContext {
  params?: Promise<Record<string, string | string[]>>;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}

const SANDBOX_BASE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
} as const;

const UNCONFIGURED_HEADERS = {
  ...SANDBOX_BASE_HEADERS,
  'Cache-Control': 'no-store, max-age=0',
} as const;

function isAllowedLogoMimeType(
  value: string | null | undefined,
): value is PortalLogoAllowedMimeType {
  if (!value) return false;
  return (PORTAL_LOGO_ALLOWED_MIME_TYPES as readonly string[]).includes(value);
}

function matchesIfNoneMatch(
  headerValue: string | null,
  expectedEtag: string,
  expectedSha256: string,
): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const normalizedSha = expectedSha256.toLowerCase();
  const candidates = trimmed.split(',').map((part) => part.trim().replace(/^W\//, ''));
  return candidates.includes(expectedEtag) || candidates.includes(normalizedSha);
}

/**
 * Sandboxed public studio branding logo endpoint (`GET /api/public/branding/logo`).
 * Serves verified raster studio logos (`PNG`/`JPEG`/`WebP`) with sandbox CSP, `nosniff`,
 * SHA-256 tamper verification (`500` on mismatch), `If-None-Match` (`304`), and `noindex`.
 */
export async function GET(
  request: NextRequest,
  context?: BrandingLogoRouteContext,
): Promise<NextResponse> {
  const client = context?.client ?? defaultDb;

  try {
    const [row] = await client
      .select({
        portal_logo_storage_key: studioSettings.portal_logo_storage_key,
        portal_logo_sha256: studioSettings.portal_logo_sha256,
        portal_logo_mime_type: studioSettings.portal_logo_mime_type,
      })
      .from(studioSettings)
      .limit(1);

    if (!row?.portal_logo_storage_key || !row.portal_logo_sha256 || !row.portal_logo_mime_type) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'LOGO_NOT_CONFIGURED' },
        { status: 404, headers: UNCONFIGURED_HEADERS },
      );
    }

    if (!isAllowedLogoMimeType(row.portal_logo_mime_type)) {
      logger.error(
        { mimeType: row.portal_logo_mime_type },
        'Portal logo MIME type in database violates raster-only allowlist',
      );
      return NextResponse.json(
        { error: 'INTERNAL_ERROR', code: 'INVALID_LOGO_MIME_TYPE' },
        { status: 500, headers: UNCONFIGURED_HEADERS },
      );
    }

    const buffer = await readPortalLogo(row.portal_logo_storage_key, row.portal_logo_sha256, {
      driver: context?.driver,
      storageDir: context?.storageDir,
    });

    const normalizedSha = row.portal_logo_sha256.toLowerCase();
    const etag = `"${normalizedSha}"`;
    const cachedHeaders = {
      ...SANDBOX_BASE_HEADERS,
      'Cache-Control': 'public, max-age=300, must-revalidate',
      ETag: etag,
    };

    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag, normalizedSha)) {
      return new NextResponse(null, {
        status: 304,
        headers: cachedHeaders,
      });
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        ...cachedHeaders,
        'Content-Type': row.portal_logo_mime_type,
        'Content-Length': String(buffer.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof BrandingFileNotFoundError) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'LOGO_NOT_FOUND' },
        { status: 404, headers: UNCONFIGURED_HEADERS },
      );
    }
    if (err instanceof TamperedBrandingFileError || err instanceof BrandingStorageValidationError) {
      return NextResponse.json(
        { error: 'INTERNAL_ERROR', code: err.code },
        { status: 500, headers: UNCONFIGURED_HEADERS },
      );
    }

    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error serving public portal branding logo',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR' },
      { status: 500, headers: UNCONFIGURED_HEADERS },
    );
  }
}
