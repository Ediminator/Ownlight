import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockRefresh = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/settings/emails',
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/settings/emails',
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

import type { SmtpSettingsSummary } from '@/server/email/smtp-config';
import { SettingsNav } from '@/components/settings/settings-nav';
import SettingsPage from '@/app/[locale]/settings/page';
import EmailsSettingsPage, { generateMetadata } from '@/app/[locale]/settings/emails/page';
import { SmtpSettingsCard } from '@/components/settings/smtp-settings-card';
import { SendTestEmailDialog } from '@/components/settings/send-test-email-dialog';
import type { EnvSmtpFallbackSummary } from '@/components/settings/smtp-settings-helpers';

const envFallback: EnvSmtpFallbackSummary = {
  host: '127.0.0.1',
  port: 1025,
  securityMode: 'none',
  fromEmail: 'noreply@example.com',
};

const unconfiguredSummary: SmtpSettingsSummary = {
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
};

const configuredDbSummary: SmtpSettingsSummary = {
  isConfigured: true,
  isEnabled: true,
  host: 'smtp.example.org',
  port: 465,
  securityMode: 'tls',
  username: 'studio-smtp',
  hasPassword: true,
  fromName: 'Ownlight Studio',
  fromEmail: 'studio@example.org',
  replyToEmail: 'reply@example.org',
  lastTestedAt: new Date('2026-10-15T14:30:00Z'),
  lastTestStatus: 'failure',
  lastTestError: 'Connection refused <script>alert(1)</script>',
  updatedAt: new Date('2026-10-15T14:30:00Z'),
};

