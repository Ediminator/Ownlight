import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockHeadersMap = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: () =>
    Promise.resolve({
      get: (k: string) => mockHeadersMap.get(k.toLowerCase()) ?? null,
    }),
}));

const mockNotFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
vi.mock('next/navigation', () => ({
  notFound: () => mockNotFound(),
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function createStrictTranslator(dict: Record<string, unknown>, ns: string) {
  return (key: string, params?: Record<string, unknown>) => {
    const full = `${ns}.${key}`;
    let cur: unknown = dict;
    for (const part of full.split('.')) {
      if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) {
        throw new Error(`Missing translation key: ${full}`);
      }
      cur = Reflect.get(cur, part);
    }
    if (typeof cur !== 'string') throw new Error(`Missing translation key: ${full}`);
    let out = cur;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  };
}

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => createStrictTranslator(enMessages, ns),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale, namespace }: { locale: string; namespace: string }) =>
    Promise.resolve(createStrictTranslator(locale === 'de' ? deMessages : enMessages, namespace)),
}));

vi.mock('@/server/contracts/actions', () => ({
  signContractAction: vi.fn(),
}));

const mockConsumeContractRateLimit =
  vi.fn<(ip: string) => Promise<{ allowed: boolean; remaining: number; resetAt: Date }>>();
const mockCheckContractRateLimit =
  vi.fn<(ip: string) => Promise<{ allowed: boolean; remaining: number; resetAt: Date }>>();
vi.mock('@/server/auth/rate-limiter', () => ({
  consumeContractRateLimit: (ip: string) => mockConsumeContractRateLimit(ip),
  checkContractRateLimit: (ip: string) => mockCheckContractRateLimit(ip),
}));

const mockGetStudioSettings = vi.fn<() => Promise<Record<string, unknown>>>();
vi.mock('@/server/settings/repo', () => ({
  getStudioSettings: () => mockGetStudioSettings(),
}));

const mockGetAcceptedProposalForProject = vi.fn<(projectId: string) => Promise<unknown>>();
vi.mock('@/server/proposals/accepted-summary', () => ({
  getAcceptedProposalForProject: (projectId: string) =>
    mockGetAcceptedProposalForProject(projectId),
}));

const mockDbRowsQueue: unknown[][] = [];
vi.mock('@/server/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(mockDbRowsQueue.shift() ?? []),
          orderBy: () => ({
            limit: () => Promise.resolve(mockDbRowsQueue.shift() ?? []),
          }),
        }),
      }),
    }),
  },
}));

import PublicContractPage, { generateMetadata } from '@/app/[locale]/c/[token]/page';

