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

let currentLocale: 'en' | 'de' = 'en';

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) =>
    createStrictTranslator(currentLocale === 'de' ? deMessages : enMessages, ns),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale, namespace }: { locale: string; namespace: string }) =>
    Promise.resolve(createStrictTranslator(locale === 'de' ? deMessages : enMessages, namespace)),
}));

vi.mock('@/server/questionnaires/public-actions', () => ({
  saveQuestionnaireDraftAction: vi.fn(),
  submitQuestionnaireAction: vi.fn(),
}));

const mockConsumeQuestionnaireRateLimit =
  vi.fn<
    (ip: string, kind?: string) => Promise<{ allowed: boolean; remaining: number; resetAt: Date }>
  >();
const mockCheckQuestionnaireRateLimit =
  vi.fn<
    (ip: string, kind?: string) => Promise<{ allowed: boolean; remaining: number; resetAt: Date }>
  >();
vi.mock('@/server/auth/rate-limiter', () => ({
  consumeQuestionnaireRateLimit: (ip: string, kind?: string) =>
    mockConsumeQuestionnaireRateLimit(ip, kind),
  checkQuestionnaireRateLimit: (ip: string, kind?: string) =>
    mockCheckQuestionnaireRateLimit(ip, kind),
}));

const mockGetStudioSettings = vi.fn<() => Promise<Record<string, unknown>>>();
vi.mock('@/server/settings/repo', () => ({
  getStudioSettings: () => mockGetStudioSettings(),
}));

const mockResolveQuestionnaireServiceAuth = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock('@/server/questionnaires/service-auth', async () => {
  const actual = await vi.importActual<typeof import('@/server/questionnaires/errors')>(
    '@/server/questionnaires/errors',
  );
  return {
    QuestionnaireForbiddenError: actual.QuestionnaireForbiddenError,
    resolveQuestionnaireServiceAuth: (...args: unknown[]) =>
      mockResolveQuestionnaireServiceAuth(...args),
  };
});

const mockListQuestionnaireFiles = vi.fn<(...args: unknown[]) => Promise<unknown[]>>();
vi.mock('@/server/questionnaires/repo', () => ({
  listQuestionnaireFiles: (...args: unknown[]) => mockListQuestionnaireFiles(...args),
}));

const mockDbRowsQueue: unknown[][] = [];
vi.mock('@/server/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(mockDbRowsQueue.shift() ?? []),
        }),
      }),
    }),
  },
}));

import { QuestionnaireForbiddenError } from '@/server/questionnaires/errors';
import { questionnaireFormSchema } from '@/lib/questionnaires/schema';
import PublicQuestionnairePage, { generateMetadata } from '@/app/[locale]/q/[token]/page';

const BASE_SCHEMA = questionnaireFormSchema.parse({
  version: 1,
  fields: [
    {
      id: 'sec_main',
      type: 'section',
      title_en: 'Logistics',
      title_de: 'Organisation',
    },
    {
      id: 'couple_names',
      type: 'short_text',
      label_en: 'Couple Names',
      label_de: 'Namen des Paares',
      required: true,
      maxLength: 150,
    },
  ],
});

