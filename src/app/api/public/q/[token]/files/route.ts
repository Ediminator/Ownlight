import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import {
  checkPublicRateLimit,
  resolvePublicTokenSession,
  uploadPublicQuestionnaireFile,
} from '@/server/questionnaires/public-service';

export const dynamic = 'force-dynamic';

/**
 * Maximum total HTTP multipart body permitted for a single file upload (10 MiB file + <= 1 MiB framing).
 * Enforced BEFORE buffering or calling `.formData()` (I1-S01).
 */
export const MAX_MULTIPART_REQUEST_BYTES = 11 * 1024 * 1024;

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

type BoundedReadResult =
  { ok: true; buffer: Buffer } | { ok: false; statusCode: number; code: string; error: string };

async function readBoundedMultipartBody(
  request: NextRequest,
  maxBytes: number,
): Promise<BoundedReadResult> {
  if (!request.body) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_MULTIPART',
      error: 'Request body must be valid multipart/form-data',
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore stream cancellation error
          }
          return {
            ok: false,
            statusCode: 413,
            code: 'FILE_TOO_LARGE',
            error: 'Multipart upload payload exceeds maximum allowed size',
          };
        }
        chunks.push(value);
      }
    }
  } catch {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_MULTIPART',
      error: 'Failed to read multipart request body',
    };
  }

  return { ok: true, buffer: Buffer.concat(chunks) };
}

/**
 * Public cookieless multipart file upload route handler at `POST /api/public/q/[token]/files` (TASK-0081 / AC-4, AC-6).
 * Validates `multipart/form-data` Content-Type, enforces fail-closed 10/min IP rate limit,
 * rejects oversized `Content-Length`, verifies active non-completed token, and reads a bounded
 * `<= 11 MiB` stream BEFORE parsing `formData()`, preventing unauthenticated memory exhaustion.
 */
export async function POST(
  request: NextRequest,
  context: PublicFilesRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';
  const { token } = await context.params;

  // 1. Validate Content-Type before touching body or DB
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'INVALID_MULTIPART',
        message: 'Request body must be valid multipart/form-data',
      },
      { status: 400, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  // 2. Enforce fail-closed upload rate limit (10/min per anonymized IP) before reading body
  const rateCheck = await checkPublicRateLimit(clientIp, 'upload', client);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      {
        error: rateCheck.code,
        code: rateCheck.code,
        message: rateCheck.error,
      },
      { status: rateCheck.statusCode, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  // 3. Reject oversized Content-Length before resolving token or reading stream
  const rawContentLength = request.headers.get('content-length');
  if (rawContentLength !== null) {
    const parsedLen = Number(rawContentLength);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_MULTIPART_REQUEST_BYTES) {
      return NextResponse.json(
        {
          error: 'FILE_TOO_LARGE',
          code: 'FILE_TOO_LARGE',
          message: 'Multipart upload payload exceeds maximum allowed size',
        },
        { status: 413, headers: PUBLIC_SECURITY_HEADERS },
      );
    }
  }

  // 4. Verify active non-completed token before buffering request body
  const tokenResolution = await resolvePublicTokenSession(token, 'mutate', client);
  if (!tokenResolution.ok) {
    return NextResponse.json(
      {
        error: tokenResolution.code,
        code: tokenResolution.code,
        message: tokenResolution.error,
      },
      { status: tokenResolution.statusCode, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  // 5. Read bounded stream (<= 11 MiB) and parse multipart formData from bounded buffer
  const boundedBody = await readBoundedMultipartBody(request, MAX_MULTIPART_REQUEST_BYTES);
  if (!boundedBody.ok) {
    return NextResponse.json(
      {
        error: boundedBody.code,
        code: boundedBody.code,
        message: boundedBody.error,
      },
      { status: boundedBody.statusCode, headers: PUBLIC_SECURITY_HEADERS },
    );
  }

  let formData: FormData;
  try {
    const boundedReq = new Request(request.url, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: new Uint8Array(boundedBody.buffer),
    });
    formData = await boundedReq.formData();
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
      skipRateLimit: true,
      preResolved: {
        questionnaire: tokenResolution.questionnaire,
        tokenHash: tokenResolution.tokenHash,
      },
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
