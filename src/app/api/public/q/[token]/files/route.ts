import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import { uploadPublicQuestionnaireFile } from '@/server/questionnaires/public-service';

export const dynamic = 'force-dynamic';

interface PublicFilesRouteContext {
  params: Promise<{ token: string }>;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}

const PUBLIC_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
} as const;

/**
 * Public cookieless multipart file upload route handler at `POST /api/public/q/[token]/files` (TASK-0081 / AC-4, AC-6).
 * Enforces fail-closed 10/min IP rate limit, active non-completed token check, schema `file_upload` field
 * verification, magic-byte inspection, EXIF/GPS stripping, per-field limits, and 50 MiB questionnaire cap.
 */
export async function POST(
  request: NextRequest,
  context: PublicFilesRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';
  const { token } = await context.params;

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'INVALID_MULTIPART',
        message: 'Request body must be valid multipart/form-data',
      },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  const rawFieldId = formData.get('fieldId');
  const rawFile = formData.get('file');

  if (typeof rawFieldId !== 'string' || !rawFieldId.trim()) {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'MISSING_FIELD_ID',
        message: 'fieldId form field is required',
      },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  if (!rawFile || typeof rawFile === 'string' || typeof rawFile.arrayBuffer !== 'function') {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'MISSING_FILE',
        message: 'file upload part is required',
      },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  try {
    const arrayBuffer = await rawFile.arrayBuffer();
    const rawBuffer = Buffer.from(arrayBuffer);
    const filename =
      'name' in rawFile && typeof rawFile.name === 'string' ? rawFile.name : undefined;

    const outcome = await uploadPublicQuestionnaireFile({
      token,
      fieldId: rawFieldId,
      filename,
      rawBuffer,
      clientIp,
      client,
      driver: context.driver,
      storageDir: context.storageDir,
    });

    if (!outcome.ok) {
      return NextResponse.json(
        {
          error: outcome.code,
          code: outcome.code,
          message: outcome.error,
        },
        { status: outcome.statusCode, headers: PUBLIC_SECURITY_HEADERS },
      );
    }

    return NextResponse.json(outcome.file, {
      status: 201,
      headers: PUBLIC_SECURITY_HEADERS,
    });
  } catch (err) {
    logger.error(
      { error: err instanceof Error ? err.message : String(err) },
      'Unexpected error handling public questionnaire file upload',
    );
    return NextResponse.json(
      {
        error: 'INTERNAL_ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Failed to process uploaded file',
      },
      { status: 500, headers: PUBLIC_SECURITY_HEADERS },
    );
  }
}