describe('TASK-0084: PublicQuestionnairePage Server Component & Metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersMap.clear();
    mockDbRowsQueue.length = 0;
    currentLocale = 'en';

    mockConsumeQuestionnaireRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetAt: new Date(),
    });
    mockCheckQuestionnaireRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetAt: new Date(),
    });
    mockGetStudioSettings.mockResolvedValue({
      studio_name: 'Solstice Light Studio',
      studio_email: 'studio@example.org',
    });
    mockListQuestionnaireFiles.mockResolvedValue([]);
  });

  it('AC-1 & AC-2: generateMetadata returns title for active questionnaire, masks unavailable tokens, and fails closed when throttled', async () => {
    mockResolveQuestionnaireServiceAuth.mockResolvedValueOnce({
      kind: 'token',
      questionnaire: {
        id: 'q-1',
        projectId: 'p-1',
        clientId: 'c-1',
        title: 'Wedding Day Timeline',
        description: null,
        locale: 'en',
        status: 'sent',
        schemaSnapshot: BASE_SCHEMA,
        schemaSha256: 'a'.repeat(64),
        dueAt: null,
        validUntil: new Date('2099-01-01T00:00:00Z'),
      },
    });

    const activeMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-active' }),
    });
    expect(activeMeta.title).toBe('Wedding Day Timeline | Solstice Light Studio');
    expect(activeMeta.robots).toEqual({ index: false, follow: false, nocache: true });

    // Revoked/expired/invalid throws QuestionnaireForbiddenError -> generic localized title
    mockResolveQuestionnaireServiceAuth.mockRejectedValueOnce(
      new QuestionnaireForbiddenError('Invalid or revoked'),
    );
    const unavailableMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'de', token: 'tok-bad' }),
    });
    expect(unavailableMeta.title).toBe('Fragebogen | Solstice Light Studio');

    // Rate-limited IP fails closed without calling serviceAuth
    mockHeadersMap.set('x-forwarded-for', '198.51.100.44');
    mockCheckQuestionnaireRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date(),
    });
    const throttledMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', token: 'tok-throttled' }),
    });
    expect(throttledMeta.title).toBe('Questionnaire | Solstice Light Studio');
    expect(mockResolveQuestionnaireServiceAuth).toHaveBeenCalledTimes(2);

    // Settings fallback & invalid locale fallback in generateMetadata
    mockGetStudioSettings.mockRejectedValueOnce(new Error('Settings DB down'));
    mockResolveQuestionnaireServiceAuth.mockRejectedValueOnce(new Error('Unexpected'));
    const fallbackMeta = await generateMetadata({
      params: Promise.resolve({ locale: 'fr', token: 'tok-fallback' }),
    });
    expect(fallbackMeta.title).toBe('Questionnaire | Ownlight Studio');
  });

  it('AC-2: rejects invalid locale via notFound() and handles rate limit and service unavailable states', async () => {
    await expect(
      PublicQuestionnairePage({ params: Promise.resolve({ locale: 'fr', token: 'tok-1' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');

    mockConsumeQuestionnaireRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date(),
    });
    const rlEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'en', token: 'tok-1' }),
    });
    expect(renderToStaticMarkup(rlEl)).toContain('rate-limit-exceeded');

    mockConsumeQuestionnaireRateLimit.mockRejectedValueOnce(new Error('DB unavailable'));
    currentLocale = 'de';
    const errEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'de', token: 'tok-1' }),
    });
    const errHtml = renderToStaticMarkup(errEl);
    expect(errHtml).toContain('service-unavailable');
    expect(errHtml).toContain('Dienst vorübergehend nicht erreichbar');
  });

  it('AC-2: renders generic localized unavailable state for invalid, revoked, expired, or archived tokens without leaking PII', async () => {
    mockResolveQuestionnaireServiceAuth.mockRejectedValueOnce(
      new QuestionnaireForbiddenError('Token invalid or revoked'),
    );
    const el = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'en', token: 'tok-revoked' }),
    });
    const html = renderToStaticMarkup(el);
    expect(html).toContain('questionnaire-unavailable');
    expect(html).not.toContain('Emma &amp; Liam');

    // Empty/oversized token immediately renders generic unavailable without hitting auth
    currentLocale = 'de';
    const emptyEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'de', token: '   ' }),
    });
    expect(renderToStaticMarkup(emptyEl)).toContain('questionnaire-unavailable');

    // Draft status guard & getStudioSettings fallback
    mockGetStudioSettings.mockRejectedValueOnce(new Error('Settings error'));
    mockResolveQuestionnaireServiceAuth.mockResolvedValueOnce({
      kind: 'token',
      questionnaire: {
        id: 'q-draft',
        projectId: 'p-1',
        clientId: 'c-1',
        title: 'Draft',
        description: null,
        locale: 'en',
        status: 'draft',
        schemaSnapshot: BASE_SCHEMA,
        schemaSha256: 'a'.repeat(64),
        dueAt: null,
        validUntil: null,
      },
    });
    const draftEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'en', token: 'tok-draft' }),
    });
    expect(renderToStaticMarkup(draftEl)).toContain('Ownlight Studio');
    expect(renderToStaticMarkup(draftEl)).toContain('questionnaire-unavailable');

    // Non-forbidden unexpected error rethrows
    mockResolveQuestionnaireServiceAuth.mockRejectedValueOnce(new Error('Unexpected DB failure'));
    await expect(
      PublicQuestionnairePage({ params: Promise.resolve({ locale: 'en', token: 'tok-err' }) }),
    ).rejects.toThrow('Unexpected DB failure');
  });

  it('AC-1, AC-3, AC-5, AC-6: renders active form with Art. 9 banner, hydrated draft + files, omits internal_notes/token_encrypted, and renders completed summary', async () => {
    mockResolveQuestionnaireServiceAuth.mockResolvedValueOnce({
      kind: 'token',
      questionnaire: {
        id: 'q-active',
        projectId: 'p-secret-id',
        clientId: 'c-secret-id',
        title: 'Emma & Liam Timeline',
        description: 'Share your timing details.',
        locale: 'en',
        status: 'in_progress',
        schemaSnapshot: BASE_SCHEMA,
        schemaSha256: 'a'.repeat(64),
        dueAt: new Date('2027-06-01T12:00:00Z'),
        validUntil: new Date('2099-01-01T00:00:00Z'),
        // Even if extra private properties exist on a raw object, DTO projection strips them
        internalNotes: 'SECRET_INTERNAL_NOTE_SHOULD_NOT_APPEAR',
        tokenEncrypted: 'SECRET_ENCRYPTED_TOKEN_SHOULD_NOT_APPEAR',
      },
    });
    mockDbRowsQueue.push([
      {
        draftAnswers: { couple_names: 'Emma & Liam' },
        draftRevision: 3,
        draftSavedAt: new Date('2026-12-20T10:00:00Z'),
        submittedAnswers: null,
        submissionCount: 0,
      },
    ]);
    mockDbRowsQueue.push([{ submittedAt: null }]);
    mockListQuestionnaireFiles.mockResolvedValueOnce([
      {
        id: '01920000-0000-7000-8000-000000000888',
        questionnaireId: 'q-active',
        clientId: 'c-secret-id',
        fieldId: 'floorplan',
        originalFilename: 'plan.pdf',
        mimeType: 'application/pdf',
        byteSize: 4096,
        sha256: 'f'.repeat(64),
        storageKey: 'questionnaires/2026/q-active/secret-storage-key.pdf',
        exifStripped: false,
        createdAt: new Date('2026-12-20T10:00:00Z'),
      },
    ]);

    const activeEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'en', token: 'tok-active' }),
    });
    const activeHtml = renderToStaticMarkup(activeEl);
    expect(activeHtml).toContain('Emma &amp; Liam Timeline');
    expect(activeHtml).toContain('art9-discretion-banner');
    expect(activeHtml).toContain('Emma &amp; Liam');
    expect(activeHtml).not.toContain('SECRET_INTERNAL_NOTE_SHOULD_NOT_APPEAR');
    expect(activeHtml).not.toContain('SECRET_ENCRYPTED_TOKEN_SHOULD_NOT_APPEAR');
    expect(activeHtml).not.toContain('secret-storage-key');
    expect(activeHtml).not.toContain('p-secret-id');
    expect(activeHtml).not.toContain('c-secret-id');

    // Completed questionnaire renders read-only confirmation summary in German
    currentLocale = 'de';
    mockResolveQuestionnaireServiceAuth.mockResolvedValueOnce({
      kind: 'token',
      questionnaire: {
        id: 'q-done',
        projectId: 'p-1',
        clientId: 'c-1',
        title: 'Abgeschlossener Fragebogen',
        description: null,
        locale: 'de',
        status: 'completed',
        schemaSnapshot: BASE_SCHEMA,
        schemaSha256: 'b'.repeat(64),
        dueAt: null,
        validUntil: new Date('2099-01-01T00:00:00Z'),
      },
    });
    mockDbRowsQueue.push([
      {
        draftAnswers: { couple_names: 'Clara & Jonas' },
        draftRevision: 5,
        draftSavedAt: new Date('2026-12-20T11:00:00Z'),
        submittedAnswers: { couple_names: 'Clara & Jonas' },
        submissionCount: 1,
      },
    ]);
    mockDbRowsQueue.push([{ submittedAt: new Date('2026-12-20T12:00:00Z') }]);

    const doneEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'de', token: 'tok-done' }),
    });
    const doneHtml = renderToStaticMarkup(doneEl);
    expect(doneHtml).toContain('questionnaire-completed-banner');
    expect(doneHtml).toContain('Clara &amp; Jonas');
    expect(doneHtml).not.toContain('submit-questionnaire-btn');

    // Minimal 'sent' questionnaire with empty responseRow, no dueAt, no validUntil, no studio_email
    currentLocale = 'en';
    mockGetStudioSettings.mockResolvedValueOnce({ studio_name: '', studio_email: null });
    mockResolveQuestionnaireServiceAuth.mockResolvedValueOnce({
      kind: 'token',
      questionnaire: {
        id: 'q-minimal',
        projectId: 'p-1',
        clientId: 'c-1',
        title: 'Minimal Sent',
        description: null,
        locale: 'en',
        status: 'sent',
        schemaSnapshot: BASE_SCHEMA,
        schemaSha256: 'c'.repeat(64),
        dueAt: null,
        validUntil: null,
      },
    });
    mockDbRowsQueue.push([]);
    mockDbRowsQueue.push([]);
    const minEl = await PublicQuestionnairePage({
      params: Promise.resolve({ locale: 'en', token: 'tok-min' }),
    });
    expect(renderToStaticMarkup(minEl)).toContain('Minimal Sent');
  });
});
