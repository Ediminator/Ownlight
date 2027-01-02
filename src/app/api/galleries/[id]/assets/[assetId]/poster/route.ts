import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import type { StorageDriverV2 } from '@/server/storage/driver';
import { GALLERY_POSTER_MAX_BYTES, galleryUuidSchema } from '@/server/galleries/upload-schema';
import { readBoundedPosterBody, uploadGalleryPoster } from '@/server/galleries/uploads';
import {
  GALLERY_UPLOAD_SECURITY_HEADERS,
  authenticateGalleryUploadOwner,
  galleryUploadErrorJson,
  mapGalleryUploadErrorResponse,
} from '@/server/galleries/upload-route-helpers';

export const dynamic = 'force-dynamic';

export interface GalleryAssetPosterRouteContext {
  params: Promise<{ id: string; assetId: string }>;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
}

/**
 * Uploads and EXIF-strips a client-captured JPEG/WebP video poster frame
 * (`POST /api/galleries/[id]/assets/[assetId]/poster`). Owner-only.
 */
export async function POST(
  request: NextRequest,
  context: GalleryAssetPosterRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  const authResult = await authenticateGalleryUploadOwner(request, client);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { id, assetId } = await context.params;
  const galleryIdParsed = galleryUuidSchema.safeParse(id);
  const assetIdParsed = galleryUuidSchema.safeParse(assetId);

  if (!galleryIdParsed.success || !assetIdParsed.success) {
    return galleryUploadErrorJson(400, 'VALIDATION_FAILED', 'Invalid gallery or asset ID');
  }

  try {
    const posterBuffer = await readBoundedPosterBody(request, GALLERY_POSTER_MAX_BYTES);
    const result = await uploadGalleryPoster({
      galleryId: galleryIdParsed.data,
      assetId: assetIdParsed.data,
      posterBuffer,
      auth: authResult.auth,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: GALLERY_UPLOAD_SECURITY_HEADERS,
    });
  } catch (err) {
    return mapGalleryUploadErrorResponse(
      err,
      { galleryId: galleryIdParsed.data, assetId: assetIdParsed.data },
      'Failed to upload gallery video poster',
    );
  }
}
