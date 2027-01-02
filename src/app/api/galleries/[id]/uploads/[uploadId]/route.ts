import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import type { StorageDriverV2 } from '@/server/storage/driver';
import { galleryUuidSchema } from '@/server/galleries/upload-schema';
import { abortGalleryUpload, getGalleryUploadStatus } from '@/server/galleries/uploads';
import {
  GALLERY_UPLOAD_SECURITY_HEADERS,
  authenticateGalleryUploadOwner,
  galleryUploadErrorJson,
  mapGalleryUploadErrorResponse,
} from '@/server/galleries/upload-route-helpers';

export const dynamic = 'force-dynamic';

export interface GalleryUploadSessionRouteContext {
  params: Promise<{ id: string; uploadId: string }>;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
}

/**
 * Returns resumable chunk receipt status (`GET /api/galleries/[id]/uploads/[uploadId]`).
 * Owner-only.
 */
export async function GET(
  request: NextRequest,
  context: GalleryUploadSessionRouteContext,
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

  try {
    const status = await getGalleryUploadStatus({
      galleryId: galleryIdParsed.data,
      uploadId: uploadIdParsed.data,
      auth: authResult.auth,
      client,
    });

    return NextResponse.json(status, {
      status: 200,
      headers: GALLERY_UPLOAD_SECURITY_HEADERS,
    });
  } catch (err) {
    return mapGalleryUploadErrorResponse(
      err,
      { galleryId: galleryIdParsed.data, uploadId: uploadIdParsed.data },
      'Failed to load gallery upload status',
    );
  }
}

/**
 * Aborts an in-progress upload session and deletes temporary part objects
 * (`DELETE /api/galleries/[id]/uploads/[uploadId]`). Owner-only.
 */
export async function DELETE(
  request: NextRequest,
  context: GalleryUploadSessionRouteContext,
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

  try {
    const aborted = await abortGalleryUpload({
      galleryId: galleryIdParsed.data,
      uploadId: uploadIdParsed.data,
      auth: authResult.auth,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
    });

    return NextResponse.json(aborted, {
      status: 200,
      headers: GALLERY_UPLOAD_SECURITY_HEADERS,
    });
  } catch (err) {
    return mapGalleryUploadErrorResponse(
      err,
      { galleryId: galleryIdParsed.data, uploadId: uploadIdParsed.data },
      'Failed to abort gallery upload session',
    );
  }
}
