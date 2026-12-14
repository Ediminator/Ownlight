import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefresh = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});
const mockNotFound = vi.fn(() => {
  throw new Error('NOT_FOUND');
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, refresh: mockRefresh }),
  usePathname: () => '/en/projects/01920000-0000-7000-8000-000000000101/questionnaires/new',
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => mockRedirect(url),
  notFound: () => mockNotFound(),
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: mockPush, replace: mockReplace, refresh: mockRefresh }),
  usePathname: () => '/projects/01920000-0000-7000-8000-000000000101/questionnaires/new',
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

let currentLocale: 'en' | 'de' = 'en';

function translateStrict(
  locale: 'en' | 'de',
  namespace: string | undefined,
  key: string,
  values?: Record<string, unknown>,
): string {
  const messages = locale === 'de' ? deMessages : enMessages;
  const fullPath = namespace ? `${namespace}.${key}` : key;
  const raw = getNestedValue(messages, fullPath);
  if (typeof raw !== 'string') {
    throw new Error(`Missing translation key: ${fullPath} in locale: ${locale}`);
  }
  let text = raw;
  if (text.includes('plural,')) {
    const countVal = Number(values?.count ?? 0);
    const matchOne = /=1 \{([^}]*)\}/.exec(text);
    const matchOther = /other \{([^}]*)\}/.exec(text);
    const picked = countVal === 1 ? matchOne?.[1] : matchOther?.[1];
    if (picked !== undefined) {
      text = picked.replaceAll('#', String(countVal));
    }
  }
  if (values) {
    for (const [vKey, vVal] of Object.entries(values)) {
      text = text.replaceAll(`{${vKey}}`, String(vVal));
    }
  }
  return text;
}

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) =>
    translateStrict(currentLocale, namespace, key, values),
  useLocale: () => currentLocale,
}));

vi.mock('next-intl/server', () => ({
  getTranslations: vi
    .fn()
    .mockImplementation(({ locale, namespace }: { locale: 'en' | 'de'; namespace?: string }) =>
      Promise.resolve((key: string, values?: Record<string, unknown>) =>
        translateStrict(locale, namespace, key, values),
      ),
    ),
}));

const mockRequireOwner = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/auth/guards', () => ({
  requireOwner: async (): Promise<unknown> => await mockRequireOwner(),
  ForbiddenError: class ForbiddenError extends Error {},
}));

const mockGetProjectDetail = vi.fn<(id: string) => Promise<unknown>>();
vi.mock('@/server/projects/service', () => ({
  getProjectDetail: async (id: string): Promise<unknown> => await mockGetProjectDetail(id),
}));

const mockGetClientById = vi.fn<(id: string) => Promise<unknown>>();
vi.mock('@/server/clients/repo', () => ({
  getClientById: async (id: string): Promise<unknown> => await mockGetClientById(id),
}));

const mockListQuestionnaireTemplates = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/questionnaires/template-repo', () => ({
  listQuestionnaireTemplates: async (): Promise<unknown> => await mockListQuestionnaireTemplates(),
}));

const mockGetQuestionnaireDetailForOwner = vi.fn<(id: string) => Promise<unknown>>();
vi.mock('@/server/questionnaires/repo', () => ({
  getQuestionnaireDetailForOwner: async (id: string): Promise<unknown> =>
    await mockGetQuestionnaireDetailForOwner(id),
  QuestionnaireNotFoundError: class QuestionnaireNotFoundError extends Error {},
}));

const mockGetStudioSettings = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/settings/repo', () => ({
  getStudioSettings: async (): Promise<unknown> => await mockGetStudioSettings(),
}));

const mockCreateQuestionnaireAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockUpdateQuestionnaireAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSendQuestionnaireAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSendQuestionnaireReminderAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRevokeQuestionnaireTokenAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReopenQuestionnaireAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockArchiveQuestionnaireAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGetQuestionnaireShareLinkAction = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('@/server/questionnaires/actions', () => ({
  createQuestionnaireAction: (...args: unknown[]): Promise<unknown> =>
    mockCreateQuestionnaireAction(...args),
  updateQuestionnaireAction: (...args: unknown[]): Promise<unknown> =>
    mockUpdateQuestionnaireAction(...args),
  sendQuestionnaireAction: (...args: unknown[]): Promise<unknown> =>
    mockSendQuestionnaireAction(...args),
  sendQuestionnaireReminderAction: (...args: unknown[]): Promise<unknown> =>
    mockSendQuestionnaireReminderAction(...args),
  revokeQuestionnaireTokenAction: (...args: unknown[]): Promise<unknown> =>
    mockRevokeQuestionnaireTokenAction(...args),
  reopenQuestionnaireAction: (...args: unknown[]): Promise<unknown> =>
    mockReopenQuestionnaireAction(...args),
  archiveQuestionnaireAction: (...args: unknown[]): Promise<unknown> =>
    mockArchiveQuestionnaireAction(...args),
  getQuestionnaireShareLinkAction: (...args: unknown[]): Promise<unknown> =>
    mockGetQuestionnaireShareLinkAction(...args),
}));

// Render Radix Dialog inline during SSR unit tests so open={true} content renders deterministically
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="mock-radix-dialog">{children}</div> : null,
  DialogContent: ({
    children,
    closeAriaLabel,
    onCloseAutoFocus,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & {
    closeAriaLabel?: string;
    onCloseAutoFocus?: (e: Event) => void;
  }) => (
    <div role="dialog" data-has-autofocus={Boolean(onCloseAutoFocus)} {...props}>
      {closeAriaLabel && (
        <button type="button" aria-label={closeAriaLabel}>
          ×
        </button>
      )}
      {children}
    </div>
  ),
  DialogHeader: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  DialogTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2 {...props}>{children}</h2>
  ),
  DialogDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p {...props}>{children}</p>
  ),
  DialogFooter: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import type { QuestionnaireOwnerView } from '@/components/questionnaires/questionnaire-viewer-helpers';
import {
  prioritizeTemplatesForProject,
  createInitialComposerState,
  composerReducer,
  validateQuestionnaireComposerForm,
  validateSendModalForm,
  computeValidUntilDateFromPreset,
  createQuestionnaireComposerController,
  createSendQuestionnaireModalController,
  type QuestionnaireComposerState,
} from '@/components/questionnaires/questionnaire-composer-helpers';
import { QuestionnaireComposer } from '@/components/questionnaires/questionnaire-composer';
import { SendQuestionnaireModal } from '@/components/questionnaires/send-questionnaire-modal';
import {
  QuestionnaireResponseViewer,
  QuestionnaireWorkspace,
} from '@/components/questionnaires/questionnaire-response-viewer';
import NewQuestionnairePage, {
  generateMetadata as generateNewMetadata,
} from '@/app/[locale]/projects/[id]/questionnaires/new/page';
import QuestionnaireDetailPage, {
  generateMetadata as generateDetailMetadata,
} from '@/app/[locale]/projects/[id]/questionnaires/[questionnaireId]/page';
import { QuestionnaireNotFoundError } from '@/server/questionnaires/repo';

