import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const mockHeadersMap = new Map<string, string>();
const mockCookiesMap = new Map<string, string>();
const mockSetCookieCalls: { name: string; value: string; options: Record<string, unknown> }[] = [];
const mockDeleteCookieCalls: string[] = [];

vi.mock('server-only', () => ({}));
vi.mock('next/font/local', () => ({
  default: () => ({
    variable: '--font-geist',
    className: 'font-geist',
  }),
}));
vi.mock('next-intl', () => ({
  hasLocale: (locales: string[], loc: string) => locales.includes(loc),
  useTranslations: () => (key: string) => key,
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('next/headers', () => ({
  headers: () =>
    Promise.resolve({
      get: (key: string) => mockHeadersMap.get(key.toLowerCase()) ?? null,
    }),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesMap.get(name);
        return val !== undefined ? { name, value: val } : undefined;
      },
      set: (name: string, value: string, options: Record<string, unknown> = {}) => {
        mockSetCookieCalls.push({ name, value, options });
      },
      delete: (name: string) => {
        mockDeleteCookieCalls.push(name);
      },
    }),
}));

const mockCheckMfaEnforcement = vi.fn<() => Promise<string | null>>(() =>
  Promise.resolve('/en/settings/security'),
);
vi.mock('@/server/auth/mfa-enforcement', () => ({
  checkMfaEnforcement: () => mockCheckMfaEnforcement(),
}));

vi.mock('@/components/layout/app-shell', () => ({
  AppShell: ({ isAuthRoute, children }: { isAuthRoute: boolean; children: React.ReactNode }) =>
    React.createElement(
      'div',
      { 'data-testid': 'app-shell', 'data-auth-route': String(isAuthRoute) },
      children,
    ),
}));

