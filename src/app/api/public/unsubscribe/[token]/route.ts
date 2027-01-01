import { NextRequest, NextResponse } from 'next/server';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { resolveClientIp } from '@/server/http/client-ip';
import { consumeUnsubscribeRateLimit, RateLimitUnavailableError } from '@/server/auth/rate-limiter';
import { confirmUnsubscribeByToken } from '@/server/portal/unsubscribe';
import { logger } from '@/server/log';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4096;
const MAX_TOKEN_LENGTH = 256;

const UNSUBSCRIBE_RESPONSE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
} as const;

export interface UnsubscribeRouteContext {
  params: Promise<{ token: string }>;
  client?: DbClient;
}

async function hasValidOneClickBody(request: NextRequest): Promise<boolean> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();

  try {
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      return formData.get('List-Unsubscribe') === 'One-Click';
    }

    const rawBody = await request.text();
    if (rawBody.length === 0 || rawBody.length > MAX_BODY_BYTES) {
      return false;
    }

    const params = new URLSearchParams(rawBody);
    return params.get('List-Unsubscribe') === 'One-Click';
  } catch {
    return false;
  }
}

/**
 * RFC 8058 One-Click marketing unsubscribe endpoint (`POST /api/public/unsubscribe/[token]`).
 * Enforces fail-closed rate limiting (20/min per anonymized IP) BEFORE DB token lookup,
 * validates `List-Unsubscribe=One-Click` body, idempotently withdraws consent,
 * and applies `Cache-Control: no-store, max-age=0` + `X-Robots-Tag: noindex, nofollow, noarchive` on all responses.
 */
export async function POST(
  request: NextRequest,
  context: UnsubscribeRouteContext,
): Promise<NextResponse> {
  const client = context.client ?? defaultDb;
  const clientIp = resolveClientIp(request.headers) ?? 'unknown';

  // 1. Pre-DB-lookup fail-closed rate limit check (20/min per anonymized IP)
  try {
    const rateCheck = await consumeUnsubscribeRateLimit(clientIp, client);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'RATE_LIMITED' },
        { status: 429, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
      );
    }
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      logger.warn(
        { errorClass: err.name },
        'Unsubscribe route rate limiter unavailable; failing closed',
      );
    } else {
      logger.error(
        { errorClass: err instanceof Error ? err.name : 'UnknownError' },
        'Unexpected error in unsubscribe route rate limiter',
      );
    }
    return NextResponse.json(
      { error: 'SERVICE_UNAVAILABLE' },
      { status: 503, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
    );
  }

  // 2. Validate token parameter
  const { token } = await context.params;
  if (typeof token !== 'string' || token.trim().length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return NextResponse.json(
      { error: 'NOT_FOUND' },
      { status: 404, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
    );
  }

  // 3. Validate RFC 8058 List-Unsubscribe=One-Click payload
  const isValidBody = await hasValidOneClickBody(request);
  if (!isValidBody) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST' },
      { status: 400, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
    );
  }

  // 4. Perform idempotent consent withdrawal
  try {
    const result = await confirmUnsubscribeByToken(token, { db: client });
    if (result.status === 'invalid') {
      return NextResponse.json(
        { error: 'NOT_FOUND' },
        { status: 404, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        unsubscribed: true,
        alreadyWithdrawn: result.alreadyWithdrawn,
      },
      { status: 200, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
    );
  } catch (err) {
    logger.error(
      { errorClass: err instanceof Error ? err.name : 'UnknownError' },
      'Unexpected error in POST /api/public/unsubscribe/[token]',
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR' },
      { status: 500, headers: UNSUBSCRIBE_RESPONSE_HEADERS },
    );
  }
}
