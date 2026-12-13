import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import {
  downloadPublicQuestionnaireFile,
  deletePublicQuestionnaireFile,
  buildAttachmentContentDisposition,
} from '@/server/questionnaires/public-service';

export const dynamic = 'force-dynamic';

interface PublicFileItemRouteContext {
  params: Promise<{ token: string; fileId: string }>;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}

const uuidSchema = z.string().uuid();

const PUBLIC_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
} as const;

/**
 * Public cookieless file download route handler at `GET /api/public/q/[token]/files/[fileId]` (TASK-0081 / AC-4, AC-6).
 * Enforces 30/min IP rate limit, token ownership verification, SHA-256 integrity verification,
 * and `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`.
 */
export async function GET(
  request: NextRequest,
  context: PublicFileItemRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';
  const { token, fileId } = await context.params;

  const parsedFileId = uuidSchema.safeParse(fileId);
  if (!parsedFileId.success) {
    return NextResponse.json(
      { error: 'BAD_REQUEST', code: 'VALIDATION_FAILED', message: 'Invalid file ID' },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  try {
    const outcome = await downloadPublicQuestionnaireFile({
      token,
      fileId: parsedFileId.data,
      clientIp,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
    });

    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.code, code: outcome.code, message: outcome.error },
        { status: outcome.statusCode, headers: PUBLIC_SECURITY_HEADERS },
      );
    }

    return new NextResponse(new Uint8Array(outcome.buffer), {
      status: 200,
      headers: {
        ...PUBLIC_SECURITY_HEADERS,
        'Content-Type': outcome.file.mimeType,
        'Content-Disposition': buildAttachmentContentDisposition(outcome.file.originalFilename),
        'Content-Length': String(outcome.buffer.byteLength),
      },
    });
  } catch (err) {
    logger.error(
      { fileId: parsedFileId.data, error: err instanceof Error ? err.message : String(err) },
      'Unexpected error streaming public questionnaire file',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR', message: 'Failed to retrieve file' },
      { status: 500, headers: PUBLIC_SECURITY_HEADERS },
    );
  }
}

/**
 * Public cookieless file delete route handler at `DELETE /api/public/q/[token]/files/[fileId]` (TASK-0081 / AC-4, AC-6).
 * Enforces 30/min IP rate limit, active non-completed token ownership, storage + DB deletion, and audit event.
 */
export async function DELETE(
  request: NextRequest,
  context: PublicFileItemRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';
  const { token, fileId } = await context.params;

  const parsedFileId = uuidSchema.safeParse(fileId);
  if (!parsedFileId.success) {
    return NextResponse.json(
      { error: 'BAD_REQUEST', code: 'VALIDATION_FAILED', message: 'Invalid file ID' },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  try {
    const outcome = await deletePublicQuestionnaireFile({
      token,
      fileId: parsedFileId.data,
      clientIp,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
    });

    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.code, code: outcome.code, message: outcome.error },
        { status: outcome.statusCode, headers: PUBLIC_SECURITY_HEADERS },
      );
    }

    return NextResponse.json(
      { success: true, deletedFileId: outcome.deletedFileId },
      { status: 200, headers: PUBLIC_SECURITY_HEADERS },
    );
  } catch (err) {
    logger.error(
      { fileId: parsedFileId.data, error: err instanceof Error ? err.message : String(err) },
      'Unexpected error deleting public questionnaire file',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR', message: 'Failed to delete file' },
      { status: 500, headers: PUBLIC_SECURITY_HEADERS },
    );
  }
}
