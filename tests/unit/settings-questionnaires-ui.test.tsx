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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, refresh: mockRefresh }),
  usePathname: () => '/en/settings/questionnaires',
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => mockRedirect(url),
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
  usePathname: () => '/settings/questionnaires',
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

const mockListQuestionnaireTemplates = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/questionnaires/template-repo', () => ({
  listQuestionnaireTemplates: async (): Promise<unknown> => await mockListQuestionnaireTemplates(),
}));

import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import { QuestionnaireTemplatesList } from '@/components/settings/questionnaire-templates-list';
import { QuestionnaireTemplateBuilderModal } from '@/components/settings/questionnaire-template-builder-modal';
import { QuestionnaireTemplatePreviewModal } from '@/components/settings/questionnaire-template-preview-modal';
import { SettingsNav } from '@/components/settings/settings-nav';
import SettingsPage from '@/app/[locale]/settings/page';
import QuestionnaireTemplatesSettingsPage, {
  generateMetadata,
} from '@/app/[locale]/settings/questionnaires/page';

const richTemplate: QuestionnaireTemplate = {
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
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  schemaJson: {
    version: 1,
    fields: [
      {
        id: 'sec_overview',
        type: 'section',
        title_en: 'Overview',
        title_de: 'Überblick',
        description_en: 'Key event details',
        description_de: 'Wichtige Eckdaten',
      },
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 150,
        placeholder_en: 'Emma & Liam',
        placeholder_de: 'Emma & Liam',
      },
      {
        id: 'special_notes',
        type: 'long_text',
        label_en: 'Special Notes',
        label_de: 'Besondere Hinweise',
        required: false,
        maxLength: 2000,
      },
      {
        id: 'ceremony_style',
        type: 'single_choice',
        label_en: 'Ceremony Style',
        label_de: 'Art der Trauung',
        required: true,
        allowOther: true,
        options: [
          { value: 'civil', label_en: 'Civil', label_de: 'Standesamt' },
          { value: 'outdoor', label_en: 'Outdoor', label_de: 'Freie Trauung' },
        ],
      },
      {
        id: 'coverage_focus',
        type: 'multi_choice',
        label_en: 'Coverage Focus',
        label_de: 'Schwerpunkte',
        required: false,
        allowOther: true,
        minSelections: 1,
        maxSelections: 2,
        options: [
          { value: 'prep', label_en: 'Getting Ready', label_de: 'Vorbereitungen' },
          { value: 'party', label_en: 'Reception', label_de: 'Abendfeier' },
        ],
      },
      {
        id: 'wedding_date',
        type: 'date',
        label_en: 'Wedding Date',
        label_de: 'Hochzeitsdatum',
        required: true,
        minDate: '2026-01-01',
        maxDate: '2030-12-31',
      },
      {
        id: 'sunset_time',
        type: 'time',
        label_en: 'Golden Hour Time',
        label_de: 'Abendlicht-Uhrzeit',
        required: false,
        stepMinutes: 15,
      },
      {
        id: 'day_timeline',
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Run of Show',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 20,
        subFields: [
          {
            id: 'time',
            type: 'time',
            label_en: 'Start Time',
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
          {
            id: 'notes',
            type: 'long_text',
            label_en: 'Details',
            label_de: 'Hinweise',
            required: false,
            maxLength: 500,
          },
          {
            id: 'priority',
            type: 'single_choice',
            label_en: 'Priority',
            label_de: 'Priorität',
            required: false,
            allowOther: false,
            options: [{ value: 'high', label_en: 'High', label_de: 'Hoch' }],
          },
        ],
      },
      {
        id: 'floorplan',
        type: 'file_upload',
        label_en: 'Venue Floorplan',
        label_de: 'Raumplan',
        required: false,
        allowedMimeTypes: ['image/jpeg', 'application/pdf'],
        maxFiles: 3,
        maxFileSizeMb: 5,
      },
    ],
  },
};

const archivedTemplate: QuestionnaireTemplate = {
  ...richTemplate,
  id: '01920000-0000-7000-8000-000000000409',
  name: 'Archived Legacy Intake',
  slug: 'archived-legacy-intake',
  isSystem: false,
  isActive: false,
  version: 1,
};

