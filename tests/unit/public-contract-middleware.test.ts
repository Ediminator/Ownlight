import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import middleware, {
  isPublicContractRoute,
  isPublicContractPdfRoute,
  STANDARD_SESSION_COOKIE,
} from '@/middleware';

describe('TASK-0070: Public Contract Route Middleware Protection', () => {
  const sampleToken = 'abcdef0123456789abcdef0123456789';

  it('AC-1: isPublicContractRoute matches /c/[token] and /[locale]/c/[token] without matching /clients or /calendar', () => {
    expect(isPublicContractRoute(`/c/${sampleToken}`)).toBe(true);
    expect(isPublicContractRoute(`/en/c/${sampleToken}`)).toBe(true);
    expect(isPublicContractRoute(`/de/c/${sampleToken}`)).toBe(true);
    expect(isPublicContractRoute(`/c/${sampleToken}/pdf`)).toBe(true);
    expect(isPublicContractRoute(`/en/c/${sampleToken}/pdf`)).toBe(true);

    expect(isPublicContractRoute('/en/clients')).toBe(false);
    expect(isPublicContractRoute('/en/calendar')).toBe(false);
    expect(isPublicContractRoute('/en/projects')).toBe(false);
  });

  it('AC-7: isPublicContractPdfRoute matches /c/[token]/pdf and /[locale]/c/[token]/pdf only', () => {
    expect(isPublicContractPdfRoute(`/c/${sampleToken}/pdf`)).toBe(true);
    expect(isPublicContractPdfRoute(`/en/c/${sampleToken}/pdf`)).toBe(true);
    expect(isPublicContractPdfRoute(`/de/c/${sampleToken}/pdf`)).toBe(true);

    expect(isPublicContractPdfRoute(`/c/${sampleToken}`)).toBe(false);
    expect(isPublicContractPdfRoute(`/en/c/${sampleToken}`)).toBe(false);
    expect(isPublicContractPdfRoute(`/c/${sampleToken}/other`)).toBe(false);
  });

  it('AC-1: strips Set-Cookie and sets X-Robots-Tag: noindex, nofollow and Cache-Control: no-store, max-age=0 on /c/[token] and /[locale]/c/[token]', () => {
    const paths = [`/c/${sampleToken}`, `/en/c/${sampleToken}`, `/de/c/${sampleToken}`];

    for (const p of paths) {
      const req = new NextRequest(`http://localhost:3000${p}`, {
        headers: {
          cookie: `${STANDARD_SESSION_COOKIE}=stale-session-cookie`,
        },
      });
      const res = middleware(req);

      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('AC-7: /c/[token]/pdf passes through middleware without locale redirect, without Set-Cookie, and with noindex/no-store headers', () => {
    const req = new NextRequest(`http://localhost:3000/c/${sampleToken}/pdf`);
    const res = middleware(req);

    // Must NOT redirect to /en/c/[token]/pdf
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
  });

  it('AC-1 / Security: protected routes like /en/clients still redirect unauthenticated visitors to sign-in', () => {
    const req = new NextRequest('http://localhost:3000/en/clients');
    const res = middleware(req);

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/en/sign-in');
  });
});
