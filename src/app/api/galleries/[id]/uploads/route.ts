import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import type { StorageDriverV2 } from '@/server/storage/driver';
import { galleryUuidSchema } from '@/server/galleries/upload-schema';
import { initGalleryUpload, readBoundedJsonBody } from '@/server/galleries/uploads';
import {
  GALLERY_UPLOAD_SECURITY_HEADERS,
  authenticateGalleryUploadOwner,
  galleryUploadErrorJson,
  isJsonContentType,
  mapGalleryUploadErrorResponse,
} from '@/server/galleries/upload-route-helpers';

export const dynamic = 'force-dynamic';

const MAX_INIT_BODY_BYTES = 16_384; // 16 KiB

export interface GalleryUploadsRouteContext {
  params: Promise<{ id: string }>;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
  quotaBytes?: number | null;
  maxImageBytes?: number;
  maxVideoBytes?: number;
}

/**
 * Initializes a resumable chunked upload session for a gallery
 * (`POST /api/galleries/[id]/uploads`). Owner-only.
 */
export async function POST(
  request: NextRequest,
  context: GalleryUploadsRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  const authResult = await authenticateGalleryUploadOwner(request, client);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { id } = await context.params;
  const galleryIdParsed = galleryUuidSchema.safeParse(id);
  if (!galleryIdParsed.success) {
    return galleryUploadErrorJson(400, 'VALIDATION_FAILED', 'Invalid gallery ID');
  }

  if (!isJsonContentType(request)) {
    return galleryUploadErrorJson(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Type must be application/json',
    );
  }

  try {
    const body = await readBoundedJsonBody(request, MAX_INIT_BODY_BYTES);
    if (!body.hasBody) {
      return galleryUploadErrorJson(400, 'VALIDATION_FAILED', 'Request body is required');
    }

    const result = await initGalleryUpload({
      galleryId: galleryIdParsed.data,
      auth: authResult.auth,
      input: body.data,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
      quotaBytes: context.quotaBytes,
      maxImageBytes: context.maxImageBytes,
      maxVideoBytes: context.maxVideoBytes,
    });

    return NextResponse.json(result, {
      status: 201,
      headers: GALLERY_UPLOAD_SECURITY_HEADERS,
    });
  } catch (err) {
    return mapGalleryUploadErrorResponse(
      err,
      { galleryId: galleryIdParsed.data },
      'Failed to initialize gallery upload',
    );
  }
}
