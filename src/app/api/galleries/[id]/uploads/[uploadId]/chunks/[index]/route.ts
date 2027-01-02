import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import type { StorageDriverV2 } from '@/server/storage/driver';
import {
  GALLERY_UPLOAD_CHUNK_SIZE_BYTES,
  chunkIndexSchema,
  chunkSha256Schema,
  galleryUuidSchema,
} from '@/server/galleries/upload-schema';
import {
  assertGalleryUploadSessionAcceptingChunk,
  readBoundedRequestBody,
  receiveGalleryUploadChunk,
} from '@/server/galleries/uploads';
import {
  GALLERY_UPLOAD_SECURITY_HEADERS,
  authenticateGalleryUploadOwner,
  galleryUploadErrorJson,
  mapGalleryUploadErrorResponse,
} from '@/server/galleries/upload-route-helpers';

export const dynamic = 'force-dynamic';

export interface GalleryUploadChunkRouteContext {
  params: Promise<{ id: string; uploadId: string; index: string }>;
  client?: DbClient;
  driver?: StorageDriverV2;
  storageDir?: string;
}

/**
 * Receives a single bounded upload chunk (`PUT /api/galleries/[id]/uploads/[uploadId]/chunks/[index]`).
 * Owner-only; verifies `X-Chunk-Sha256`, chunk bounds, and magic bytes on index 0.
 */
export async function PUT(
  request: NextRequest,
  context: GalleryUploadChunkRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  const authResult = await authenticateGalleryUploadOwner(request, client);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { id, uploadId, index } = await context.params;
  const galleryIdParsed = galleryUuidSchema.safeParse(id);
  const uploadIdParsed = galleryUuidSchema.safeParse(uploadId);
  const indexParsed = chunkIndexSchema.safeParse(index);

  if (!galleryIdParsed.success || !uploadIdParsed.success || !indexParsed.success) {
    return galleryUploadErrorJson(
      400,
      'VALIDATION_FAILED',
      'Invalid gallery, upload, or chunk index',
    );
  }

  const rawSha = request.headers.get('x-chunk-sha256') ?? '';
  const shaParsed = chunkSha256Schema.safeParse(rawSha);
  if (!shaParsed.success) {
    return galleryUploadErrorJson(
      400,
      'VALIDATION_FAILED',
      'Valid X-Chunk-Sha256 header is required',
    );
  }

  try {
    const sessionMeta = await assertGalleryUploadSessionAcceptingChunk({
      galleryId: galleryIdParsed.data,
      uploadId: uploadIdParsed.data,
      chunkIndex: indexParsed.data,
      auth: authResult.auth,
      client,
    });

    const maxAllowedBytes = Math.min(GALLERY_UPLOAD_CHUNK_SIZE_BYTES, sessionMeta.chunkSizeBytes);
    const chunkBuffer = await readBoundedRequestBody(request, maxAllowedBytes);

    const result = await receiveGalleryUploadChunk({
      galleryId: galleryIdParsed.data,
      uploadId: uploadIdParsed.data,
      chunkIndex: indexParsed.data,
      chunkSha256: shaParsed.data,
      chunkBuffer,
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
      { galleryId: galleryIdParsed.data, uploadId: uploadIdParsed.data },
      'Failed to process gallery upload chunk',
    );
  }
}
