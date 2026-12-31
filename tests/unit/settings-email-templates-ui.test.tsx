import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/settings/emails',
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/settings/emails',
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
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

const mockGetSmtpSettingsSummary = vi.fn<() => Promise<unknown>>();
const mockResolveEnvSmtpConfig = vi.fn<() => unknown>();
const mockListEmailTemplates = vi.fn<() => Promise<unknown[]>>();

vi.mock('@/server/email/smtp-config', () => ({
  getSmtpSettingsSummary: async (): Promise<unknown> => await mockGetSmtpSettingsSummary(),
}));

vi.mock('@/server/email/smtp-env', () => ({
  resolveEnvSmtpConfig: (): unknown => mockResolveEnvSmtpConfig(),
}));

vi.mock('@/server/email/templates-repo', () => ({
  listEmailTemplates: async (): Promise<unknown[]> => await mockListEmailTemplates(),
}));

import type { EmailTemplate } from '@/server/db/schema/automations';
import { STARTER_EMAIL_TEMPLATES } from '@/server/db/seeds/email-templates';
import EmailsSettingsPage from '@/app/[locale]/settings/emails/page';
import { EmailTemplatesList } from '@/components/settings/email-templates-list';
import { EmailTemplateEditorModal } from '@/components/settings/email-template-editor-modal';
import { EmailTemplatePreviewModal } from '@/components/settings/email-template-preview-modal';

function mustAt<T>(items: readonly T[], idx: number): T {
  const item = items.at(idx);
  if (item === undefined) {
    throw new Error(`Missing item at index ${String(idx)}`);
  }
  return item;
}

const seededTemplates: EmailTemplate[] = STARTER_EMAIL_TEMPLATES.map((seed, idx) => ({
  id: seed.id,
  slug: seed.slug,
  name: seed.name,
  category: seed.category,
  description: seed.description,
  subjectEn: seed.subjectEn,
  subjectDe: seed.subjectDe,
  bodyEn: seed.bodyEn,
  bodyDe: seed.bodyDe,
  includeHtmlPart: seed.includeHtmlPart,
  version: idx === 0 ? 2 : 1,
  isSystem: seed.isSystem,
  isActive: seed.isActive,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
}));

const firstSeeded = mustAt(seededTemplates, 0);
const marketingSeeded = mustAt(seededTemplates, 5);

const archivedTemplate: EmailTemplate = {
  ...firstSeeded,
  id: '01920000-0000-7000-8000-000000000699',
  slug: 'archived-old-promo',
  name: 'Archived Old Promo',
  category: 'marketing',
  isSystem: false,
  isActive: false,
  version: 4,
};

