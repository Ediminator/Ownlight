import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts } from '@/server/db/schema/contracts';
import { resolveClientIp } from '@/server/http/client-ip';
import { consumeContractRateLimit } from '@/server/auth/rate-limiter';
import { hashContractToken } from '@/server/contracts/token';
import {
  readContractPdf,
  TamperedDocumentError,
  ContractDocumentNotFoundError,
} from '@/server/contracts/storage';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ token: string }>;
  client?: DbClient;
}

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
} as const;

function sanitizeDownloadFilename(contractNumber: string): string {
  const safe = contractNumber.replaceAll(/[^A-Za-z0-9_-]+/g, '-').replaceAll(/^-+|-+$/g, '');
  return `${safe || 'contract'}-signed.pdf`;
}

/**
 * Public cookieless sealed contract PDF download endpoint at /c/[token]/pdf (TASK-0070 / AC-6, AC-7).
 * Enforces fail-closed 30 req/min IP rate limiting, token verification, and SHA-256 integrity validation.
 */
export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const { token } = await context.params;
  const clientIp = resolveClientIp(request.headers) ?? '127.0.0.1';

  // 1. Fail-closed atomic IP rate limit (30 requests/minute)
  try {
    const rateCheck = await consumeContractRateLimit(clientIp, client);
    if (!rateCheck.allowed) {
      return new NextResponse('Too Many Requests', {
        status: 429,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
        },
      });
    }
  } catch {
    return new NextResponse('Service Unavailable', {
      status: 503,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  }

  // 2. Validate token parameter
  if (!token || typeof token !== 'string' || token.length > 256) {
    return new NextResponse('Contract not found', {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  }

  const tokenHash = hashContractToken(token);

  // 3. Query active non-revoked contract by token hash
  const [contract] = await client
    .select({
      id: contracts.id,
      contractNumber: contracts.contractNumber,
      status: contracts.status,
      pdfStorageKey: contracts.pdfStorageKey,
      pdfSha256: contracts.pdfSha256,
    })
    .from(contracts)
    .where(and(eq(contracts.tokenHash, tokenHash), isNull(contracts.tokenRevokedAt)))
    .limit(1);

  if (contract?.status !== 'signed' || !contract.pdfStorageKey || !contract.pdfSha256) {
    return new NextResponse('Signed contract PDF not available', {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  }

  // 4. Read PDF from private storage and verify SHA-256 seal
  try {
    const pdfBuffer = await readContractPdf(
      contract.pdfStorageKey,
      contract.pdfSha256,
      {
        auth: {
          tokenSession: {
            contractId: contract.id,
            tokenHash,
            client,
          },
        },
        client,
      },
      client,
    );

    const filename = sanitizeDownloadFilename(contract.contractNumber);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof TamperedDocumentError) {
      return new NextResponse('Document integrity verification failed', {
        status: 500,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
        },
      });
    }
    if (err instanceof ContractDocumentNotFoundError) {
      return new NextResponse('Signed contract PDF not found', {
        status: 404,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
        },
      });
    }
    return new NextResponse('Failed to retrieve contract PDF', {
      status: 500,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  }
}
