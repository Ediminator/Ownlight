import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts } from '@/server/db/schema/contracts';
import { resolveClientIp } from '@/server/http/client-ip';
import { logger } from '@/server/log';
import {
  consumePortalViewRateLimit,
  consumeQuestionnaireRateLimit,
} from '@/server/auth/rate-limiter';
import {
  PortalExpiredError,
  PortalUnauthorizedError,
  resolvePortalSessionByCookie,
  resolvePortalSessionByToken,
  type PortalSessionContext,
} from '@/server/portal/service-auth';
import { ContractForbiddenError } from '@/server/contracts/repo';
import {
  ContractDocumentNotFoundError,
  TamperedDocumentError,
  readContractPdf,
  type ContractStorageDriver,
} from '@/server/contracts/storage';
import {
  buildAttachmentContentDisposition,
  deletePortalQuestionnaireFile,
  downloadPortalQuestionnaireFile,
  resolvePortalQuestionnaireSession,
  uploadPortalQuestionnaireFile,
} from '@/server/questionnaires/public-service';
import type { StorageDriver } from '@/server/storage/driver';

export const PORTAL_PROXY_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;

export const MAX_PORTAL_MULTIPART_REQUEST_BYTES = 11 * 1024 * 1024;

const uuidSchema = z.string().uuid();

export interface PortalProxyDeps {
  client?: DbClient;
  contractDriver?: ContractStorageDriver;
  fileDriver?: StorageDriver;
  storageDir?: string;
}

function errorJson(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { error: code, code, message },
    { status, headers: PORTAL_PROXY_SECURITY_HEADERS },
  );
}

function sanitizeContractDownloadFilename(contractNumber: string): string {
  const safe = contractNumber.replaceAll(/[^A-Za-z0-9_-]+/g, '-').replaceAll(/^-+|-+$/g, '');
  return `${safe || 'contract'}-signed.pdf`;
}

/**
 * Verifies same-origin `Origin` or `Referer` against `AUTH_URL`, `NEXT_PUBLIC_APP_URL`,
 * and request host/origin for cookie-authenticated portal mutations (fails closed with false).
 */
export function verifyPortalCookieMutationOrigin(request: NextRequest): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }

  const allowedOrigins = new Set<string>();
  const addOrigin = (raw: string | null | undefined): void => {
    if (!raw) return;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedOrigins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin candidates
    }
  };

  addOrigin(process.env.AUTH_URL);
  addOrigin(process.env.NEXT_PUBLIC_APP_URL);
  addOrigin(request.nextUrl.origin);

  const hostHeader = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  const protoHeader = request.headers.get('x-forwarded-proto');
  if (hostHeader) {
    const cleanHost = hostHeader.split(',')[0]?.trim();
    const cleanProto = protoHeader?.split(',')[0]?.trim();
    if (cleanHost) {
      let validHost = false;
      try {
        const parsedHostUrl = new URL(`http://${cleanHost}`);
        validHost = parsedHostUrl.host === cleanHost && parsedHostUrl.pathname === '/';
      } catch {
        validHost = false;
      }
      if (validHost) {
        if (cleanProto === 'http' || cleanProto === 'https') {
          addOrigin(`${cleanProto}://${cleanHost}`);
        } else {
          addOrigin(`http://${cleanHost}`);
          addOrigin(`https://${cleanHost}`);
        }
      }
    }
  }

  if (allowedOrigins.size === 0) {
    return false;
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (originHeader) {
    if (originHeader === 'null') {
      return false;
    }
    try {
      return allowedOrigins.has(new URL(originHeader).origin);
    } catch {
      return false;
    }
  }

  const refererHeader = request.headers.get('referer')?.trim();
  if (refererHeader) {
    try {
      return allowedOrigins.has(new URL(refererHeader).origin);
    } catch {
      return false;
    }
  }

  return false;
}

