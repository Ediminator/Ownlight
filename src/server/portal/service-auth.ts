import 'server-only';
import { cookies } from 'next/headers';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { portalLinks, portalSessions } from '@/server/db/schema/portal';
import { projects } from '@/server/db/schema/projects';
import { clients, type ClientLocale } from '@/server/db/schema/clients';
import { hashPortalToken } from '@/server/portal/token';
import { shouldUseSecureCookies } from '@/server/auth/session';

export const PORTAL_SECURE_COOKIE_NAME = '__Host-ownlight_portal' as const;
export const PORTAL_STANDARD_COOKIE_NAME = 'ownlight_portal' as const;

export const PORTAL_SESSION_SLIDING_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const PORTAL_SESSION_SLIDING_MS = PORTAL_SESSION_SLIDING_SECONDS * 1000;
export const PORTAL_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

const MAX_RAW_TOKEN_LENGTH = 256;

export class PortalUnauthorizedError extends Error {
  public readonly code = 'PORTAL_UNAUTHORIZED';
  public readonly statusCode = 401;

  constructor(message = 'Portal access token or session is invalid or revoked') {
    super(message);
    this.name = 'PortalUnauthorizedError';
  }
}

export class PortalExpiredError extends Error {
  public readonly code = 'PORTAL_EXPIRED';
  public readonly statusCode = 410;

  constructor(message = 'Portal access token or session has expired') {
    super(message);
    this.name = 'PortalExpiredError';
  }
}

export class PortalForbiddenError extends Error {
  public readonly code = 'FORBIDDEN';
  public readonly statusCode = 403;

  constructor(message = 'Portal session does not have access to this resource') {
    super(message);
    this.name = 'PortalForbiddenError';
  }
}

export interface PortalSessionContext {
  portalLinkId: string;
  projectId: string;
  clientId: string;
  contactId: string | null;
  accessMode: 'token' | 'session';
  locale?: ClientLocale;
}

export interface PortalCookieOptions {
  nodeEnv?: string;
  authUrl?: string;
  maxAgeSeconds?: number;
}

export interface PortalCookieAttributes {
  name: typeof PORTAL_SECURE_COOKIE_NAME | typeof PORTAL_STANDARD_COOKIE_NAME;
  httpOnly: true;
  sameSite: 'lax';
  secure: boolean;
  path: '/';
  maxAge: number;
}

export interface PortalCookieStoreLike {
  get: (name: string) => { value: string } | undefined;
  set: (
    name: string,
    value: string,
    options?: {
      httpOnly?: boolean;
      sameSite?: 'lax' | 'strict' | 'none';
      secure?: boolean;
      path?: string;
      maxAge?: number;
    },
  ) => void;
  delete: (name: string) => void;
}

export interface ResolvePortalCookieOptions extends PortalCookieOptions {
  rawToken?: string;
  headers?: Headers | Record<string, string | undefined>;
  cookieStore?: PortalCookieStoreLike;
}

/**
 * Resolves the portal session cookie name matching Better-Auth's HTTPS vs HTTP-LAN parity:
 * `__Host-ownlight_portal` over HTTPS in production; `ownlight_portal` on plain HTTP LAN or non-prod.
 */
export function getPortalCookieName(
  options?: Pick<PortalCookieOptions, 'nodeEnv' | 'authUrl'>,
): typeof PORTAL_SECURE_COOKIE_NAME | typeof PORTAL_STANDARD_COOKIE_NAME {
  const secure = shouldUseSecureCookies(options?.nodeEnv, options?.authUrl);
  return secure ? PORTAL_SECURE_COOKIE_NAME : PORTAL_STANDARD_COOKIE_NAME;
}

/**
 * Returns strict cookie flags for magic-link portal sessions (`HttpOnly`, `SameSite=Lax`, `Path=/`,
 * `__Host-` + `Secure` over HTTPS in production, `Secure: false` only on plain HTTP LAN / non-prod).
 */