const PROJECT_ID = '01920000-0000-7000-8000-000000000101';
const CLIENT_ID = '01920000-0000-7000-8000-000000000201';
const QUESTIONNAIRE_ID = '01920000-0000-7000-8000-000000000801';

const SAMPLE_TEMPLATES: QuestionnaireTemplate[] = [
  {
    id: '01920000-0000-7000-8000-000000000403',
    name: 'Portrait Session Preferences',
    slug: 'portrait-session-preferences',
    projectTypeKey: 'portrait',
    titleEn: 'Portrait Session Preferences',
    titleDe: 'Wünsche für Portrait-Shooting',
    descriptionEn: 'Portrait intake form.',
    descriptionDe: 'Fragebogen für Portraits.',
    version: 1,
    isSystem: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    schemaJson: {
      version: 1,
      fields: [
        {
          id: 'preferred_date',
          type: 'date',
          label_en: 'Target session date',
          label_de: 'Wunschdatum',
          required: false,
        },
      ],
    },
  },
  {
    id: '01920000-0000-7000-8000-000000000401',
    name: 'Wedding Day Timeline',
    slug: 'wedding-day-timeline',
    projectTypeKey: 'wedding',
    titleEn: 'Wedding Day Timeline & Logistics',
    titleDe: 'Tagesablauf & Organisation der Hochzeit',
    descriptionEn: 'Share your wedding schedule.',
    descriptionDe: 'Teilt euren Zeitplan.',
    version: 2,
    isSystem: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    schemaJson: {
      version: 1,
      fields: [
        {
          id: 'sec_overview',
          type: 'section',
          title_en: 'Wedding Overview',
          title_de: 'Überblick',
        },
        {
          id: 'couple_names',
          type: 'short_text',
          label_en: 'Couple Names',
          label_de: 'Namen des Paares',
          required: true,
          maxLength: 200,
        },
        {
          id: 'day_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Run of Show',
          label_de: 'Tagesablauf',
          required: true,
          minItems: 1,
          maxItems: 40,
          subFields: [
            {
              id: 'time',
              type: 'time',
              label_en: 'Start time',
              label_de: 'Uhrzeit',
              required: true,
            },
            {
              id: 'title',
              type: 'short_text',
              label_en: 'Milestone',
              label_de: 'Programmpunkt',
              required: true,
              maxLength: 200,
            },
          ],
        },
        {
          id: 'floorplan',
          type: 'file_upload',
          label_en: 'Venue Floorplan',
          label_de: 'Raumplan',
          required: false,
          allowedMimeTypes: ['application/pdf', 'image/jpeg'],
          maxFiles: 3,
          maxFileSizeMb: 10,
        },
      ],
    },
  },
];

const SAMPLE_PROJECT = {
  id: PROJECT_ID,
  title: 'Emma & Liam Wedding',
  projectTypeKey: 'wedding',
};

const SAMPLE_CLIENT = {
  id: CLIENT_ID,
  displayName: 'Emma & Liam Vance',
  email: 'emma@example.com',
  preferredLocale: 'en',
};

function makeOwnerQuestionnaire(
  overrides: Partial<QuestionnaireOwnerView> = {},
): QuestionnaireOwnerView {
  return {
    id: QUESTIONNAIRE_ID,
    projectId: PROJECT_ID,
    clientId: CLIENT_ID,
    templateId: '01920000-0000-7000-8000-000000000401',
    templateVersion: 2,
    title: 'Emma & Liam Wedding — Day-Of Timeline',
    description: 'Share your wedding schedule.',
    locale: 'en',
    status: 'completed',
    schemaSnapshot: SAMPLE_TEMPLATES[1]?.schemaJson ?? { version: 1, fields: [] },
    schemaSha256: 'b'.repeat(64),
    dueAt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
    validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    tokenRevokedAt: null,
    hasActiveToken: true,
    sentAt: new Date('2026-05-01T09:00:00Z'),
    remindedAt: null,
    startedAt: new Date('2026-05-02T10:00:00Z'),
    submittedAt: new Date('2026-05-03T14:30:00Z'),
    reopenedAt: null,
    timelineSyncedAt: null,
    reminderCount: 0,
    internalNotes: 'Studio only: confirm ceremony audio.',
    createdAt: new Date('2026-05-01T08:00:00Z'),
    updatedAt: new Date('2026-05-03T14:30:00Z'),
    ...overrides,
  };
}