describe('TASK-0101: Studio Settings Emails & SMTP UI Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({
      user: { id: 'owner-1', role: 'owner', email: 'owner@example.com' },
    });
    mockGetSmtpSettingsSummary.mockResolvedValue(configuredDbSummary);
    mockListEmailTemplates.mockResolvedValue([]);
    mockResolveEnvSmtpConfig.mockReturnValue({
      source: 'env',
      host: '127.0.0.1',
      port: 1025,
      securityMode: 'none',
      user: 'secret-env-user',
      pass: 'super-secret-env-password-never-leak',
      fromEmail: 'noreply@example.com',
    });
  });

  describe('Route, Navigation, and Auth Redirect (AC-1, AC-5, AC-6)', () => {
    it('AC-1, AC-6: SettingsNav and SettingsPage include /settings/emails in EN and DE', () => {
      currentLocale = 'en';
      const navEn = renderToStaticMarkup(<SettingsNav />);
      expect(navEn).toContain('href="/settings/emails"');
      expect(navEn).toContain('data-testid="settings-nav-emails"');
      expect(navEn).toContain('Emails');

      const settingsEn = renderToStaticMarkup(<SettingsPage />);
      expect(settingsEn).toContain('data-testid="settings-card-emails"');
      expect(settingsEn).toContain('href="/settings/emails"');

      currentLocale = 'de';
      const navDe = renderToStaticMarkup(<SettingsNav />);
      expect(navDe).toContain('E-Mails');

      const settingsDe = renderToStaticMarkup(<SettingsPage />);
      expect(settingsDe).toContain('E-Mail &amp; SMTP');
    });

    it('AC-5: EmailsSettingsPage redirects unauthenticated visitors to sign-in', async () => {
      mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));

      await expect(
        EmailsSettingsPage({ params: Promise.resolve({ locale: 'en' }) }),
      ).rejects.toThrow('REDIRECT:/en/sign-in?callbackUrl=/en/settings/emails');

      mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
      await expect(
        EmailsSettingsPage({ params: Promise.resolve({ locale: 'de' }) }),
      ).rejects.toThrow('REDIRECT:/de/sign-in?callbackUrl=/de/settings/emails');
    });

    it('AC-1, AC-6: EmailsSettingsPage renders SettingsNav, SmtpSettingsCard, and SendTestEmailDialog without leaking secrets', async () => {
      const elEn = await EmailsSettingsPage({ params: Promise.resolve({ locale: 'en' }) });
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(elEn);

      expect(htmlEn).toContain('data-testid="settings-nav"');
      expect(htmlEn).toContain('data-testid="settings-emails-view"');
      expect(htmlEn).toContain('data-testid="smtp-settings-card"');
      expect(htmlEn).toContain('data-testid="open-send-test-email-btn"');
      expect(htmlEn).not.toContain('super-secret-env-password-never-leak');
      expect(htmlEn).not.toContain('secret-env-user');
      expect(htmlEn).not.toContain('passwordEncrypted');

      const elDe = await EmailsSettingsPage({ params: Promise.resolve({ locale: 'de' }) });
      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(elDe);
      expect(htmlDe).toContain('data-testid="smtp-settings-card"');
      expect(htmlDe).toContain('Test-E-Mail senden');

      const metaEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(metaEn.title).toBe('Email & SMTP · Ownlight');

      const metaDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(metaDe.title).toBe('E-Mail & SMTP · Ownlight');

      const { getTranslations } = await import('next-intl/server');
      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n error'));
      const fallbackEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(fallbackEn.title).toBe('Email & SMTP · Ownlight');

      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n error'));
      const fallbackDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(fallbackDe.title).toBe('E-Mail & SMTP · Ownlight');
    });
  });

  describe('SmtpSettingsCard Static Render (AC-1, AC-2, AC-4, AC-6)', () => {
    it('AC-1: renders .env fallback banner and non-secret fallback configuration when DB SMTP is unconfigured', () => {
      currentLocale = 'en';
      const html = renderToStaticMarkup(
        <SmtpSettingsCard
          initialSummary={unconfiguredSummary}
          envFallback={envFallback}
          locale="en"
        />,
      );

      expect(html).toContain('data-testid="smtp-source-banner"');
      expect(html).toContain('Environment (.env) Fallback');
      expect(html).toContain('127.0.0.1');
      expect(html).toContain('1025');
      expect(html).toContain('noreply@example.com');
    });

    it('AC-1, AC-2, AC-4: renders DB Custom SMTP state, write-only password placeholder, escaped lastTestError, reset dialog, and SSRF banner', () => {
      currentLocale = 'en';
      const html = renderToStaticMarkup(
        <SmtpSettingsCard
          initialSummary={configuredDbSummary}
          envFallback={envFallback}
          locale="en"
          initialResetDialogOpen={true}
          initialServerError="Blocked host by SSRF guard"
          initialSuccessMessage="Saved"
          initialErrors={{
            host: 'Host required',
            port: 'Invalid port',
            fromEmail: 'Invalid from',
            replyToEmail: 'Invalid reply-to',
          }}
        />,
      );

      expect(html).toContain('DB Custom SMTP');
      expect(html).toContain('type="password"');
      expect(html).toContain('autoComplete="new-password"');
      expect(html).toContain('data-testid="smtp-password-stored-hint"');
      expect(html).toContain('data-testid="smtp-last-test-card"');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).toContain('data-testid="smtp-error-banner"');
      expect(html).toContain('Blocked host by SSRF guard');
      expect(html).toContain('data-testid="smtp-success-banner"');
      expect(html).toContain('data-testid="smtp-reset-confirm-dialog"');
      expect(html).toContain('aria-invalid="true"');
    });

    it('AC-6: renders SmtpSettingsCard in German without missing keys', () => {
      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(
        <SmtpSettingsCard
          initialSummary={configuredDbSummary}
          envFallback={envFallback}
          locale="de"
          initialResetDialogOpen={true}
        />,
      );

      expect(htmlDe).toContain('Benutzerdefiniertes SMTP (Datenbank)');
      expect(htmlDe).toContain('Auf .env-Fallback zurücksetzen');
      expect(htmlDe).toContain('Einstellungen speichern');
    });
  });

  describe('SendTestEmailDialog Static Render (AC-3, AC-6)', () => {
    it('AC-3, AC-6: renders SendTestEmailDialog open states and live-region feedback in EN and DE', () => {
      currentLocale = 'en';
      const htmlSuccess = renderToStaticMarkup(
        <SendTestEmailDialog
          defaultRecipientEmail="owner@example.com"
          locale="en"
          initialOpen={true}
          initialFeedback={{ kind: 'success', message: 'Test email sent to owner@example.com.' }}
        />,
      );
      expect(htmlSuccess).toContain('data-testid="send-test-email-dialog"');
      expect(htmlSuccess).toContain('data-testid="test-email-recipient-input"');
      expect(htmlSuccess).toContain('data-testid="send-test-email-feedback"');
      expect(htmlSuccess).toContain('Test email sent to owner@example.com.');

      currentLocale = 'de';
      const htmlErrorDe = renderToStaticMarkup(
        <SendTestEmailDialog
          defaultRecipientEmail="inhaber@example.com"
          locale="de"
          initialOpen={true}
          initialRecipientError="Bitte gültige E-Mail eingeben"
          initialFeedback={{ kind: 'error', message: 'Zu viele Test-E-Mails gesendet.' }}
        />,
      );
      expect(htmlErrorDe).toContain('Test-E-Mail senden');
      expect(htmlErrorDe).toContain('Empfänger-E-Mail-Adresse');
      expect(htmlErrorDe).toContain('Zu viele Test-E-Mails gesendet.');
      expect(htmlErrorDe).toContain('aria-invalid="true"');

      const htmlClosed = renderToStaticMarkup(
        <SendTestEmailDialog defaultRecipientEmail="owner@example.com" locale="en" />,
      );
      expect(htmlClosed).not.toContain('data-testid="send-test-email-dialog"');
    });
  });
});