vi.mock('@/components/theme/theme-provider', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

import middleware, {
  PUBLIC_PATH_SEGMENTS,
  STANDARD_SESSION_COOKIE,
  isPublicPortalRoute,
  isPublicUnsubscribeRoute,
  isCookielessPortalRoute,
} from '@/middleware';
import LocaleLayout from '@/app/[locale]/layout';
import {
  PORTAL_SECURE_COOKIE_NAME,
  PORTAL_STANDARD_COOKIE_NAME,
  PortalUnauthorizedError,
  getPortalCookieName,
  getPortalCookieAttributes,
  setPortalSessionCookie,
  clearPortalSessionCookie,
  resolvePortalSessionByCookie,
} from '@/server/portal/service-auth';

describe('TASK-0107: Portal Middleware, LocaleLayout & HTTP-LAN/HTTPS Cookies', () => {
  const sampleToken = 'abcdef0123456789abcdef0123456789abcdef01234';

  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersMap.clear();
    mockCookiesMap.clear();
    mockSetCookieCalls.length = 0;
    mockDeleteCookieCalls.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('AC-4: registers portal and u in PUBLIC_PATH_SEGMENTS and matches portal/unsubscribe route helpers accurately', () => {
    expect(PUBLIC_PATH_SEGMENTS).toContain('portal');
    expect(PUBLIC_PATH_SEGMENTS).toContain('u');

    expect(isPublicPortalRoute(`/portal/${sampleToken}`)).toBe(true);
    expect(isPublicPortalRoute(`/en/portal/${sampleToken}`)).toBe(true);
    expect(isPublicPortalRoute(`/de/portal/${sampleToken}`)).toBe(true);
    expect(isPublicPortalRoute('/en/portal/access')).toBe(true);
    expect(isPublicPortalRoute('/en/portal/session')).toBe(true);
    expect(isPublicPortalRoute('/en/clients')).toBe(false);
    expect(isPublicPortalRoute('/en/projects')).toBe(false);

    expect(isPublicUnsubscribeRoute(`/u/${sampleToken}`)).toBe(true);
    expect(isPublicUnsubscribeRoute(`/en/u/${sampleToken}`)).toBe(true);
    expect(isPublicUnsubscribeRoute(`/de/u/${sampleToken}`)).toBe(true);
    expect(isPublicUnsubscribeRoute('/en/clients')).toBe(false);

    expect(isCookielessPortalRoute(`/portal/${sampleToken}`)).toBe(true);
    expect(isCookielessPortalRoute(`/en/portal/${sampleToken}`)).toBe(true);
    expect(isCookielessPortalRoute(`/de/portal/${sampleToken}/gallery`)).toBe(true);
    expect(isCookielessPortalRoute('/portal/access')).toBe(false);
    expect(isCookielessPortalRoute('/en/portal/access')).toBe(false);
    expect(isCookielessPortalRoute(`/de/portal/access/${sampleToken}`)).toBe(false);
    expect(isCookielessPortalRoute('/portal/session')).toBe(false);
    expect(isCookielessPortalRoute('/en/portal/session')).toBe(false);
    expect(isCookielessPortalRoute('/de/portal/session/contracts/123')).toBe(false);
  });

  it('AC-4: does not redirect unauthenticated /portal/[token] or /u/[token], strips Set-Cookie, and applies noindex + no-store', () => {
    const cookielessPaths = [
      `/portal/${sampleToken}`,
      `/en/portal/${sampleToken}`,
      `/de/portal/${sampleToken}`,
      `/u/${sampleToken}`,
      `/en/u/${sampleToken}`,
      `/de/u/${sampleToken}`,
    ];

    for (const p of cookielessPaths) {
      const req = new NextRequest(`http://localhost:3000${p}`, {
        headers: {
          cookie: `${STANDARD_SESSION_COOKIE}=stale-session-cookie`,
        },
      });
      const res = middleware(req);

      const location = res.headers.get('location') ?? '';
      expect(location).not.toContain('/sign-in');
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('AC-4: /portal/session and /portal/access do not redirect to /sign-in, retain Set-Cookie capability, and carry noindex + no-store', () => {
    const sessionCapablePaths = [
      '/en/portal/session',
      '/de/portal/session',
      '/en/portal/access',
      `/en/portal/access/${sampleToken}`,
    ];

    for (const p of sessionCapablePaths) {
      const req = new NextRequest(`http://localhost:3000${p}`, {
        headers: {
          'accept-language': 'en',
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
    }
  });

  it('AC-4: LocaleLayout recognizes portal and u routes as auth routes, skipping AppShell sidebar and MFA enforcement', async () => {
    mockCookiesMap.set(STANDARD_SESSION_COOKIE, 'owner-session-tok');

    for (const p of [`/en/portal/${sampleToken}`, `/de/u/${sampleToken}`, '/en/portal/session']) {
      mockHeadersMap.set('x-pathname', p);
      mockHeadersMap.delete('x-is-auth-route');

      const el = await LocaleLayout({
        params: Promise.resolve({ locale: p.startsWith('/de/') ? 'de' : 'en' }),
        children: React.createElement('main', null, 'Portal Content'),
      });
      const html = renderToStaticMarkup(el);

      expect(html).toContain('data-auth-route="true"');
      expect(mockCheckMfaEnforcement).not.toHaveBeenCalled();
    }
  });

  it('AC-3: uses __Host-ownlight_portal + Secure over HTTPS prod AUTH_URL and ownlight_portal + Secure=false on HTTP LAN or non-prod', async () => {
    // HTTPS production
    expect(
      getPortalCookieName({ nodeEnv: 'production', authUrl: 'https://studio.example.com' }),
    ).toBe(PORTAL_SECURE_COOKIE_NAME);
    const httpsAttrs = getPortalCookieAttributes({
      nodeEnv: 'production',
      authUrl: 'https://studio.example.com',
    });
    expect(httpsAttrs).toEqual({
      name: '__Host-ownlight_portal',
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    // Plain HTTP LAN production (Synology / local IP)
    expect(
      getPortalCookieName({ nodeEnv: 'production', authUrl: 'http://192.168.1.42:3000' }),
    ).toBe(PORTAL_STANDARD_COOKIE_NAME);
    const lanAttrs = getPortalCookieAttributes({
      nodeEnv: 'production',
      authUrl: 'http://192.168.1.42:3000',
    });
    expect(lanAttrs).toEqual({
      name: 'ownlight_portal',
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    // Non-production (dev/test)
    expect(getPortalCookieName({ nodeEnv: 'development', authUrl: 'https://localhost:3000' })).toBe(
      PORTAL_STANDARD_COOKIE_NAME,
    );

    // setPortalSessionCookie & clearPortalSessionCookie write and clear matching cookie
    await setPortalSessionCookie('raw-session-token-123', {
      nodeEnv: 'production',
      authUrl: 'https://studio.example.com',
    });
    expect(mockSetCookieCalls[0]).toEqual({
      name: '__Host-ownlight_portal',
      value: 'raw-session-token-123',
      options: {
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      },
    });

    await clearPortalSessionCookie({
      nodeEnv: 'production',
      authUrl: 'http://192.168.1.42:3000',
    });
    expect(mockDeleteCookieCalls).toContain('ownlight_portal');

    // Invalid/empty/oversized token rejected by setPortalSessionCookie
    await expect(setPortalSessionCookie('')).rejects.toThrow(PortalUnauthorizedError);
    await expect(setPortalSessionCookie('x'.repeat(300))).rejects.toThrow(PortalUnauthorizedError);

    // Missing cookie fails closed with PortalUnauthorizedError
    await expect(resolvePortalSessionByCookie({})).rejects.toThrow(PortalUnauthorizedError);
    await expect(
      resolvePortalSessionByCookie({ headers: new Headers({ cookie: 'other=1; empty=' }) }),
    ).rejects.toThrow(PortalUnauthorizedError);
    await expect(resolvePortalSessionByCookie({ headers: { Cookie: 'other=1' } })).rejects.toThrow(
      PortalUnauthorizedError,
    );
  });
});
