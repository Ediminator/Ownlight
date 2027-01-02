import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import type { StorageDriverV2 } from '@/server/storage/driver';
import { galleryUuidSchema } from '@/server/galleries/upload-schema';
import { completeGalleryUpload, readBoundedJsonBody } from '@/server/galleries/uploads';
import {
  GALLERY_UPLOAD_SECURITY_HEADERS,
  authenticateGalleryUploadOwner,
  galleryUploadErrorJson,
  isJsonContentType,
  mapGalleryUploadErrorResponse,
} from '@/server/galleries/upload-route-helpers';

export const dynamic = 'force-dynamic';

const MAX_COMPLETE_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB (accommodates optional base64 poster)

export interface GalleryUploadCompleteRouteContext {
  params: Promise<{ id: string; uploadId: string }>;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
  quotaBytes?: number | null;
}

/**
 * Assembles received chunks, validates final media & SHA-256, and creates
 * a pending `gallery_assets` row (`POST /api/galleries/[id]/uploads/[uploadId]/complete`).
 * Owner-only.
 */
export async function POST(
  request: NextRequest,
  context: GalleryUploadCompleteRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  const authResult = await authenticateGalleryUploadOwner(request, client);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { id, uploadId } = await context.params;
  const galleryIdParsed = galleryUuidSchema.safeParse(id);
  const uploadIdParsed = galleryUuidSchema.safeParse(uploadId);

  if (!galleryIdParsed.success || !uploadIdParsed.success) {
    return galleryUploadErrorJson(400, 'VALIDATION_FAILED', 'Invalid gallery or upload ID');
  }

  const rawContentType = request.headers.get('content-type')?.trim();
  if (rawContentType && !isJsonContentType(request)) {
    return galleryUploadErrorJson(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Type must be application/json',
    );
  }

  try {
    const body = await readBoundedJsonBody(request, MAX_COMPLETE_BODY_BYTES);
    if (body.hasBody && !isJsonContentType(request)) {
      return galleryUploadErrorJson(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json',
      );
    }
    const result = await completeGalleryUpload({
      galleryId: galleryIdParsed.data,
      uploadId: uploadIdParsed.data,
      auth: authResult.auth,
      input: body.hasBody ? body.data : {},
      client,
      driver: context.driver,
      storageDir: context.storageDir,
      quotaBytes: context.quotaBytes,
    });

    return NextResponse.json(result, {
      status: 201,
      headers: GALLERY_UPLOAD_SECURITY_HEADERS,
    });
  } catch (err) {
    return mapGalleryUploadErrorResponse(
      err,
      { galleryId: galleryIdParsed.data, uploadId: uploadIdParsed.data },
      'Failed to complete gallery upload',
    );
  }
}