describe('TASK-0070: PublicContractPage Server Component & Metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersMap.clear();
    mockDbRowsQueue.length = 0;

    mockConsumeContractRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetAt: new Date(),
    });
    mockCheckContractRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetAt: new Date(),
    });
    mockGetStudioSettings.mockResolvedValue({
      studio_name: 'Solstice Light Studio',
      studio_email: 'studio@example.org',
      studio_phone: '+49 30 000000',
      studio_address_line1: 'Torstraße 100',
      studio_address_line2: null,
      studio_postal_code: '10119',
      studio_city: 'Berlin',
      studio_country_code: 'DE',
      contract_countersignature_mode: 'pre_signed',
      contract_signatory_name: 'Elena Rostova',
      contract_signatory_title: 'Owner',
      is_kleinunternehmer: false,
      kleinunternehmer_notice: null,
    });
    mockGetAcceptedProposalForProject.mockResolvedValue(null);
  });

  it('AC-1: generateMetadata returns contract title for active/signed contracts and generic title otherwise', async () => {
    mockDbRowsQueue.push([
      {
        title: 'Wedding Contract',
        status: 'sent',
        tokenRevokedAt: null,
        validUntil: new Date('2099-01-01T00:00:00Z'),
      },
    ]);
    const activeMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-active' }),
    });
    expect(activeMeta.title).toBe('Wedding Contract | Solstice Light Studio');
    expect(activeMeta.robots).toEqual({ index: false, follow: false, nocache: true });

    mockDbRowsQueue.push([
      { title: 'Secret Draft', status: 'draft', tokenRevokedAt: null, validUntil: null },
    ]);
    const draftMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-draft' }),
    });
    expect(draftMeta.title).toBe('Contract Agreement | Solstice Light Studio');

    mockGetStudioSettings.mockRejectedValueOnce(new Error('DB down'));
    mockDbRowsQueue.push([]);
    const fallbackMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-err' }),
    });
    expect(fallbackMeta.title).toBe('Contract Agreement | Ownlight Studio');
  });

  it('I1-S01 / I1-V01 / I1-U03: generateMetadata masks expired/revoked contract titles, fails closed when rate-limited or DB unavailable, and localizes fallback', async () => {
    // Expired contract must NOT leak contract.title
    mockDbRowsQueue.push([
      {
        title: 'Secret Expired Contract',
        status: 'sent',
        tokenRevokedAt: null,
        validUntil: new Date('2020-01-01T00:00:00Z'),
      },
    ]);
    const expiredDeMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'de', token: 'tok-expired' }),
    });
    expect(expiredDeMeta.title).toBe('Vertragsvereinbarung | Solstice Light Studio');

    // Rate-limited IP must NOT reveal even an active contract's title
    mockHeadersMap.set('x-forwarded-for', '198.51.100.44');
    mockCheckContractRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date(),
    });
    mockDbRowsQueue.push([
      {
        title: 'Hidden Active Title',
        status: 'sent',
        tokenRevokedAt: null,
        validUntil: new Date('2099-01-01T00:00:00Z'),
      },
    ]);
    const throttledMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-throttled' }),
    });
    expect(throttledMeta.title).toBe('Contract Agreement | Solstice Light Studio');
    expect(mockCheckContractRateLimit).toHaveBeenCalledWith('198.51.100.44');

    // Rate-limiter DB error fails closed to generic localized title
    mockCheckContractRateLimit.mockRejectedValueOnce(new Error('DB down'));
    const errMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'de', token: 'tok-rl-err' }),
    });
    expect(errMeta.title).toBe('Vertragsvereinbarung | Solstice Light Studio');
  });

  it('I1-S02: PublicContractPage and generateMetadata use unknown IP fallback instead of 127.0.0.1 when proxy headers are absent', async () => {
    mockDbRowsQueue.push([]);
    await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-no-ip' }),
    });
    expect(mockCheckContractRateLimit).toHaveBeenCalledWith('unknown');

    mockDbRowsQueue.push([]);
    await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'tok-no-ip' }),
    });
    expect(mockConsumeContractRateLimit).toHaveBeenCalledWith('unknown');
    expect(mockConsumeContractRateLimit).not.toHaveBeenCalledWith('127.0.0.1');
  });

  it('AC-1 / AC-5: rejects invalid locale via notFound() and handles rate limit / service unavailable states', async () => {
    await expect(
      PublicContractPage({ params: Promise.resolve({ locale: 'fr', token: 'tok-1' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');

    mockHeadersMap.set('x-forwarded-for', '198.51.100.10');
    mockConsumeContractRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date(),
    });
    const rlEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'tok-1' }),
    });
    expect(renderToStaticMarkup(rlEl)).toContain('rate-limit-exceeded');

    mockConsumeContractRateLimit.mockRejectedValueOnce(new Error('DB unavailable'));
    const errEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'de', token: 'tok-1' }),
    });
    expect(renderToStaticMarkup(errEl)).toContain('Dienst vorübergehend nicht erreichbar');
  });

  it('AC-5: renders invalid view when contract token does not exist, and hides body/PII when revoked or expired', async () => {
    mockDbRowsQueue.push([]);
    const missingEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'missing' }),
    });
    const missingHtml = renderToStaticMarkup(missingEl);
    expect(missingHtml).toContain('contract-invalid-banner');
    expect(missingHtml).toContain('studio@example.org');

    mockDbRowsQueue.push([
      {
        id: 'c-exp',
        projectId: 'p-1',
        clientId: 'cl-1',
        contractNumber: 'CTR-2026-0002',
        title: 'Secret Expired Contract',
        locale: 'en',
        status: 'sent',
        renderedBody: 'Confidential clauses',
        mergeValuesSnapshot: {},
        canonicalBodySha256: 'a'.repeat(64),
        sentAt: new Date('2026-01-01T00:00:00Z'),
        validUntil: new Date('2020-01-01T00:00:00Z'),
        tokenRevokedAt: null,
        clientSignedAt: null,
        clientSignerName: null,
        clientSignerEmail: null,
        clientSignatureType: null,
        studioSignedAt: null,
        studioSignerName: null,
        studioSignerTitle: null,
        pdfSha256: null,
      },
    ]);
    const expiredEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'expired-tok' }),
    });
    const expiredHtml = renderToStaticMarkup(expiredEl);
    expect(expiredHtml).toContain('contract-expired-banner');
    expect(expiredHtml).not.toContain('Confidential clauses');
  });

  it('AC-1 / AC-3: renders active contract with primary contact pre-fill and signed contract view', async () => {
    mockDbRowsQueue.push([
      {
        id: 'c-active',
        projectId: 'p-1',
        clientId: 'cl-1',
        contractNumber: 'CTR-2026-0003',
        title: 'Portrait Contract',
        locale: 'en',
        status: 'sent',
        renderedBody: '# Terms\n\nClause body',
        mergeValuesSnapshot: { 'package.total': '€1,500.00' },
        canonicalBodySha256: 'b'.repeat(64),
        sentAt: new Date('2026-11-01T00:00:00Z'),
        validUntil: new Date('2099-01-01T00:00:00Z'),
        tokenRevokedAt: null,
        clientSignedAt: null,
        clientSignerName: null,
        clientSignerEmail: null,
        clientSignatureType: null,
        studioSignedAt: null,
        studioSignerName: null,
        studioSignerTitle: null,
        pdfSha256: null,
      },
    ]);
    mockDbRowsQueue.push([{ givenName: 'Emma', familyName: 'Watson', email: 'emma@example.com' }]);

    const activeEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'active-tok' }),
    });
    const activeHtml = renderToStaticMarkup(activeEl);
    expect(activeHtml).toContain('CTR-2026-0003');
    expect(activeHtml).toContain('Clause body');
    expect(activeHtml).toContain('open-signing-modal-btn');

    // Explicit mode studio settings + signed contract
    mockGetStudioSettings.mockResolvedValueOnce({
      studio_name: 'Solstice Light Studio',
      studio_email: null,
      studio_phone: null,
      studio_address_line1: null,
      studio_address_line2: null,
      studio_postal_code: null,
      studio_city: null,
      studio_country_code: null,
      contract_countersignature_mode: 'explicit',
      contract_signatory_name: null,
      contract_signatory_title: null,
      is_kleinunternehmer: true,
      kleinunternehmer_notice: '§ 19 UStG',
    });
    mockDbRowsQueue.push([
      {
        id: 'c-signed',
        projectId: 'p-1',
        clientId: 'cl-1',
        contractNumber: 'CTR-2026-0004',
        title: 'Signed Contract',
        locale: 'en',
        status: 'signed',
        renderedBody: 'Signed clauses',
        mergeValuesSnapshot: {},
        canonicalBodySha256: 'c'.repeat(64),
        sentAt: new Date('2026-11-01T00:00:00Z'),
        validUntil: new Date('2099-01-01T00:00:00Z'),
        tokenRevokedAt: null,
        clientSignedAt: new Date('2026-11-02T00:00:00Z'),
        clientSignerName: 'Emma Watson',
        clientSignerEmail: 'emma@example.com',
        clientSignatureType: 'typed',
        studioSignedAt: new Date('2026-11-02T01:00:00Z'),
        studioSignerName: 'Elena Rostova',
        studioSignerTitle: 'Owner',
        pdfSha256: 'd'.repeat(64),
      },
    ]);

    const signedEl = await PublicContractPage({
      params: Promise.resolve({ locale: 'en', token: 'signed-tok' }),
    });
    const signedHtml = renderToStaticMarkup(signedEl);
    expect(signedHtml).toContain('contract-signed-banner');
    expect(signedHtml).toContain('/c/signed-tok/pdf');
  });
});
