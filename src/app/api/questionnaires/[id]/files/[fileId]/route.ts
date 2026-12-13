import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  requireOwnerSession,
  extractBearerToken,
  ForbiddenError,
  type AuthContext,
} from '@/server/auth/guards';
import type { StorageDriver } from '@/server/storage/driver';
import {
  getQuestionnaireById,
  getQuestionnaireFileById,
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
} from '@/server/questionnaires/repo';
import {
  readQuestionnaireFile,
  TamperedQuestionnaireFileError,
  QuestionnaireFileNotFoundError,
} from '@/server/questionnaires/storage';
import { buildAttachmentContentDisposition } from '@/server/questionnaires/public-service';
import { logger } from '@/server/log';

export const dynamic = 'force-dynamic';

interface OwnerFileDownloadRouteContext {
  params: Promise<{ id: string; fileId: string }>;
  client?: DbClient;
  driver?: StorageDriver;
  storageDir?: string;
}

const uuidSchema = z.string().uuid();

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
} as const;

/**
 * Authenticated owner questionnaire file download route at `GET /api/questionnaires/[id]/files/[fileId]` (TASK-0081 / AC-5).
 * Enforces session-only owner authentication (`requireOwnerSession`, explicitly rejecting Bearer API keys
 * per ADR-0006), SHA-256 verification, and `Content-Disposition: attachment` + `nosniff` streaming.
 */
export async function GET(
  request: NextRequest,
  context: OwnerFileDownloadRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  // 1. Explicitly reject Bearer API keys even with full wildcard scope (ADR-0006)
  const bearer = extractBearerToken(request.headers);
  if (bearer) {
    return NextResponse.json(
      {
        error: 'FORBIDDEN',
        code: 'FORBIDDEN',
        message: 'API keys are not permitted for questionnaire file downloads',
      },
      { status: 403, headers: SECURITY_HEADERS },
    );
  }

  // 2. Web session authentication & owner role check (session-only, ADR-0006)
  let auth: AuthContext;
  try {
    auth = await requireOwnerSession({ headers: request.headers, client });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        { error: 'FORBIDDEN', code: 'FORBIDDEN', message: 'Owner role required' },
        { status: 403, headers: SECURITY_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'UNAUTHORIZED', code: 'UNAUTHORIZED', message: 'Authentication required' },
      { status: 401, headers: SECURITY_HEADERS },
    );
  }

  if (auth.authType !== 'session') {
    return NextResponse.json(
      { error: 'FORBIDDEN', code: 'FORBIDDEN', message: 'Web session required' },
      { status: 403, headers: SECURITY_HEADERS },
    );
  }

  // 3. Validate questionnaire ID & file ID parameters
  const { id, fileId } = await context.params;
  const idParsed = uuidSchema.safeParse(id);
  const fileIdParsed = uuidSchema.safeParse(fileId);
  if (!idParsed.success || !fileIdParsed.success) {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'VALIDATION_FAILED',
        message: 'Invalid questionnaire or file ID',
      },
      { status: 400, headers: SECURITY_HEADERS },
    );
  }

  // 4. Verify questionnaire & file existence + ownership
  let fileRecord;
  try {
    const questionnaire = await getQuestionnaireById(idParsed.data, { auth, client }, client);
    fileRecord = await getQuestionnaireFileById(fileIdParsed.data, { auth, client }, client);
    if (fileRecord.questionnaireId !== questionnaire.id) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'Questionnaire file not found' },
        { status: 404, headers: SECURITY_HEADERS },
      );
    }
  } catch (err) {
    if (err instanceof QuestionnaireNotFoundError) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'Questionnaire file not found' },
        { status: 404, headers: SECURITY_HEADERS },
      );
    }
    if (err instanceof QuestionnaireForbiddenError) {
      return NextResponse.json(
        { error: 'FORBIDDEN', code: 'FORBIDDEN', message: 'Forbidden' },
        { status: 403, headers: SECURITY_HEADERS },
      );
    }
    logger.error(
      {
        questionnaireId: idParsed.data,
        fileId: fileIdParsed.data,
        error: err instanceof Error ? err.message : String(err),
      },
      'Failed to load questionnaire file metadata for owner download',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR', message: 'Failed to load file' },
      { status: 500, headers: SECURITY_HEADERS },
    );
  }

  // 5. Read from private storage with SHA-256 integrity verification
  try {
    const buffer = await readQuestionnaireFile(fileRecord.storageKey, fileRecord.sha256, {
      driver: context.driver,
      storageDir: context.storageDir,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': fileRecord.mimeType,
        'Content-Disposition': buildAttachmentContentDisposition(fileRecord.originalFilename),
        'Content-Length': String(buffer.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof TamperedQuestionnaireFileError) {
      return NextResponse.json(
        {
          error: 'INTERNAL_ERROR',
          code: 'TAMPERED_QUESTIONNAIRE_FILE',
          message: 'File integrity verification failed',
        },
        { status: 500, headers: SECURITY_HEADERS },
      );
    }
    if (err instanceof QuestionnaireFileNotFoundError) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'File not found in storage' },
        { status: 404, headers: SECURITY_HEADERS },
      );
    }
    logger.error(
      {
        questionnaireId: idParsed.data,
        fileId: fileRecord.id,
        error: err instanceof Error ? err.message : String(err),
      },
      'Failed to stream questionnaire file for owner',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR', message: 'Failed to retrieve file' },
      { status: 500, headers: SECURITY_HEADERS },
    );
  }
}