async function enforcePreDbPortalRateLimit(
  clientIp: string,
  kind: 'view' | 'upload',
  client: DbClient,
): Promise<NextResponse | null> {
  try {
    const res =
      kind === 'upload'
        ? await consumeQuestionnaireRateLimit(clientIp, 'upload', client)
        : await consumePortalViewRateLimit(clientIp, client);
    if (!res.allowed) {
      return errorJson(429, 'RATE_LIMITED', 'Too Many Requests');
    }
    return null;
  } catch {
    return errorJson(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
  }
}

async function authenticatePortalProxySession(
  request: NextRequest,
  authMode: 'token' | 'session',
  token: string | undefined,
  client: DbClient,
): Promise<{ ok: true; session: PortalSessionContext } | { ok: false; response: NextResponse }> {
  try {
    if (authMode === 'token') {
      const trimmed = typeof token === 'string' ? token.trim() : '';
      if (!trimmed || trimmed.length > 256) {
        return {
          ok: false,
          response: errorJson(401, 'PORTAL_UNAUTHORIZED', 'Portal access token is invalid'),
        };
      }
      const session = await resolvePortalSessionByToken(trimmed, client);
      return { ok: true, session };
    }

    const session = await resolvePortalSessionByCookie({ headers: request.headers }, client);
    return { ok: true, session };
  } catch (err) {
    if (err instanceof PortalExpiredError) {
      return {
        ok: false,
        response: errorJson(410, err.code, err.message),
      };
    }
    if (err instanceof PortalUnauthorizedError) {
      return {
        ok: false,
        response: errorJson(401, err.code, err.message),
      };
    }
    throw err;
  }
}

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
 * Shared portal proxy handler for streaming a sealed contract PDF
 * (`GET /api/public/portal/[token]/contracts/[contractId]/pdf` and `GET /api/portal/session/contracts/[contractId]/pdf`).
 */
export async function handlePortalContractPdfDownload(
  request: NextRequest,
  authMode: 'token' | 'session',
  params: { token?: string; contractId: string },
  deps: PortalProxyDeps = {},
): Promise<NextResponse> {
  const client = deps.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';

  const rateErr = await enforcePreDbPortalRateLimit(clientIp, 'view', client);
  if (rateErr) return rateErr;

  const parsedContractId = uuidSchema.safeParse(params.contractId);
  if (!parsedContractId.success) {
    return errorJson(400, 'VALIDATION_FAILED', 'Invalid contract ID');
  }

  const auth = await authenticatePortalProxySession(request, authMode, params.token, client);
  if (!auth.ok) return auth.response;

  const [contractRow] = await client
    .select({
      id: contracts.id,
      projectId: contracts.projectId,
      clientId: contracts.clientId,
      contractNumber: contracts.contractNumber,
      status: contracts.status,
      pdfStorageKey: contracts.pdfStorageKey,
      pdfSha256: contracts.pdfSha256,
    })
    .from(contracts)
    .where(eq(contracts.id, parsedContractId.data))
    .limit(1);

  if (!contractRow) {
    return errorJson(404, 'NOT_FOUND', 'Contract not found');
  }

  if (
    contractRow.projectId !== auth.session.projectId ||
    contractRow.clientId !== auth.session.clientId
  ) {
    return errorJson(403, 'FORBIDDEN', 'Forbidden');
  }

  if (contractRow.status !== 'signed' || !contractRow.pdfStorageKey || !contractRow.pdfSha256) {
    return errorJson(404, 'PDF_NOT_AVAILABLE', 'Signed contract PDF not available');
  }

  try {
    const pdfBuffer = await readContractPdf(
      contractRow.pdfStorageKey,
      contractRow.pdfSha256,
      {
        auth: {
          portalSession: {
            projectId: auth.session.projectId,
            clientId: auth.session.clientId,
            contractId: contractRow.id,
            client,
          },
        },
        client,
        driver: deps.contractDriver,
        storageDir: deps.storageDir,
      },
      client,
    );

    const filename = sanitizeContractDownloadFilename(contractRow.contractNumber);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        ...PORTAL_PROXY_SECURITY_HEADERS,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.byteLength),
      },
    });
  } catch (err) {
    if (err instanceof ContractForbiddenError) {
      return errorJson(403, 'FORBIDDEN', 'Forbidden');
    }
    if (err instanceof TamperedDocumentError) {
      return errorJson(500, 'TAMPERED_DOCUMENT', 'Document integrity verification failed');
    }
    if (err instanceof ContractDocumentNotFoundError) {
      return errorJson(404, 'NOT_FOUND', 'Signed contract PDF not found');
    }
    logger.error(
      {
        contractId: contractRow.id,
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Failed to retrieve portal contract PDF',
    );
    return errorJson(500, 'INTERNAL_ERROR', 'Failed to retrieve contract PDF');
  }
}