describe('TASK-0082: Questionnaire Templates UI Static Render & Route Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({ user: { id: 'owner-1', role: 'owner' } });
    mockListQuestionnaireTemplates.mockResolvedValue([richTemplate, archivedTemplate]);
  });

  describe('Route, Navigation, and Auth Redirect (AC-1, AC-5)', () => {
    it('AC-1: SettingsNav includes /settings/questionnaires link in EN and DE', () => {
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(<SettingsNav />);
      expect(htmlEn).toContain('href="/settings/questionnaires"');
      expect(htmlEn).toContain('data-testid="settings-nav-questionnaires"');
      expect(htmlEn).toContain('Questionnaires');

      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(<SettingsNav />);
      expect(htmlDe).toContain('Fragebögen');
    });

    it('AC-1: SettingsPage renders questionnaires settings card', () => {
      currentLocale = 'en';
      const html = renderToStaticMarkup(<SettingsPage />);
      expect(html).toContain('data-testid="settings-card-questionnaires"');
      expect(html).toContain('href="/settings/questionnaires"');
    });

    it('AC-5: QuestionnaireTemplatesSettingsPage redirects unauthenticated visitors to sign-in', async () => {
      mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));

      await expect(
        QuestionnaireTemplatesSettingsPage({ params: Promise.resolve({ locale: 'en' }) }),
      ).rejects.toThrow('REDIRECT:/en/sign-in?callbackUrl=/en/settings/questionnaires');
    });

    it('AC-1, AC-6: QuestionnaireTemplatesSettingsPage renders SettingsNav and templates list when authenticated', async () => {
      const element = await QuestionnaireTemplatesSettingsPage({
        params: Promise.resolve({ locale: 'de' }),
      });
      currentLocale = 'de';
      const html = renderToStaticMarkup(element);

      expect(html).toContain('data-testid="settings-nav"');
      expect(html).toContain('data-testid="questionnaire-templates-settings-view"');
      expect(html).toContain('Wedding Day Timeline');

      const metaEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(metaEn.title).toBe('Questionnaire Templates · Ownlight');

      const metaDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(metaDe.title).toBe('Fragebogen-Vorlagen · Ownlight');

      const { getTranslations } = await import('next-intl/server');
      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n fail'));
      const fallbackEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(fallbackEn.title).toBe('Questionnaire Templates · Ownlight');

      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n fail'));
      const fallbackDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(fallbackDe.title).toBe('Fragebogen-Vorlagen · Ownlight');

      const elEn = await QuestionnaireTemplatesSettingsPage({
        params: Promise.resolve({ locale: 'en' }),
      });
      currentLocale = 'en';
      expect(renderToStaticMarkup(elEn)).toContain(
        'data-testid="questionnaire-templates-settings-view"',
      );
    });
  });

  describe('QuestionnaireTemplatesList Static Render (AC-1, AC-3, AC-6)', () => {
    it('AC-1: renders seeded templates with version, project type, active badge, and action controls in EN', () => {
      currentLocale = 'en';
      const html = renderToStaticMarkup(
        <QuestionnaireTemplatesList initialTemplates={[richTemplate, archivedTemplate]} />,
      );

      expect(html).toContain('data-testid="questionnaire-template-row-wedding-day-timeline"');
      expect(html).toContain('v2');
      expect(html).toContain('Wedding');
      expect(html).toContain('Built-in');
      expect(html).toContain('Active');
      expect(html).toContain('9 fields');
      expect(html).toContain('data-testid="preview-qt-wedding-day-timeline"');
      expect(html).toContain('data-testid="edit-qt-wedding-day-timeline"');
      expect(html).toContain('data-testid="duplicate-qt-wedding-day-timeline"');
      expect(html).toContain('data-testid="archive-qt-wedding-day-timeline"');
    });

    it('AC-3, AC-6: renders archived templates list and empty states in EN and DE with zero missing keys', () => {
      currentLocale = 'de';
      const htmlArchivedDe = renderToStaticMarkup(
        <QuestionnaireTemplatesList
          initialTemplates={[richTemplate, archivedTemplate]}
          locale="de"
          initialShowArchived={true}
          initialTemplateToArchive={richTemplate}
        />,
      );
      expect(htmlArchivedDe).toContain('aria-label="Navigationspfad"');
      expect(htmlArchivedDe).toContain('Archived Legacy Intake');
      expect(htmlArchivedDe).toContain('Archiviert');
      expect(htmlArchivedDe).toContain('Wiederherstellen');
      expect(htmlArchivedDe).toContain('data-testid="questionnaire-template-archive-dialog"');

      const htmlEmptyDe = renderToStaticMarkup(
        <QuestionnaireTemplatesList initialTemplates={[]} locale="de" />,
      );
      expect(htmlEmptyDe).toContain('data-testid="questionnaire-templates-empty-state"');
    });
  });

  describe('QuestionnaireTemplateBuilderModal Static Render (AC-2, AC-6)', () => {
    it('AC-2: renders all 9 field type editors and validation alerts cleanly in EN and DE', () => {
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(
        <QuestionnaireTemplateBuilderModal
          template={richTemplate}
          isOpen={true}
          initialErrors={{
            name: 'Template name error',
            slug: 'Slug error',
            titleEn: 'Title EN error',
            titleDe: 'Title DE error',
            descriptionEn: 'Desc EN error',
            descriptionDe: 'Desc DE error',
            fields: 'Fields error',
            'field.0.id': 'Bad ID',
            'field.0.title_en': 'Section EN required',
            'field.0.title_de': 'Section DE required',
            'field.1.label_en': 'Label EN required',
            'field.1.label_de': 'Label DE required',
            'field.4.options': 'Options required',
            'field.4.minSelections': 'Min > Max selections',
            'field.4.opt.0.value': 'Option value error',
            'field.4.opt.0.label_en': 'Option EN error',
            'field.4.opt.0.label_de': 'Option DE error',
            'field.5.minDate': 'Min > Max date',
            'field.5.maxDate': 'Max date error',
            'field.7.minItems': 'Min > Max items',
            'field.7.subFields': 'Sub-fields required',
            'field.7.sub.0.id': 'Sub ID error',
            'field.7.sub.0.label_en': 'Sub EN error',
            'field.7.sub.0.label_de': 'Sub DE error',
            'field.7.sub.0.options': 'Sub options error',
            'field.7.sub.0.opt.0.value': 'Sub opt val error',
            'field.8.maxFiles': 'Max files error',
            'field.8.maxFileSizeMb': 'Max file size error',
            'field.8.allowedMimeTypes': 'Select MIME',
          }}
          onClose={vi.fn()}
          onSave={vi.fn()}
        />,
      );
      expect(htmlEn).toContain('data-testid="questionnaire-template-builder-modal"');
      expect(htmlEn).toContain('data-testid="builder-validation-summary"');
      expect(htmlEn).toContain('Template name error');
      expect(htmlEn).toContain('Slug error');
      expect(htmlEn).toContain('Title EN error');
      expect(htmlEn).toContain('Title DE error');
      expect(htmlEn).toContain('Desc EN error');
      expect(htmlEn).toContain('Desc DE error');
      expect(htmlEn).toContain('Fields error');
      expect(htmlEn).toContain('Bad ID');
      expect(htmlEn).toContain('Section EN required');
      expect(htmlEn).toContain('Section DE required');
      expect(htmlEn).toContain('Label EN required');
      expect(htmlEn).toContain('Label DE required');
      expect(htmlEn).toContain('Options required');
      expect(htmlEn).toContain('Min &gt; Max selections');
      expect(htmlEn).toContain('Option value error');
      expect(htmlEn).toContain('Option EN error');
      expect(htmlEn).toContain('Option DE error');
      expect(htmlEn).toContain('Min &gt; Max date');
      expect(htmlEn).toContain('Max date error');
      expect(htmlEn).toContain('Min &gt; Max items');
      expect(htmlEn).toContain('Sub-fields required');
      expect(htmlEn).toContain('Sub ID error');
      expect(htmlEn).toContain('Sub EN error');
      expect(htmlEn).toContain('Sub DE error');
      expect(htmlEn).toContain('Sub options error');
      expect(htmlEn).toContain('Sub opt val error');
      expect(htmlEn).toContain('Max files error');
      expect(htmlEn).toContain('Max file size error');
      expect(htmlEn).toContain('Select MIME');
      expect(htmlEn).toContain('data-testid="field-preset-7"');
      expect(htmlEn).toContain('data-testid="field-mime-8-jpeg"');

      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(
        <QuestionnaireTemplateBuilderModal
          template={null}
          isOpen={true}
          onClose={vi.fn()}
          onSave={vi.fn()}
        />,
      );
      expect(htmlDe).toContain('Fragebogen-Vorlage erstellen');
      expect(htmlDe).toContain('Feld hinzufügen');

      const htmlClosed = renderToStaticMarkup(
        <QuestionnaireTemplateBuilderModal
          template={null}
          isOpen={false}
          onClose={vi.fn()}
          onSave={vi.fn()}
        />,
      );
      expect(htmlClosed).not.toContain('data-testid="questionnaire-template-builder-modal"');
    });

    it('AC-2: escapes HTML/script XSS strings in template labels when rendering', () => {
      const xssTemplate: QuestionnaireTemplate = {
        ...richTemplate,
        name: '<script>alert(1)</script>',
        titleEn: '<img src=x onerror=alert(1)>',
      };
      const html = renderToStaticMarkup(
        <QuestionnaireTemplatesList initialTemplates={[xssTemplate]} />,
      );
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<img src=x');
    });
  });

  describe('QuestionnaireTemplatePreviewModal Static Render (AC-4, AC-6)', () => {
    it('AC-4, AC-6: renders bilingual EN and DE preview with repeatable group columns and file upload limit hints', () => {
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(
        <QuestionnaireTemplatePreviewModal
          template={richTemplate}
          isOpen={true}
          initialPreviewLocale="en"
          onClose={vi.fn()}
        />,
      );
      expect(htmlEn).toContain('data-testid="questionnaire-template-preview-modal"');
      expect(htmlEn).toContain('Wedding Day Timeline &amp; Logistics');
      expect(htmlEn).toContain('Allowed formats: JPEG, PDF · Max 3 files · Up to 5 MB each');
      expect(htmlEn).toContain('Run of Show');
      expect(htmlEn).toContain('Preview Mode — Answers entered here are not saved.');

      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(
        <QuestionnaireTemplatePreviewModal
          template={richTemplate}
          isOpen={true}
          initialPreviewLocale="de"
          onClose={vi.fn()}
        />,
      );
      expect(htmlDe).toContain('Tagesablauf &amp; Organisation der Hochzeit');
      expect(htmlDe).toContain(
        'Erlaubte Formate: JPEG, PDF · Max. 3 Dateien · Bis zu 5 MB pro Datei',
      );
      expect(htmlDe).toContain('Datenschutz-Hinweis');

      const minimalTemplate: QuestionnaireTemplate = {
        ...richTemplate,
        descriptionEn: null,
        descriptionDe: null,
        schemaJson: {
          version: 1,
          fields: [
            { id: 's_min', type: 'section', title_en: 'S', title_de: 'S' },
            {
              id: 'st_min',
              type: 'short_text',
              label_en: 'ST',
              label_de: 'ST',
              help_en: 'Help EN',
              help_de: 'Hilfe DE',
              required: false,
              maxLength: 50,
            },
            {
              id: 'lt_min',
              type: 'long_text',
              label_en: 'LT',
              label_de: 'LT',
              required: false,
              maxLength: 500,
            },
            {
              id: 'sc_min',
              type: 'single_choice',
              label_en: 'SC',
              label_de: 'SC',
              required: false,
              allowOther: false,
              options: [{ value: 'a', label_en: 'A', label_de: 'A' }],
            },
            {
              id: 'mc_min',
              type: 'multi_choice',
              label_en: 'MC',
              label_de: 'MC',
              required: false,
              allowOther: false,
              options: [{ value: 'b', label_en: 'B', label_de: 'B' }],
            },
            { id: 'dt_min', type: 'date', label_en: 'D', label_de: 'D', required: false },
            { id: 'tm_min', type: 'time', label_en: 'T', label_de: 'T', required: false },
          ],
        },
      };
      currentLocale = 'en';
      const htmlMin = renderToStaticMarkup(
        <QuestionnaireTemplatePreviewModal
          template={minimalTemplate}
          isOpen={true}
          initialPreviewLocale="en"
          onClose={vi.fn()}
        />,
      );
      expect(htmlMin).toContain('No introductory instructions configured.');
      expect(htmlMin).toContain('Help EN');

      currentLocale = 'de';
      const htmlMinDe = renderToStaticMarkup(
        <QuestionnaireTemplatePreviewModal
          template={minimalTemplate}
          isOpen={true}
          initialPreviewLocale="de"
          onClose={vi.fn()}
        />,
      );
      expect(htmlMinDe).toContain('Keine einleitenden Hinweise hinterlegt.');

      const htmlClosed = renderToStaticMarkup(
        <QuestionnaireTemplatePreviewModal template={null} isOpen={false} onClose={vi.fn()} />,
      );
      expect(htmlClosed).not.toContain('data-testid="questionnaire-template-preview-modal"');
    });
  });
});