export function getPortalCookieAttributes(options?: PortalCookieOptions): PortalCookieAttributes {
  const secure = shouldUseSecureCookies(options?.nodeEnv, options?.authUrl);
  return {
    name: secure ? PORTAL_SECURE_COOKIE_NAME : PORTAL_STANDARD_COOKIE_NAME,
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: options?.maxAgeSeconds ?? PORTAL_SESSION_SLIDING_SECONDS,
  };
}

/**
 * Writes the portal session cookie using `next/headers` `cookies()` (or an injected cookie store).
 */
export async function setPortalSessionCookie(
  rawToken: string,
  options?: PortalCookieOptions & { cookieStore?: PortalCookieStoreLike },
): Promise<PortalCookieAttributes> {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length > MAX_RAW_TOKEN_LENGTH) {
    throw new PortalUnauthorizedError('Invalid portal session token');
  }

  const attrs = getPortalCookieAttributes(options);
  const store = options?.cookieStore ?? (await cookies());
  store.set(attrs.name, rawToken, {
    httpOnly: attrs.httpOnly,
    sameSite: attrs.sameSite,
    secure: attrs.secure,
    path: attrs.path,
    maxAge: attrs.maxAge,
  });

  return attrs;
}

/**
 * Clears the active portal session cookie using `next/headers` `cookies()` (or an injected store).
 */
export async function clearPortalSessionCookie(
  options?: Pick<PortalCookieOptions, 'nodeEnv' | 'authUrl'> & {
    cookieStore?: PortalCookieStoreLike;
  },
): Promise<void> {
  const cookieName = getPortalCookieName(options);
  const store = options?.cookieStore ?? (await cookies());
  store.delete(cookieName);
}

function extractCookieFromHeader(
  headerSource: Headers | Record<string, string | undefined>,
  cookieName: string,
): string | undefined {
  let rawCookieHeader: string | null | undefined;
  if (typeof (headerSource as Headers).get === 'function') {
    rawCookieHeader = (headerSource as Headers).get('cookie');
  } else {
    const rec = headerSource as Record<string, string | undefined>;
    rawCookieHeader = rec.cookie ?? rec.Cookie;
  }

  if (!rawCookieHeader || typeof rawCookieHeader !== 'string') {
    return undefined;
  }

  const pairs = rawCookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex).trim();
    if (name === cookieName) {
      const val = pair.slice(eqIndex + 1).trim();
      return val.length > 0 ? val : undefined;
    }
  }

  return undefined;
}

async function readPortalCookieValue(
  options?: ResolvePortalCookieOptions,
): Promise<string | undefined> {
  if (options?.rawToken !== undefined) {
    return options.rawToken;
  }

  const cookieName = getPortalCookieName(options);

  if (options?.cookieStore) {
    return options.cookieStore.get(cookieName)?.value;
  }

  try {
    const store = await cookies();
    const fromStore = store.get(cookieName)?.value;
    if (fromStore) {
      return fromStore;
    }
  } catch {
    // Outside Next.js request context (e.g. unit/integration tests)
  }

  if (options?.headers) {
    return extractCookieFromHeader(options.headers, cookieName);
  }

  return undefined;
}

/**
 * Resolves a cookieless `/portal/[token]` session from a raw URL token.
 * Hashes via SHA-256, verifies active unrevoked non-expired `portal_links` and existing project,
 * and returns a project-scoped `PortalSessionContext` (`accessMode: 'token'`).
 */