describe('TASK-0102: Email Templates Manager UI & Preview Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({
      user: { id: 'owner-1', role: 'owner', email: 'owner@example.com' },
    });
    mockGetSmtpSettingsSummary.mockResolvedValue({
      isConfigured: false,
      isEnabled: false,
      host: '',
      port: 587,
      securityMode: 'starttls',
      username: null,
      hasPassword: false,
      fromName: null,
      fromEmail: '',
      replyToEmail: null,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      updatedAt: null,
    });
    mockResolveEnvSmtpConfig.mockReturnValue({
      source: 'env',
      host: '127.0.0.1',
      port: 1025,
      securityMode: 'none',
      fromEmail: 'noreply@example.com',
    });
    mockListEmailTemplates.mockResolvedValue(seededTemplates);
  });

  it('AC-1, AC-6: EmailsSettingsPage renders all 6 seeded templates alongside SMTP settings in EN and DE', async () => {
    const elEn = await EmailsSettingsPage({ params: Promise.resolve({ locale: 'en' }) });
    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(elEn);

    expect(htmlEn).toContain('data-testid="smtp-settings-card"');
    expect(htmlEn).toContain('data-testid="email-templates-section"');
    for (const seed of STARTER_EMAIL_TEMPLATES) {
      expect(htmlEn).toContain(`data-testid="email-template-row-${seed.slug}"`);
    }
    expect(htmlEn).toContain('v2');
    expect(htmlEn).toContain('Transactional');
    expect(htmlEn).toContain('Marketing');

    const elDe = await EmailsSettingsPage({ params: Promise.resolve({ locale: 'de' }) });
    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(elDe);
    expect(htmlDe).toContain('E-Mail-Vorlagen');
    expect(htmlDe).toContain('Transaktional');
    expect(htmlDe).toContain('Neue Vorlage');
  });

  it('AC-1, AC-4, AC-6: EmailTemplatesList renders active/archived states, empty state, and archive dialog in EN and DE', () => {
    currentLocale = 'en';
    const htmlList = renderToStaticMarkup(
      <EmailTemplatesList
        initialTemplates={[...seededTemplates, archivedTemplate]}
        locale="en"
        initialTemplateToArchive={firstSeeded}
      />,
    );
    expect(htmlList).toContain('data-testid="email-templates-table-wrapper"');
    expect(htmlList).toContain('data-testid="email-template-row-archived-old-promo"');
    expect(htmlList).toContain('data-testid="email-template-mobile-status-archived-old-promo"');
    expect(htmlList).toContain('data-testid="restore-email-template-archived-old-promo"');
    expect(htmlList).toContain('data-testid="email-template-archive-dialog"');
    expect(htmlList).toContain('Archive Email Template?');

    const htmlEmpty = renderToStaticMarkup(
      <EmailTemplatesList
        initialTemplates={seededTemplates}
        locale="en"
        initialSearchQuery="definitely-nonexistent-query"
      />,
    );
    expect(htmlEmpty).toContain('data-testid="email-templates-empty-state"');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <EmailTemplatesList
        initialTemplates={[archivedTemplate]}
        locale="de"
        initialTemplateToArchive={archivedTemplate}
      />,
    );
    expect(htmlDe).toContain('E-Mail-Vorlage archivieren?');
    expect(htmlDe).toContain('Wiederherstellen');
    expect(htmlDe).toContain('data-testid="email-template-mobile-status-archived-old-promo"');
    expect(htmlDe).toContain('Archiviert');
  });

  it('AC-2, AC-3, AC-6: EmailTemplateEditorModal renders marketing consent banner, grouped tokens, unknown-token warning, and validation errors in EN and DE', () => {
    const marketingWithUnknown: EmailTemplate = {
      ...marketingSeeded,
      subjectEn: 'Promo for {{client.name}} {{foo.bar}}',
      bodyEn: 'Check {{shoot.date}} and {{project.stage}} with {{__proto__}}',
    };

    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(
      <EmailTemplateEditorModal
        template={marketingWithUnknown}
        isOpen={true}
        initialErrors={{
          name: 'Template name is required.',
          slug: 'Slug is required.',
          subjectEn: 'English subject is required.',
          bodyEn: 'English body is required.',
        }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
        onPreviewUnsaved={vi.fn()}
      />,
    );

    expect(htmlEn).toContain('data-testid="email-template-editor-modal"');
    expect(htmlEn).toContain('data-testid="email-template-marketing-consent-banner"');
    expect(htmlEn).toContain('GDPR Art. 6(1)(a)');
    expect(htmlEn).toContain('data-testid="email-template-unknown-tokens-warning"');
    expect(htmlEn).toContain('{{foo.bar}}');
    expect(htmlEn).toContain('{{__proto__}}');
    expect(htmlEn).toContain('data-testid="insert-token-client.name"');
    expect(htmlEn).toContain('data-testid="insert-token-shoot.date"');
    expect(htmlEn).toContain('data-testid="insert-token-project.stage"');
    expect(htmlEn).toContain('data-testid="email-editor-error-summary"');
    expect(htmlEn).toContain('data-testid="email-editor-tab-en-error-dot"');
    expect(htmlEn).toContain('aria-invalid="true"');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <EmailTemplateEditorModal
        template={marketingWithUnknown}
        isOpen={true}
        initialTab="de"
        initialErrors={{
          subjectDe: 'Deutscher Betreff ist erforderlich.',
          bodyDe: 'Deutscher Nachrichtentext ist erforderlich.',
        }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );

    expect(htmlDe).toContain('DSGVO Art. 6 Abs. 1 lit. a');
    expect(htmlDe).toContain('Unbekannte oder unzulässige Platzhalter erkannt');
    expect(htmlDe).toContain('data-testid="email-editor-tab-de-error-dot"');
    expect(htmlDe).toContain('data-testid="email-template-subject-de-input"');
    expect(htmlDe).toContain('data-testid="email-template-body-de-textarea"');

    currentLocale = 'en';
    const htmlCreate = renderToStaticMarkup(
      <EmailTemplateEditorModal
        template={null}
        isOpen={true}
        initialErrors={{ description: 'Description too long.', form: 'Server error' }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlCreate).toContain('New Email Template');
    expect(htmlCreate).toContain('Server error');
    expect(htmlCreate).toContain('Description too long.');
    expect(htmlCreate).not.toContain('data-testid="email-editor-preview-btn"');
  });

  it('AC-5, AC-6: EmailTemplatePreviewModal renders Emma & Liam without &amp; in text/subject and tracking-free HTML inside sandbox="" iframe', () => {
    const templateForPreview: EmailTemplate = {
      ...marketingSeeded,
      subjectEn: 'Hello {{client.name}}',
      subjectDe: 'Hallo {{client.name}}',
      bodyEn: 'Dear {{client.name}},\n\nWelcome to **bold** photography {{unknown.tok}}!',
      bodyDe: 'Liebe {{client.name}},\n\nWillkommen zu **fett** Fotografie!',
      includeHtmlPart: true,
    };

    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(
      <EmailTemplatePreviewModal
        template={templateForPreview}
        isOpen={true}
        initialPreviewLocale="en"
        onClose={vi.fn()}
      />,
    );

    expect(htmlEn).toContain('data-testid="email-template-preview-modal"');
    expect(htmlEn).toContain('data-testid="email-preview-subject"');
    expect(htmlEn).toContain('Hello Emma &amp; Liam');
    expect(htmlEn).toMatch(/<pre[^>]*data-testid="email-preview-text"[^>]*>Dear Emma &amp; Liam/);
    expect(htmlEn).toContain('sandbox=""');
    expect(htmlEn).toContain('data-testid="email-preview-html-iframe"');
    expect(htmlEn).toContain('&lt;strong&gt;bold&lt;/strong&gt;');
    expect(htmlEn).toContain('data-testid="email-preview-marketing-note"');
    expect(htmlEn).toContain('data-testid="email-preview-unmapped-warning"');
    expect(htmlEn).toContain('{{unknown.tok}}');
    expect(htmlEn).not.toContain('&lt;img');
    expect(htmlEn).not.toContain('&lt;script');

    currentLocale = 'de';
    const plainOnlyTemplate: EmailTemplate = {
      ...templateForPreview,
      includeHtmlPart: false,
    };
    const htmlDePlainOnly = renderToStaticMarkup(
      <EmailTemplatePreviewModal
        template={plainOnlyTemplate}
        isOpen={true}
        initialPreviewLocale="de"
        onClose={vi.fn()}
      />,
    );

    expect(htmlDePlainOnly).toContain('Hallo Emma &amp; Liam');
    expect(htmlDePlainOnly).toContain('data-testid="email-preview-plain-only-notice"');
    expect(htmlDePlainOnly).not.toContain('data-testid="email-preview-html-iframe"');
  });
});