describe('questionnaire composer & response viewer UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({ user: { id: 'owner-1', role: 'owner' } });
    mockGetStudioSettings.mockResolvedValue({ timezone: 'Europe/Berlin' });
    mockGetClientById.mockResolvedValue({
      client: { id: CLIENT_ID, preferredLocale: 'en', displayName: 'Emma & Liam Vance' },
      contacts: [{ id: 'c1', email: 'emma@example.com', isPrimary: true }],
    });
    mockGetProjectDetail.mockResolvedValue({
      project: SAMPLE_PROJECT,
      client: { id: CLIENT_ID, displayName: 'Emma & Liam Vance', email: 'emma@example.com' },
    });
    mockListQuestionnaireTemplates.mockResolvedValue(SAMPLE_TEMPLATES);
  });

  it('AC-1 & AC-6: renders QuestionnaireComposer in EN and DE with prioritized templates and studio-only badge', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const html = renderToStaticMarkup(
        <QuestionnaireComposer
          project={SAMPLE_PROJECT}
          client={SAMPLE_CLIENT}
          templates={SAMPLE_TEMPLATES}
          initialQuestionnaire={null}
          locale={locale}
        />,
      );

      expect(html).toContain('data-testid="questionnaire-composer"');
      expect(html).toContain('data-testid="questionnaire-template-select"');
      expect(html).toContain('data-testid="studio-only-notes-badge"');
      expect(html).toContain('data-testid="save-questionnaire-draft-btn"');
      expect(html).toContain('data-testid="open-send-questionnaire-btn"');

      if (locale === 'de') {
        expect(html).toContain('Nur für Studio');
        expect(html).toContain('Als Entwurf speichern');
      } else {
        expect(html).toContain('Studio Only');
        expect(html).toContain('Save as Draft');
      }
    }
  });

  it('AC-2 & AC-6: renders SendQuestionnaireModal confirm state and sent copyable /q/[token] link state in EN and DE', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const baseState = createInitialComposerState(
        SAMPLE_PROJECT,
        SAMPLE_CLIENT,
        SAMPLE_TEMPLATES,
        makeOwnerQuestionnaire({ status: 'draft' }),
        locale,
      );

      const confirmHtml = renderToStaticMarkup(
        <SendQuestionnaireModal
          state={{ ...baseState, sendModalOpen: true }}
          client={SAMPLE_CLIENT}
          onClose={vi.fn()}
          onPresetChange={vi.fn()}
          onValidUntilChange={vi.fn()}
          onConfirmSend={vi.fn()}
          onDone={vi.fn()}
        />,
      );

      expect(confirmHtml).toContain('data-testid="send-questionnaire-modal"');
      expect(confirmHtml).toContain('Emma &amp; Liam Vance');
      expect(confirmHtml).toContain('emma@example.com');
      expect(confirmHtml).toContain('data-testid="confirm-send-questionnaire-btn"');

      const sentHtml = renderToStaticMarkup(
        <SendQuestionnaireModal
          state={{
            ...baseState,
            sendModalOpen: true,
            sentTokenUrl: '/q/test-token-12345',
          }}
          client={{ ...SAMPLE_CLIENT, email: null }}
          onClose={vi.fn()}
          onPresetChange={vi.fn()}
          onValidUntilChange={vi.fn()}
          onConfirmSend={vi.fn()}
          onDone={vi.fn()}
        />,
      );

      expect(sentHtml).toContain('/q/test-token-12345');
      expect(sentHtml).toContain('data-testid="copy-sent-link-btn"');
      expect(sentHtml).toContain('data-testid="done-send-questionnaire-btn"');
    }
  });

  it('AC-3, AC-4 & AC-6: renders QuestionnaireResponseViewer with answers, repeatable tables, files, Art. 15(4) notice, exports, and cooldown in EN and DE', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const recentReminder = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const html = renderToStaticMarkup(
        <QuestionnaireResponseViewer
          questionnaire={makeOwnerQuestionnaire({
            status: 'completed',
            remindedAt: recentReminder,
            reminderCount: 1,
          })}
          response={{
            id: 'resp-1',
            draftAnswers: {
              couple_names: 'Emma & Liam',
              day_timeline: [{ time: '14:00', title: 'Ceremony' }],
            },
            draftRevision: 2,
            draftSavedAt: new Date('2026-05-03T14:25:00Z'),
            submittedAnswers: {
              couple_names: 'Emma & Liam',
              day_timeline: [{ time: '14:00', title: 'Ceremony' }],
              floorplan: ['01920000-0000-7000-8000-000000000901'],
            },
            submissionCount: 1,
          }}
          files={[
            {
              id: '01920000-0000-7000-8000-000000000901',
              fieldId: 'floorplan',
              originalFilename: 'venue-plan.pdf',
              mimeType: 'application/pdf',
              byteSize: 120000,
              exifStripped: false,
              createdAt: new Date('2026-05-03T14:00:00Z'),
            },
          ]}
          project={SAMPLE_PROJECT}
          client={SAMPLE_CLIENT}
          studioTimezone="Europe/Berlin"
          locale={locale}
        />,
      );

      expect(html).toContain('data-testid="questionnaire-response-viewer"');
      expect(html).toContain('data-testid="art15-redaction-notice"');
      expect(html).toContain('data-testid="schema-locked-badge"');
      expect(html).toContain(`/api/questionnaires/${QUESTIONNAIRE_ID}/export?format=pdf`);
      expect(html).toContain(`/api/questionnaires/${QUESTIONNAIRE_ID}/export?format=md`);
      expect(html).toContain(`/api/questionnaires/${QUESTIONNAIRE_ID}/export?format=json`);
      expect(html).toContain(
        `/api/questionnaires/${QUESTIONNAIRE_ID}/files/01920000-0000-7000-8000-000000000901`,
      );
      expect(html).toContain('venue-plan.pdf');
      expect(html).toContain('Ceremony');
      expect(html).toContain('data-testid="reopen-questionnaire-btn"');
      expect(html).toContain('Art. 15');
    }

    // Reopened / in_progress state with active link + 24h cooldown
    currentLocale = 'en';
    const reopenedHtml = renderToStaticMarkup(
      <QuestionnaireResponseViewer
        questionnaire={makeOwnerQuestionnaire({
          status: 'in_progress',
          reopenedAt: new Date('2026-05-04T09:00:00Z'),
          remindedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
          reminderCount: 1,
        })}
        response={{
          id: 'resp-1',
          draftAnswers: { couple_names: 'Emma & Liam Updated' },
          draftRevision: 3,
          draftSavedAt: new Date('2026-05-04T10:00:00Z'),
          submittedAnswers: { couple_names: 'Emma & Liam' },
          submissionCount: 1,
        }}
        files={[]}
        project={SAMPLE_PROJECT}
        client={SAMPLE_CLIENT}
        studioTimezone="America/New_York"
        locale="en"
      />,
    );

    expect(reopenedHtml).toContain('data-testid="reopened-draft-banner"');
    expect(reopenedHtml).toContain('data-testid="copy-share-link-btn"');
    expect(reopenedHtml).toContain('data-testid="send-reminder-btn"');
    expect(reopenedHtml).toContain('data-testid="reminder-cooldown-notice"');
    expect(reopenedHtml).toContain('data-testid="revoke-link-btn"');
  });

  it('AC-1 & AC-2: validates composer state, prioritizes matching templates, and handles controller actions', async () => {
    const prioritized = prioritizeTemplatesForProject(SAMPLE_TEMPLATES, 'wedding');
    expect(prioritized[0]?.template.slug).toBe('wedding-day-timeline');
    expect(prioritized[0]?.isRecommended).toBe(true);
    expect(prioritized[1]?.isRecommended).toBe(false);

    const t = (key: string, values?: Record<string, unknown>) =>
      translateStrict('en', 'questionnaires.composer', key, values);

    const initial = createInitialComposerState(
      SAMPLE_PROJECT,
      SAMPLE_CLIENT,
      SAMPLE_TEMPLATES,
      null,
      'en',
    );
    expect(initial.templateId).toBe(SAMPLE_TEMPLATES[1]?.id);
    expect(initial.title).toContain('Emma & Liam Wedding');

    const blankState = composerReducer(initial, {
      type: 'SELECT_TEMPLATE',
      template: null,
      projectTitle: SAMPLE_PROJECT.title,
    });
    expect(blankState.templateId).toBeNull();
    expect(blankState.schemaSnapshot.fields.length).toBe(2);

    const invalidState = {
      ...blankState,
      title: '   ',
      dueAt: '2026-02-30',
      validUntil: '2020-01-01',
    };
    const errors = validateQuestionnaireComposerForm(invalidState, t);
    expect(errors.title).toBeDefined();
    expect(errors.dueAt).toBeDefined();
    expect(errors.validUntil).toBeDefined();

    const sendModalErr = validateSendModalForm('2020-01-01', t);
    expect(sendModalErr).toBeDefined();
    expect(computeValidUntilDateFromPreset('30d', new Date('2026-05-01T00:00:00Z'))).toBe(
      '2026-05-31',
    );

    mockCreateQuestionnaireAction.mockResolvedValue({
      success: true,
      data: { ...makeOwnerQuestionnaire({ status: 'draft' }), id: QUESTIONNAIRE_ID },
    });
    mockSendQuestionnaireAction.mockResolvedValue({
      success: true,
      data: {
        questionnaireId: QUESTIONNAIRE_ID,
        status: 'sent',
        sentAt: new Date(),
        token: 'tok-xyz',
        tokenUrl: '/q/tok-xyz',
      },
    });

    const dispatch = vi.fn();
    const setErrors = vi.fn();
    const controller = createQuestionnaireComposerController({
      state: initial,
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    controller.handleSaveDraft();
    await flush();
    expect(mockCreateQuestionnaireAction).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/questionnaires/${QUESTIONNAIRE_ID}`,
    );

    controller.handleConfirmSend();
    await flush();
    expect(mockSendQuestionnaireAction).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'SET_SENT_RESULT',
      questionnaireId: QUESTIONNAIRE_ID,
      tokenUrl: '/q/tok-xyz',
    });

    const modalController = createSendQuestionnaireModalController(
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      'open-send-questionnaire-btn',
    );
    const preventDefault = vi.fn();
    modalController.handleCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalled();
  });

  it('AC-5: enforces authentication redirect and 404 boundaries on SSR routes', async () => {
    mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    await expect(
      NewQuestionnairePage({ params: Promise.resolve({ locale: 'en', id: PROJECT_ID }) }),
    ).rejects.toThrow(
      `REDIRECT:/en/sign-in?callbackUrl=/en/projects/${PROJECT_ID}/questionnaires/new`,
    );

    mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    await expect(
      QuestionnaireDetailPage({
        params: Promise.resolve({
          locale: 'de',
          id: PROJECT_ID,
          questionnaireId: QUESTIONNAIRE_ID,
        }),
      }),
    ).rejects.toThrow(
      `REDIRECT:/de/sign-in?callbackUrl=/de/projects/${PROJECT_ID}/questionnaires/${QUESTIONNAIRE_ID}`,
    );

    await expect(
      NewQuestionnairePage({ params: Promise.resolve({ locale: 'en', id: 'not-a-uuid' }) }),
    ).rejects.toThrow('NOT_FOUND');

    mockGetQuestionnaireDetailForOwner.mockRejectedValueOnce(
      new QuestionnaireNotFoundError('missing'),
    );
    await expect(
      QuestionnaireDetailPage({
        params: Promise.resolve({
          locale: 'en',
          id: PROJECT_ID,
          questionnaireId: QUESTIONNAIRE_ID,
        }),
      }),
    ).rejects.toThrow('NOT_FOUND');

    // Wrong project IDOR guard
    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({
        projectId: '01920000-0000-7000-8000-000000000999',
      }),
      response: null,
      files: [],
    });
    await expect(
      QuestionnaireDetailPage({
        params: Promise.resolve({
          locale: 'en',
          id: PROJECT_ID,
          questionnaireId: QUESTIONNAIRE_ID,
        }),
      }),
    ).rejects.toThrow('NOT_FOUND');

    // Valid new metadata & detail render
    const newMeta = await generateNewMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID }),
    });
    expect(newMeta.title).toContain('Emma & Liam Wedding');

    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({ status: 'completed' }),
      response: {
        id: 'resp-1',
        draftAnswers: {},
        draftRevision: 1,
        draftSavedAt: null,
        submittedAnswers: { couple_names: 'Emma & Liam' },
        submissionCount: 1,
      },
      files: [],
    });
    const detailMeta = await generateDetailMetadata({
      params: Promise.resolve({
        locale: 'en',
        id: PROJECT_ID,
        questionnaireId: QUESTIONNAIRE_ID,
      }),
    });
    expect(detailMeta.title).toContain('Emma & Liam Wedding');

    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({ status: 'completed' }),
      response: null,
      files: [],
    });
    const detailEl = await QuestionnaireDetailPage({
      params: Promise.resolve({
        locale: 'en',
        id: PROJECT_ID,
        questionnaireId: QUESTIONNAIRE_ID,
      }),
    });
    expect(detailEl).toBeTruthy();

    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({ status: 'draft' }),
      response: null,
      files: [],
    });
    const draftDetailEl = await QuestionnaireDetailPage({
      params: Promise.resolve({
        locale: 'en',
        id: PROJECT_ID,
        questionnaireId: QUESTIONNAIRE_ID,
      }),
    });
    expect(draftDetailEl).toBeTruthy();

    // Additional metadata & 404 edge paths
    expect(
      (await generateNewMetadata({ params: Promise.resolve({ locale: 'en', id: 'bad' }) })).title,
    ).toContain('New Questionnaire');
    mockGetProjectDetail.mockResolvedValueOnce(null);
    expect(
      (await generateNewMetadata({ params: Promise.resolve({ locale: 'en', id: PROJECT_ID }) }))
        .title,
    ).toContain('Project Not Found');
    mockGetProjectDetail.mockResolvedValueOnce(null);
    await expect(
      NewQuestionnairePage({ params: Promise.resolve({ locale: 'en', id: PROJECT_ID }) }),
    ).rejects.toThrow('NOT_FOUND');

    expect(
      (
        await generateDetailMetadata({
          params: Promise.resolve({ locale: 'en', id: 'bad', questionnaireId: QUESTIONNAIRE_ID }),
        })
      ).title,
    ).toBe('Questionnaire · Ownlight');
    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({
        projectId: '01920000-0000-7000-8000-000000000999',
      }),
      response: null,
      files: [],
    });
    expect(
      (
        await generateDetailMetadata({
          params: Promise.resolve({
            locale: 'en',
            id: PROJECT_ID,
            questionnaireId: QUESTIONNAIRE_ID,
          }),
        })
      ).title,
    ).toBe('Questionnaire · Ownlight');

    mockRequireOwner.mockRejectedValueOnce(new Error('auth fail'));
    expect(
      (await generateNewMetadata({ params: Promise.resolve({ locale: 'en', id: PROJECT_ID }) }))
        .title,
    ).toContain('New Questionnaire');
    mockRequireOwner.mockRejectedValueOnce(new Error('auth fail'));
    expect(
      (
        await generateDetailMetadata({
          params: Promise.resolve({
            locale: 'en',
            id: PROJECT_ID,
            questionnaireId: QUESTIONNAIRE_ID,
          }),
        })
      ).title,
    ).toBe('Questionnaire · Ownlight');
    mockGetQuestionnaireDetailForOwner.mockResolvedValueOnce({
      questionnaire: makeOwnerQuestionnaire({ status: 'completed' }),
      response: null,
      files: [],
    });
    mockGetProjectDetail.mockResolvedValueOnce(null);
    await expect(
      QuestionnaireDetailPage({
        params: Promise.resolve({
          locale: 'en',
          id: PROJECT_ID,
          questionnaireId: QUESTIONNAIRE_ID,
        }),
      }),
    ).rejects.toThrow('NOT_FOUND');
  });

  it('AC-1 & AC-2: exercises composer reducer actions, field editor handlers, and validation branches', async () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      translateStrict('en', 'questionnaires.composer', key, values);

    let state = createInitialComposerState(
      SAMPLE_PROJECT,
      { ...SAMPLE_CLIENT, preferredLocale: 'de' },
      SAMPLE_TEMPLATES,
      null,
      'en',
    );
    expect(state.locale).toBe('de');

    // Exercise reducer branches
    state = composerReducer(state, { type: 'SET_TITLE', title: 'Custom Title' });
    state = composerReducer(state, { type: 'SET_DESCRIPTION', description: 'Intro' });
    state = composerReducer(state, { type: 'SET_LOCALE', locale: 'en' });
    state = composerReducer(state, { type: 'SET_DUE_AT', dueAt: '2027-06-01' });
    state = composerReducer(state, { type: 'SET_VALID_UNTIL', validUntil: '2027-07-01' });
    state = composerReducer(state, { type: 'SET_INTERNAL_NOTES', internalNotes: 'Notes' });
    state = composerReducer(state, { type: 'SET_NEW_FIELD_TYPE', fieldType: 'single_choice' });
    state = composerReducer(state, { type: 'OPEN_SEND_MODAL' });
    state = composerReducer(state, {
      type: 'SET_SEND_PRESET',
      preset: '14d',
      date: computeValidUntilDateFromPreset('14d'),
    });
    state = composerReducer(state, { type: 'SET_SEND_VALID_UNTIL', date: '2027-08-01' });
    state = composerReducer(state, { type: 'SET_SAVING', isSaving: true });
    state = composerReducer(state, { type: 'SET_SENDING', isSending: true });
    state = composerReducer(state, { type: 'SET_GENERAL_ERROR', error: 'Oops' });
    state = composerReducer(state, { type: 'CLOSE_SEND_MODAL' });
    expect(state.sendModalOpen).toBe(false);

    // Exercise validation errors across all field types
    const badSchemaErrors = validateQuestionnaireComposerForm(
      {
        title: 'x'.repeat(205),
        description: 'd'.repeat(2005),
        dueAt: '2026-02-30',
        validUntil: '2020-01-01',
        internalNotes: 'n'.repeat(5005),
        schemaSnapshot: {
          version: 1,
          fields: [
            { id: '__proto__', type: 'section', title_en: '', title_de: '' },
            {
              id: 'dup',
              type: 'short_text',
              label_en: '',
              label_de: '',
              required: false,
              maxLength: 50,
            },
            {
              id: 'dup',
              type: 'single_choice',
              label_en: 'Choice',
              label_de: 'Auswahl',
              required: false,
              allowOther: false,
              options: [
                { value: 'a', label_en: '', label_de: '' },
                { value: 'a', label_en: 'A', label_de: 'A' },
              ],
            },
            {
              id: 'grp',
              type: 'repeatable_group',
              presetKind: 'custom',
              label_en: 'Group',
              label_de: 'Gruppe',
              required: false,
              minItems: 3,
              maxItems: 1,
              subFields: [
                {
                  id: 's1',
                  type: 'short_text',
                  label_en: '',
                  label_de: '',
                  required: false,
                  maxLength: 50,
                },
                {
                  id: 's1',
                  type: 'single_choice',
                  label_en: 'S2',
                  label_de: 'S2',
                  required: false,
                  allowOther: false,
                  options: [],
                },
              ],
            },
            {
              id: 'files',
              type: 'file_upload',
              label_en: 'Files',
              label_de: 'Dateien',
              required: false,
              allowedMimeTypes: [],
              maxFiles: 20,
              maxFileSizeMb: 20,
            },
          ],
        },
      },
      t,
    );
    expect(Object.keys(badSchemaErrors).length).toBeGreaterThan(8);

    // Exercise controller event handlers & existing draft update with real reducer dispatch
    let ctrlState = createInitialComposerState(
      SAMPLE_PROJECT,
      SAMPLE_CLIENT,
      SAMPLE_TEMPLATES,
      makeOwnerQuestionnaire({
        status: 'draft',
        schemaSnapshot: {
          version: 1,
          fields: [
            { id: 'sec_1', type: 'section', title_en: 'Sec', title_de: 'Abs' },
            {
              id: 'txt_1',
              type: 'short_text',
              label_en: 'Short',
              label_de: 'Kurz',
              required: false,
              maxLength: 100,
            },
            {
              id: 'choice_1',
              type: 'single_choice',
              label_en: 'Choice',
              label_de: 'Wahl',
              required: false,
              allowOther: false,
              options: [{ value: 'opt1', label_en: 'Opt 1', label_de: 'Opt 1' }],
            },
            {
              id: 'grp_1',
              type: 'repeatable_group',
              presetKind: 'timeline',
              label_en: 'Timeline',
              label_de: 'Ablauf',
              required: true,
              minItems: 1,
              maxItems: 20,
              subFields: [
                { id: 'time', type: 'time', label_en: 'Time', label_de: 'Zeit', required: true },
                {
                  id: 'title',
                  type: 'short_text',
                  label_en: 'Title',
                  label_de: 'Titel',
                  required: true,
                  maxLength: 200,
                },
              ],
            },
            {
              id: 'file_1',
              type: 'file_upload',
              label_en: 'Files',
              label_de: 'Dateien',
              required: false,
              allowedMimeTypes: ['application/pdf', 'image/jpeg'],
              maxFiles: 3,
              maxFileSizeMb: 5,
            },
          ],
        },
      }),
      'en',
    );
    const dispatch = vi.fn((action: Parameters<typeof composerReducer>[1]) => {
      ctrlState = composerReducer(ctrlState, action);
    });
    const setErrors = vi.fn(
      (
        updater: React.SetStateAction<
          import('@/components/questionnaires/questionnaire-composer-helpers').QuestionnaireComposerErrors
        >,
      ) => {
        if (typeof updater === 'function') {
          updater({ title: 'err', 'field.0.id': 'err', 'field.1.label_en': 'err' });
        }
      },
    );
    mockUpdateQuestionnaireAction.mockResolvedValueOnce({
      success: true,
      data: makeOwnerQuestionnaire({ status: 'draft' }),
    });
    const controller = createQuestionnaireComposerController({
      state: ctrlState,
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });

    const mkInputEvent = (value: string, attrs: Record<string, string> = {}, checked = true) => {
      const attrMap = new Map(Object.entries(attrs));
      return {
        target: { value, checked },
        currentTarget: {
          value,
          getAttribute: (k: string) => attrMap.get(k) ?? null,
        },
      } as unknown as React.ChangeEvent<HTMLInputElement>;
    };

    const mkBtnEvent = (attrs: Record<string, string> = {}) => {
      const attrMap = new Map(Object.entries(attrs));
      return {
        currentTarget: {
          getAttribute: (k: string) => attrMap.get(k) ?? null,
        },
      } as unknown as React.MouseEvent<HTMLButtonElement>;
    };

    controller.handleTitleChange(mkInputEvent('New Title'));
    controller.handleDescriptionChange(
      mkInputEvent('New Desc') as unknown as React.ChangeEvent<HTMLTextAreaElement>,
    );
    controller.handleLocaleChange(
      mkInputEvent('de') as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    controller.handleDueAtChange(mkInputEvent('2027-06-10'));
    controller.handleValidUntilChange(mkInputEvent('2027-07-10'));
    controller.handleInternalNotesChange(
      mkInputEvent('Studio notes') as unknown as React.ChangeEvent<HTMLTextAreaElement>,
    );
    controller.handleNewFieldTypeChange(
      mkInputEvent('file_upload') as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    controller.handleAddField();
    controller.handleMoveFieldUp(mkBtnEvent({ 'data-index': '1' }));
    controller.handleMoveFieldDown(mkBtnEvent({ 'data-index': '0' }));
    controller.handleFieldTextChange(
      mkInputEvent('Sec Updated', { 'data-index': '1', 'data-prop': 'title_en' }),
    );
    controller.handleFieldTextChange(
      mkInputEvent('Short Updated', { 'data-index': '0', 'data-prop': 'label_en' }),
    );
    controller.handleFieldNumberChange(
      mkInputEvent('300', { 'data-index': '0', 'data-prop': 'maxLength' }),
    );
    controller.handleFieldNumberChange(
      mkInputEvent('2', { 'data-index': '3', 'data-prop': 'minItems' }),
    );
    controller.handleFieldNumberChange(
      mkInputEvent('10', { 'data-index': '3', 'data-prop': 'maxItems' }),
    );
    controller.handleFieldNumberChange(
      mkInputEvent('4', { 'data-index': '4', 'data-prop': 'maxFiles' }),
    );
    controller.handleFieldNumberChange(
      mkInputEvent('8', { 'data-index': '4', 'data-prop': 'maxFileSizeMb' }),
    );
    controller.handleFieldCheckboxChange(
      mkInputEvent('', { 'data-index': '0', 'data-prop': 'required' }),
    );
    controller.handleFieldCheckboxChange(
      mkInputEvent('', { 'data-index': '2', 'data-prop': 'allowOther' }),
    );
    controller.handleMimeCheckboxChange(
      mkInputEvent('', { 'data-index': '4', 'data-mime': 'image/webp' }, true),
    );
    controller.handleMimeCheckboxChange(
      mkInputEvent('', { 'data-index': '4', 'data-mime': 'image/jpeg' }, false),
    );
    controller.handlePresetKindChange(
      mkInputEvent('shot_list', {
        'data-index': '3',
      }) as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    controller.handleAddOption(mkBtnEvent({ 'data-index': '2' }));
    controller.handleOptionTextChange(
      mkInputEvent('opt_new', { 'data-index': '2', 'data-opt-index': '0', 'data-prop': 'value' }),
    );
    controller.handleOptionTextChange(
      mkInputEvent('Opt EN', { 'data-index': '2', 'data-opt-index': '0', 'data-prop': 'label_en' }),
    );
    controller.handleOptionTextChange(
      mkInputEvent('Opt DE', { 'data-index': '2', 'data-opt-index': '0', 'data-prop': 'label_de' }),
    );
    controller.handleRemoveOption(mkBtnEvent({ 'data-index': '2', 'data-opt-index': '1' }));
    controller.handleAddSubField(mkBtnEvent({ 'data-index': '3', 'data-sub-type': 'short_text' }));
    controller.handleSubFieldTextChange(
      mkInputEvent('Col', { 'data-index': '3', 'data-sub-index': '0', 'data-prop': 'label_en' }),
    );
    controller.handleRemoveSubField(mkBtnEvent({ 'data-index': '3', 'data-sub-index': '1' }));
    controller.handleRemoveField(mkBtnEvent({ 'data-index': '5' }));

    expect(ctrlState.schemaSnapshot.fields.length).toBe(5);
    const richSchemaSnapshot = structuredClone(ctrlState.schemaSnapshot);

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    controller.handleSaveDraft();
    await flush();
    expect(mockUpdateQuestionnaireAction).toHaveBeenCalledTimes(1);
    expect(mockRefresh).toHaveBeenCalled();

    // Error paths on create/update/send
    mockUpdateQuestionnaireAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Update failed',
    });
    controller.handleSaveDraft();
    await flush();
    expect(ctrlState.generalError).toBe('Update failed');

    mockUpdateQuestionnaireAction.mockResolvedValueOnce({
      success: true,
      data: makeOwnerQuestionnaire({ status: 'draft' }),
    });
    mockSendQuestionnaireAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Send failed',
    });
    controller.handleConfirmSend();
    await flush();
    expect(ctrlState.generalError).toBe('Send failed');

    controller.handleTemplateSelectChange(
      mkInputEvent(
        SAMPLE_TEMPLATES[0]?.id ?? '',
      ) as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    controller.handleOpenSendModal();
    controller.handleCloseSendModal();
    controller.handleSendPresetChange('60d');
    controller.handleSendValidUntilChange('2027-09-01');
    controller.handleDoneAfterSend();

    // Render QuestionnaireComposer with rich multi-type template + initialErrors + blank templates fallback
    const richComposerHtml = renderToStaticMarkup(
      <QuestionnaireComposer
        project={SAMPLE_PROJECT}
        client={SAMPLE_CLIENT}
        templates={SAMPLE_TEMPLATES}
        initialQuestionnaire={makeOwnerQuestionnaire({
          status: 'draft',
          schemaSnapshot: richSchemaSnapshot,
        })}
        initialErrors={{
          title: 'Title err',
          description: 'Desc err',
          dueAt: 'Due err',
          validUntil: 'Valid err',
          internalNotes: 'Notes err',
          fields: 'Fields err',
          'field.0.id': 'ID err',
          'field.0.label_en': 'Label EN err',
          'field.0.label_de': 'Label DE err',
          'field.1.title_en': 'Sec EN err',
          'field.1.title_de': 'Sec DE err',
          'field.2.options': 'Options err',
          'field.2.opt.0.value': 'Opt val err',
          'field.2.opt.0.label_en': 'Opt EN err',
          'field.2.opt.0.label_de': 'Opt DE err',
          'field.3.minItems': 'Min items err',
          'field.3.subFields': 'Subfields err',
          'field.3.sub.0.id': 'Sub ID err',
          'field.3.sub.0.label_en': 'Sub EN err',
          'field.3.sub.0.label_de': 'Sub DE err',
          'field.3.sub.0.options': 'Sub opt err',
          'field.4.allowedMimeTypes': 'Mime err',
          'field.4.maxFiles': 'Max files err',
          'field.4.maxFileSizeMb': 'Max size err',
        }}
        locale="en"
      />,
    );
    expect(richComposerHtml).toContain('data-testid="composer-field-card-4"');
    expect(richComposerHtml).toContain('data-testid="composer-validation-summary"');
    expect(richComposerHtml).toContain('role="alert"');
    // Regression checks for I1-U01, I1-V02, I1-U02, I1-U04
    expect(richComposerHtml).toContain('id="field.2-options-error"');
    expect(richComposerHtml).toContain('id="field.2-opt-0-val-error"');
    expect(richComposerHtml).toContain('id="field.2-opt-0-en-error"');
    expect(richComposerHtml).toContain('id="field.2-opt-0-de-error"');
    expect(richComposerHtml).toContain('id="field.3-min-items-error"');
    expect(richComposerHtml).toContain('id="field.3-subfields-error"');
    expect(richComposerHtml).toContain('id="field.3.sub.0-id-error"');
    expect(richComposerHtml).toContain('id="field.3.sub.0-en-error"');
    expect(richComposerHtml).toContain('id="field.3.sub.0-de-error"');
    expect(richComposerHtml).toContain('id="field.4-mime-error"');
    expect(richComposerHtml).toContain('id="field.4-max-files-error"');
    expect(richComposerHtml).toContain('id="field.4-max-size-error"');
    expect(richComposerHtml).toContain('data-testid="composer-field-allow-other-2"');
    expect(richComposerHtml).toContain('for="field.2-opt-0-val"');
    expect(richComposerHtml).toContain('for="field.3-sub-0-id"');
    expect(richComposerHtml).toContain('min-h-[24px]');

    const blankComposerHtml = renderToStaticMarkup(
      <QuestionnaireComposer
        project={SAMPLE_PROJECT}
        client={SAMPLE_CLIENT}
        templates={[]}
        initialQuestionnaire={null}
        locale="de"
      />,
    );
    expect(blankComposerHtml).toContain('data-testid="questionnaire-composer"');

    // Render SendQuestionnaireModal with validation error, generalError, and isSending
    const baseModalState = createInitialComposerState(
      SAMPLE_PROJECT,
      SAMPLE_CLIENT,
      SAMPLE_TEMPLATES,
      makeOwnerQuestionnaire({ status: 'draft' }),
      'en',
    );
    const errorModalHtml = renderToStaticMarkup(
      <SendQuestionnaireModal
        state={{
          ...baseModalState,
          sendModalOpen: true,
          sendValidUntil: '2020-01-01',
          generalError: 'Send failed',
          isSending: true,
        }}
        client={SAMPLE_CLIENT}
        onClose={vi.fn()}
        onPresetChange={vi.fn()}
        onValidUntilChange={vi.fn()}
        onConfirmSend={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect(errorModalHtml).toContain('data-testid="send-modal-general-error"');
    expect(errorModalHtml).toContain('Sending...');

    // Render QuestionnaireResponseViewer with multi_choice, archived status, empty rows/files, null notes
    const multiViewerHtml = renderToStaticMarkup(
      <QuestionnaireResponseViewer
        questionnaire={makeOwnerQuestionnaire({
          status: 'archived',
          description: null,
          internalNotes: null,
          schemaSnapshot: {
            version: 1,
            fields: [
              {
                id: 'multi',
                type: 'multi_choice',
                label_en: 'Multi',
                label_de: 'Mehrfach',
                required: false,
                allowOther: false,
                options: [{ value: 'a', label_en: 'Option A', label_de: 'Option A' }],
              },
              {
                id: 'empty_multi',
                type: 'multi_choice',
                label_en: 'Empty Multi',
                label_de: 'Leer',
                required: false,
                allowOther: false,
                options: [{ value: 'b', label_en: 'Option B', label_de: 'Option B' }],
              },
              {
                id: 'empty_text',
                type: 'short_text',
                label_en: 'Empty Text',
                label_de: 'Leer',
                required: false,
                maxLength: 50,
              },
              {
                id: 'empty_group',
                type: 'repeatable_group',
                presetKind: 'custom',
                label_en: 'Empty Group',
                label_de: 'Leere Gruppe',
                required: false,
                minItems: 0,
                maxItems: 5,
                subFields: [
                  {
                    id: 'c1',
                    type: 'short_text',
                    label_en: 'Col',
                    label_de: 'Spalte',
                    required: false,
                    maxLength: 50,
                  },
                ],
              },
              {
                id: 'empty_upload',
                type: 'file_upload',
                label_en: 'Empty Upload',
                label_de: 'Leerer Upload',
                required: false,
                allowedMimeTypes: ['application/pdf'],
                maxFiles: 2,
                maxFileSizeMb: 5,
              },
            ],
          },
          timelineSyncedAt: new Date('2026-05-05T10:00:00Z'),
        })}
        response={{
          id: 'r-multi',
          draftAnswers: {},
          draftRevision: 1,
          draftSavedAt: null,
          submittedAnswers: { multi: { selected: ['a'] } },
          submissionCount: 1,
        }}
        files={[]}
        project={SAMPLE_PROJECT}
        client={{ ...SAMPLE_CLIENT, email: null }}
        studioTimezone="UTC"
        locale="en"
      />,
    );
    expect(multiViewerHtml).toContain('Option A');
    expect(multiViewerHtml).toContain('Not answered yet');

    const workspaceDraftHtml = renderToStaticMarkup(
      <QuestionnaireWorkspace
        questionnaire={makeOwnerQuestionnaire({ status: 'draft' })}
        response={null}
        files={[]}
        project={SAMPLE_PROJECT}
        client={SAMPLE_CLIENT}
        templates={SAMPLE_TEMPLATES}
        studioTimezone="UTC"
        locale="en"
      />,
    );
    expect(workspaceDraftHtml).toContain('data-testid="questionnaire-composer"');

    const workspaceSentHtml = renderToStaticMarkup(
      <QuestionnaireWorkspace
        questionnaire={makeOwnerQuestionnaire({ status: 'sent' })}
        response={null}
        files={[]}
        project={SAMPLE_PROJECT}
        client={SAMPLE_CLIENT}
        templates={[]}
        studioTimezone="UTC"
        locale="en"
      />,
    );
    expect(workspaceSentHtml).toContain('data-testid="questionnaire-response-viewer"');

    // Additional controller guard & failure paths
    const badCtrl = createQuestionnaireComposerController({
      state: { ...ctrlState, questionnaireId: null, title: '' },
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });
    badCtrl.handleSaveDraft();
    badCtrl.handleOpenSendModal();
    badCtrl.handleMoveFieldUp(mkBtnEvent({ 'data-index': '0' }));
    badCtrl.handleMoveFieldDown(mkBtnEvent({ 'data-index': '99' }));
    badCtrl.handleRemoveField(mkBtnEvent({ 'data-index': '-1' }));
    badCtrl.handleFieldTextChange(mkInputEvent('x', { 'data-index': '-1', 'data-prop': 'id' }));
    badCtrl.handleFieldNumberChange(
      mkInputEvent('abc', { 'data-index': '0', 'data-prop': 'maxLength' }),
    );
    badCtrl.handleFieldCheckboxChange(
      mkInputEvent('', { 'data-index': '-1', 'data-prop': 'required' }),
    );
    badCtrl.handleMimeCheckboxChange(
      mkInputEvent('', { 'data-index': '-1', 'data-mime': 'image/png' }),
    );
    badCtrl.handlePresetKindChange(
      mkInputEvent('custom', {
        'data-index': '-1',
      }) as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    badCtrl.handleAddOption(mkBtnEvent({ 'data-index': '-1' }));
    badCtrl.handleRemoveOption(mkBtnEvent({ 'data-index': '-1', 'data-opt-index': '0' }));
    badCtrl.handleOptionTextChange(
      mkInputEvent('x', { 'data-index': '-1', 'data-opt-index': '0' }),
    );
    badCtrl.handleAddSubField(mkBtnEvent({ 'data-index': '-1' }));
    badCtrl.handleRemoveSubField(mkBtnEvent({ 'data-index': '-1', 'data-sub-index': '0' }));
    badCtrl.handleSubFieldTextChange(
      mkInputEvent('x', { 'data-index': '-1', 'data-sub-index': '0' }),
    );

    mockCreateQuestionnaireAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Create failed',
    });
    const newCtrl = createQuestionnaireComposerController({
      state: {
        ...ctrlState,
        questionnaireId: null,
        title: 'Valid Title',
        sendValidUntil: '2020-01-01',
      },
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });
    newCtrl.handleSaveDraft();
    await flush();
    newCtrl.handleConfirmSend();
    await flush();
    newCtrl.handleTemplateSelectChange(
      mkInputEvent('') as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    newCtrl.handleSendPresetChange('custom');
    newCtrl.handleDoneAfterSend();

    const deState = createInitialComposerState(
      SAMPLE_PROJECT,
      SAMPLE_CLIENT,
      SAMPLE_TEMPLATES,
      null,
      'de',
    );
    const deBlank = composerReducer(
      { ...deState, locale: 'de' },
      { type: 'SELECT_TEMPLATE', template: null, projectTitle: SAMPLE_PROJECT.title },
    );
    expect(deBlank.title).toContain('Fragebogen');
    const deWithTpl = composerReducer(deBlank, {
      type: 'SELECT_TEMPLATE',
      template: SAMPLE_TEMPLATES[0] ?? null,
      projectTitle: SAMPLE_PROJECT.title,
    });
    expect(deWithTpl.title).toContain('Portrait');

    // Exercise persistDraft failure during handleConfirmSend
    mockCreateQuestionnaireAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: '',
    });
    const failCreateCtrl = createQuestionnaireComposerController({
      state: {
        ...ctrlState,
        questionnaireId: null,
        title: 'Valid Title',
        validUntil: '2027-09-01',
        sendValidUntil: '2027-09-01',
      },
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });
    failCreateCtrl.handleConfirmSend();
    await flush();

    // Regression I1-V01: failed sendAction after createAction retains questionnaireId so retry uses updateAction
    mockCreateQuestionnaireAction.mockClear();
    mockUpdateQuestionnaireAction.mockClear();
    mockSendQuestionnaireAction.mockClear();
    let v01State: QuestionnaireComposerState = {
      ...ctrlState,
      questionnaireId: null,
      title: 'V01 Regression',
      validUntil: '2027-09-01',
      sendValidUntil: '2027-09-01',
    };
    const v01Dispatch = vi.fn((action: Parameters<typeof composerReducer>[1]) => {
      v01State = composerReducer(v01State, action);
    });
    mockCreateQuestionnaireAction.mockResolvedValueOnce({
      success: true,
      data: {
        ...makeOwnerQuestionnaire({ status: 'draft' }),
        id: '01920000-0000-7000-8000-000000000977',
      },
    });
    mockSendQuestionnaireAction.mockResolvedValueOnce({
      success: false,
      code: 'INTERNAL_ERROR',
      error: 'Transient SMTP outage',
    });
    const v01Ctrl = createQuestionnaireComposerController({
      state: v01State,
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch: v01Dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });
    v01Ctrl.handleConfirmSend();
    await flush();
    expect(v01State.questionnaireId).toBe('01920000-0000-7000-8000-000000000977');
    expect(mockCreateQuestionnaireAction).toHaveBeenCalledTimes(1);

    mockUpdateQuestionnaireAction.mockResolvedValueOnce({
      success: true,
      data: {
        ...makeOwnerQuestionnaire({ status: 'draft' }),
        id: '01920000-0000-7000-8000-000000000977',
      },
    });
    mockSendQuestionnaireAction.mockResolvedValueOnce({
      success: true,
      data: {
        questionnaireId: '01920000-0000-7000-8000-000000000977',
        status: 'sent',
        sentAt: new Date(),
        token: 'tok-v01',
        tokenUrl: '/q/tok-v01',
      },
    });
    const v01RetryCtrl = createQuestionnaireComposerController({
      state: v01State,
      project: SAMPLE_PROJECT,
      client: SAMPLE_CLIENT,
      templates: SAMPLE_TEMPLATES,
      dispatch: v01Dispatch,
      setErrors,
      createAction:
        mockCreateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').createQuestionnaireAction,
      updateAction:
        mockUpdateQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').updateQuestionnaireAction,
      sendAction:
        mockSendQuestionnaireAction as unknown as typeof import('@/server/questionnaires/actions').sendQuestionnaireAction,
      router: { push: mockPush, refresh: mockRefresh },
      t,
    });
    v01RetryCtrl.handleConfirmSend();
    await flush();
    expect(mockCreateQuestionnaireAction).toHaveBeenCalledTimes(1);
    expect(mockUpdateQuestionnaireAction).toHaveBeenCalledTimes(1);

    const modalCtrl = createSendQuestionnaireModalController(
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      undefined,
      'https://example.com/q/abc',
      vi.fn(),
    );
    modalCtrl.handleOpenChange(false);
    modalCtrl.handlePresetSelectChange(
      mkInputEvent('14d') as unknown as React.ChangeEvent<HTMLSelectElement>,
    );
    modalCtrl.handleValidUntilInputChange(mkInputEvent('2027-09-01'));
    modalCtrl.handleConfirmClick();
    modalCtrl.handleCopySentUrl();
    await flush();
  });
});