export async function resolvePortalSessionByToken(
  rawToken: string,
  explicitClient: DbClient = defaultDb,
): Promise<PortalSessionContext> {
  if (
    !rawToken ||
    typeof rawToken !== 'string' ||
    rawToken.trim().length === 0 ||
    rawToken.length > MAX_RAW_TOKEN_LENGTH
  ) {
    throw new PortalUnauthorizedError();
  }

  const tokenHash = hashPortalToken(rawToken);
  const [row] = await explicitClient
    .select({
      portalLinkId: portalLinks.id,
      projectId: portalLinks.projectId,
      clientId: portalLinks.clientId,
      isEnabled: portalLinks.isEnabled,
      revokedAt: portalLinks.revokedAt,
      expiresAt: portalLinks.expiresAt,
      preferredLocale: clients.preferredLocale,
    })
    .from(portalLinks)
    .innerJoin(projects, eq(portalLinks.projectId, projects.id))
    .innerJoin(clients, eq(portalLinks.clientId, clients.id))
    .where(eq(portalLinks.tokenHash, tokenHash))
    .limit(1);

  if (!row || !row.isEnabled || row.revokedAt !== null) {
    throw new PortalUnauthorizedError();
  }

  const now = Date.now();
  if (row.expiresAt !== null && row.expiresAt.getTime() <= now) {
    throw new PortalExpiredError();
  }

  return {
    portalLinkId: row.portalLinkId,
    projectId: row.projectId,
    clientId: row.clientId,
    contactId: null,
    accessMode: 'token',
    locale: row.preferredLocale,
  };
}

/**
 * Resolves a magic-link cookie session from `__Host-ownlight_portal` or `ownlight_portal`.
 * Verifies SHA-256 session token hash, checks session & parent `portal_links` active status,
 * enforces sliding 7-day expiry capped at `max_expires_at` (30 days), and updates `last_seen_at`.
 */
export async function resolvePortalSessionByCookie(
  options?: ResolvePortalCookieOptions,
  explicitClient: DbClient = defaultDb,
): Promise<PortalSessionContext> {
  const rawToken = await readPortalCookieValue(options);
  if (
    !rawToken ||
    typeof rawToken !== 'string' ||
    rawToken.trim().length === 0 ||
    rawToken.length > MAX_RAW_TOKEN_LENGTH
  ) {
    throw new PortalUnauthorizedError();
  }

  const tokenHash = hashPortalToken(rawToken);
  const [row] = await explicitClient
    .select({
      sessionId: portalSessions.id,
      portalLinkId: portalSessions.portalLinkId,
      projectId: portalSessions.projectId,
      clientId: portalSessions.clientId,
      contactId: portalSessions.contactId,
      expiresAt: portalSessions.expiresAt,
      maxExpiresAt: portalSessions.maxExpiresAt,
      revokedAt: portalSessions.revokedAt,
      linkIsEnabled: portalLinks.isEnabled,
      linkRevokedAt: portalLinks.revokedAt,
      linkExpiresAt: portalLinks.expiresAt,
      preferredLocale: clients.preferredLocale,
    })
    .from(portalSessions)
    .innerJoin(portalLinks, eq(portalSessions.portalLinkId, portalLinks.id))
    .innerJoin(projects, eq(portalSessions.projectId, projects.id))
    .innerJoin(clients, eq(portalSessions.clientId, clients.id))
    .where(eq(portalSessions.sessionTokenHash, tokenHash))
    .limit(1);

  if (!row?.linkIsEnabled || row.revokedAt !== null || row.linkRevokedAt !== null) {
    throw new PortalUnauthorizedError();
  }

  const now = new Date();
  const nowMs = now.getTime();
  if (
    (row.linkExpiresAt !== null && row.linkExpiresAt.getTime() <= nowMs) ||
    row.expiresAt.getTime() <= nowMs ||
    row.maxExpiresAt.getTime() <= nowMs
  ) {
    throw new PortalExpiredError();
  }

  const sevenDaysAheadMs = nowMs + PORTAL_SESSION_SLIDING_MS;
  const maxMs = row.maxExpiresAt.getTime();
  const nextExpiresAt = new Date(Math.min(sevenDaysAheadMs, maxMs));

  const [updated] = await explicitClient
    .update(portalSessions)
    .set({
      expiresAt: nextExpiresAt,
      lastSeenAt: now,
    })
    .where(and(eq(portalSessions.id, row.sessionId), isNull(portalSessions.revokedAt)))
    .returning({ id: portalSessions.id });

  if (!updated) {
    throw new PortalUnauthorizedError();
  }

  return {
    portalLinkId: row.portalLinkId,
    projectId: row.projectId,
    clientId: row.clientId,
    contactId: row.contactId,
    accessMode: 'session',
    locale: row.preferredLocale,
  };
}