/**
 * Shared portal proxy handler for questionnaire file uploads (`POST`).
 */
export async function handlePortalQuestionnaireFileUpload(
  request: NextRequest,
  authMode: 'token' | 'session',
  params: { token?: string; questionnaireId: string },
  deps: PortalProxyDeps = {},
): Promise<NextResponse> {
  if (authMode === 'session' && !verifyPortalCookieMutationOrigin(request)) {
    return errorJson(403, 'FORBIDDEN', 'Cross-site request origin rejected');
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    return errorJson(400, 'INVALID_MULTIPART', 'Request body must be valid multipart/form-data');
  }

  const client = deps.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';

  const rateErr = await enforcePreDbPortalRateLimit(clientIp, 'upload', client);
  if (rateErr) return rateErr;

  const parsedQId = uuidSchema.safeParse(params.questionnaireId);
  if (!parsedQId.success) {
    return errorJson(400, 'VALIDATION_FAILED', 'Invalid questionnaire ID');
  }

  const rawContentLength = request.headers.get('content-length');
  if (rawContentLength !== null) {
    const parsedLen = Number(rawContentLength);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_PORTAL_MULTIPART_REQUEST_BYTES) {
      return errorJson(
        413,
        'FILE_TOO_LARGE',
        'Multipart upload payload exceeds maximum allowed size',
      );
    }
  }

  const auth = await authenticatePortalProxySession(request, authMode, params.token, client);
  if (!auth.ok) return auth.response;

  const qResolution = await resolvePortalQuestionnaireSession(
    { projectId: auth.session.projectId, clientId: auth.session.clientId },
    parsedQId.data,
    'mutate',
    client,
  );
  if (!qResolution.ok) {
    return errorJson(qResolution.statusCode, qResolution.code, qResolution.error);
  }

  const boundedBody = await readBoundedMultipartBody(request, MAX_PORTAL_MULTIPART_REQUEST_BYTES);
  if (!boundedBody.ok) {
    return errorJson(boundedBody.statusCode, boundedBody.code, boundedBody.error);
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
    return errorJson(400, 'INVALID_MULTIPART', 'Request body must be valid multipart/form-data');
  }

  const rawFieldId = formData.get('fieldId');
  const rawFile = formData.get('file');

  if (typeof rawFieldId !== 'string' || !rawFieldId.trim()) {
    return errorJson(400, 'MISSING_FIELD_ID', 'fieldId form field is required');
  }

  if (!rawFile || typeof rawFile === 'string' || typeof rawFile.arrayBuffer !== 'function') {
    return errorJson(400, 'MISSING_FILE', 'file upload part is required');
  }

  try {
    const rawBuffer = Buffer.from(await rawFile.arrayBuffer());
    const filename =
      'name' in rawFile && typeof rawFile.name === 'string' ? rawFile.name : undefined;

    const outcome = await uploadPortalQuestionnaireFile({
      portalSession: {
        projectId: auth.session.projectId,
        clientId: auth.session.clientId,
      },
      questionnaire: qResolution.questionnaire,
      fieldId: rawFieldId,
      filename,
      rawBuffer,
      client,
      driver: deps.fileDriver,
      storageDir: deps.storageDir,
    });

    if (!outcome.ok) {
      return errorJson(outcome.statusCode, outcome.code, outcome.error);
    }

    return NextResponse.json(outcome.file, {
      status: 201,
      headers: PORTAL_PROXY_SECURITY_HEADERS,
    });
  } catch (err) {
    logger.error(
      {
        questionnaireId: parsedQId.data,
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Unexpected error handling portal questionnaire file upload',
    );
    return errorJson(500, 'INTERNAL_ERROR', 'Failed to process uploaded file');
  }
}

