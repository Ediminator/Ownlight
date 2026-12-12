import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  requireOwnerSession,
  extractBearerToken,
  ForbiddenError,
  type AuthContext,
} from '@/server/auth/guards';
import {
  getContractById,
  ContractNotFoundError,
  ContractForbiddenError,
} from '@/server/contracts/repo';
import {
  readContractPdf,
  TamperedDocumentError,
  ContractDocumentNotFoundError,
} from '@/server/contracts/storage';
import { logger } from '@/server/log';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
  client?: DbClient;
}

const uuidSchema = z.string().uuid();

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
} as const;

function sanitizeDownloadFilename(contractNumber: string): string {
  const safe = contractNumber.replaceAll(/[^A-Za-z0-9_-]+/g, '-').replaceAll(/^-+|-+$/g, '');
  return `${safe || 'contract'}.pdf`;
}

/**
 * Authenticated owner sealed contract PDF download route handler at /api/contracts/[id]/pdf (TASK-0071 / AC-3 / I1-CI01).
 * Enforces session-only owner authentication (requireOwnerSession, rejecting Bearer API keys per ADR-0006),
 * verifies contract ownership/existence and SHA-256 integrity via readContractPdf,
 * and streams binary PDF with Content-Disposition: inline; filename="[contract_number].pdf".
 */
export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const client = context.client ?? defaultDb;

  // 1. Reject API keys even with full wildcard scope (ADR-0006 / I1-CI01)
  const bearer = extractBearerToken(request.headers);
  if (bearer) {
    return NextResponse.json(
      {
        error: 'FORBIDDEN',
        code: 'FORBIDDEN',
        message: 'API keys are not permitted for contract PDF downloads',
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

  // 3. Validate contract ID UUID parameter
  const { id } = await context.params;
  const idParsed = uuidSchema.safeParse(id);
  if (!idParsed.success) {
    return NextResponse.json(
      { error: 'BAD_REQUEST', code: 'VALIDATION_FAILED', message: 'Invalid contract ID' },
      { status: 400, headers: SECURITY_HEADERS },
    );
  }

  // 3. Verify contract existence and owner access
  let contract;
  try {
    contract = await getContractById(idParsed.data, { auth, client }, client);
  } catch (err) {
    if (err instanceof ContractNotFoundError) {
      return NextResponse.json(
        { error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'Contract not found' },
        { status: 404, headers: SECURITY_HEADERS },
      );
    }
    if (err instanceof ContractForbiddenError) {
      return NextResponse.json(
        { error: 'FORBIDDEN', code: 'FORBIDDEN', message: 'Forbidden' },
        { status: 403, headers: SECURITY_HEADERS },
      );
    }
    logger.error(
      { contractId: idParsed.data, error: err instanceof Error ? err.message : String(err) },
      'Failed to load contract metadata for PDF download',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', code: 'INTERNAL_ERROR', message: 'Failed to load contract' },
      { status: 500, headers: SECURITY_HEADERS },
    );
  }

  // 4. Verify contract is fully signed and has sealed PDF metadata
  if (contract.status !== 'signed' || !contract.pdfStorageKey || !contract.pdfSha256) {
    return NextResponse.json(
      {
        error: 'NOT_FOUND',
        code: 'PDF_NOT_AVAILABLE',
        message: 'Signed contract PDF is not available',
      },
      { status: 404, headers: SECURITY_HEADERS },
    );
  }

  // 5. Read PDF from private storage with SHA-256 integrity verification
  try {
    const pdfBuffer = await readContractPdf(
      contract.pdfStorageKey,
      contract.pdfSha256,
      { auth, client },
      client,
    );

    const filename = sanitizeDownloadFilename(contract.contractNumber);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof TamperedDocumentError) {
      return NextResponse.json(
        {
          error: 'INTERNAL_ERROR',
          code: 'TAMPERED_DOCUMENT',
          message: 'Document integrity verification failed',
        },
        { status: 500, headers: SECURITY_HEADERS },
      );
    }
    if (err instanceof ContractDocumentNotFoundError) {
      return NextResponse.json(
        {
          error: 'NOT_FOUND',
          code: 'NOT_FOUND',
          message: 'Signed contract PDF not found',
        },
        { status: 404, headers: SECURITY_HEADERS },
      );
    }
    logger.error(
      {
        contractId: contract.id,
        error: err instanceof Error ? err.message : String(err),
      },
      'Failed to stream sealed contract PDF',
    );
    return NextResponse.json(
      {
        error: 'INTERNAL_ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Failed to retrieve contract PDF',
      },
      { status: 500, headers: SECURITY_HEADERS },
    );
  }
}
