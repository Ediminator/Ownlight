import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  requireOwnerSession,
  extractBearerToken,
  ForbiddenError,
  type AuthContext,
} from '@/server/auth/guards';
import { questionnaireExportFormatSchema } from '@/server/questionnaires/schema';
import { exportQuestionnaireAnswers } from '@/server/questionnaires/export-answers';
import {
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
} from '@/server/questionnaires/errors';
import { buildAttachmentContentDisposition } from '@/server/questionnaires/public-service';
import { logger } from '@/server/log';

export const dynamic = 'force-dynamic';

interface OwnerExportRouteContext {
  params: Promise<{ id: string }>;
  client?: DbClient;
}

const uuidSchema = z.string().uuid();

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
} as const;

/**
 * Authenticated owner shoot-day export route at `GET /api/questionnaires/[id]/export?format=pdf|md|json` (TASK-0081 / AC-5).
 * Enforces session-only owner authentication (`requireOwnerSession`, explicitly rejecting Bearer API keys
 * per ADR-0006), and streams deterministic PDF (`pdf-lib`), Markdown, or JSON with `Cache-Control: no-store`.
 */
export async function GET(
  request: NextRequest,
  context: OwnerExportRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  // 1. Explicitly reject Bearer API keys even with full wildcard scope (ADR-0006)
  const bearer = extractBearerToken(request.headers);
  if (bearer) {
    return NextResponse.json(
      {
        error: 'FORBIDDEN',
        code: 'FORBIDDEN',
        message: 'API keys are not permitted for questionnaire exports',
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

  // 3. Validate questionnaire ID & format query param
  const { id } = await context.params;
  const idParsed = uuidSchema.safeParse(id);
  if (!idParsed.success) {
    return NextResponse.json(
      { error: 'BAD_REQUEST', code: 'VALIDATION_FAILED', message: 'Invalid questionnaire ID' },
      { status: 400, headers: SECURITY_HEADERS },
    );
  }

  const rawFormat = request.nextUrl.searchParams.get('format') ?? 'pdf';
  const formatParsed = questionnaireExportFormatSchema.safeParse(rawFormat);
  if (!formatParsed.success) {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        code: 'INVALID_EXPORT_FORMAT',
        message: 'format must be one of pdf, md, or json',
      },
      { status: 400, headers: SECURITY_HEADERS },
    );
  }

  // 4. Generate and stream export
  try {
    const exported = await exportQuestionnaireAnswers(idParsed.data, formatParsed.data, {
      auth,
      client,
    });

    return new NextResponse(new Uint8Array(exported.content), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': exported.contentType,
        'Content-Disposition': buildAttachmentContentDisposition(exported.filename),
        'Content-Length': String(exported.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof QuestionnaireNotFoundError) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'Questionnaire not found' },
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
        format: formatParsed.data,
        error: err instanceof Error ? err.message : String(err),
      },
      'Failed to export questionnaire answers',
    );
    return NextResponse.json(
      {
        error: 'INTERNAL_ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Failed to export questionnaire',
      },
      { status: 500, headers: SECURITY_HEADERS },
    );
  }
}