/**
 * Shared portal proxy handler for questionnaire file download (`GET`).
 */
export async function handlePortalQuestionnaireFileDownload(
  request: NextRequest,
  authMode: 'token' | 'session',
  params: { token?: string; questionnaireId: string; fileId: string },
  deps: PortalProxyDeps = {},
): Promise<NextResponse> {
  const client = deps.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';

  const rateErr = await enforcePreDbPortalRateLimit(clientIp, 'view', client);
  if (rateErr) return rateErr;

  const parsedQId = uuidSchema.safeParse(params.questionnaireId);
  const parsedFileId = uuidSchema.safeParse(params.fileId);
  if (!parsedQId.success || !parsedFileId.success) {
    return errorJson(400, 'VALIDATION_FAILED', 'Invalid questionnaire or file ID');
  }

  const auth = await authenticatePortalProxySession(request, authMode, params.token, client);
  if (!auth.ok) return auth.response;

  try {
    const outcome = await downloadPortalQuestionnaireFile({
      portalSession: {
        projectId: auth.session.projectId,
        clientId: auth.session.clientId,
      },
      questionnaireId: parsedQId.data,
      fileId: parsedFileId.data,
      client,
      driver: deps.fileDriver,
      storageDir: deps.storageDir,
    });

    if (!outcome.ok) {
      return errorJson(outcome.statusCode, outcome.code, outcome.error);
    }

    return new NextResponse(new Uint8Array(outcome.buffer), {
      status: 200,
      headers: {
        ...PORTAL_PROXY_SECURITY_HEADERS,
        'Content-Type': outcome.file.mimeType,
        'Content-Disposition': buildAttachmentContentDisposition(outcome.file.originalFilename),
        'Content-Length': String(outcome.buffer.byteLength),
      },
    });
  } catch (err) {
    logger.error(
      {
        fileId: parsedFileId.data,
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Unexpected error streaming portal questionnaire file',
    );
    return errorJson(500, 'INTERNAL_ERROR', 'Failed to retrieve file');
  }
}

/**
 * Shared portal proxy handler for questionnaire file deletion (`DELETE`).
 */
export async function handlePortalQuestionnaireFileDelete(
  request: NextRequest,
  authMode: 'token' | 'session',
  params: { token?: string; questionnaireId: string; fileId: string },
  deps: PortalProxyDeps = {},
): Promise<NextResponse> {
  if (authMode === 'session' && !verifyPortalCookieMutationOrigin(request)) {
    return errorJson(403, 'FORBIDDEN', 'Cross-site request origin rejected');
  }

  const client = deps.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';

  const rateErr = await enforcePreDbPortalRateLimit(clientIp, 'view', client);
  if (rateErr) return rateErr;

  const parsedQId = uuidSchema.safeParse(params.questionnaireId);
  const parsedFileId = uuidSchema.safeParse(params.fileId);
  if (!parsedQId.success || !parsedFileId.success) {
    return errorJson(400, 'VALIDATION_FAILED', 'Invalid questionnaire or file ID');
  }

  const auth = await authenticatePortalProxySession(request, authMode, params.token, client);
  if (!auth.ok) return auth.response;

  try {
    const outcome = await deletePortalQuestionnaireFile({
      portalSession: {
        projectId: auth.session.projectId,
        clientId: auth.session.clientId,
      },
      questionnaireId: parsedQId.data,
      fileId: parsedFileId.data,
      client,
      driver: deps.fileDriver,
      storageDir: deps.storageDir,
    });

    if (!outcome.ok) {
      return errorJson(outcome.statusCode, outcome.code, outcome.error);
    }

    return NextResponse.json(
      { success: true, deletedFileId: outcome.deletedFileId },
      { status: 200, headers: PORTAL_PROXY_SECURITY_HEADERS },
    );
  } catch (err) {
    logger.error(
      {
        fileId: parsedFileId.data,
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Unexpected error deleting portal questionnaire file',
    );
    return errorJson(500, 'INTERNAL_ERROR', 'Failed to delete file');
  }
}
