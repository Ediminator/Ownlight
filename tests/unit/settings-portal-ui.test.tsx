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
  usePathname: () => '/en/settings/portal',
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
  usePathname: () => '/settings/portal',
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

const mockGetPortalBrandingSettings = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/portal/branding-service', () => ({
  getPortalBrandingSettings: async (): Promise<unknown> => await mockGetPortalBrandingSettings(),
}));

import type { PortalBrandingSettings } from '@/server/portal/branding-service';
import { SettingsNav } from '@/components/settings/settings-nav';
import SettingsPage from '@/app/[locale]/settings/page';
import PortalSettingsPage, { generateMetadata } from '@/app/[locale]/settings/portal/page';
import { PortalBrandingCard } from '@/components/settings/portal-branding-card';
import { PortalAccessDefaultsCard } from '@/components/settings/portal-access-defaults-card';

const defaultBranding: PortalBrandingSettings = {
  id: '018f0000-0000-7000-8000-000000000001',
  studioName: 'Ownlight Photo Studio',
  hasLogo: false,
  logoStorageKey: null,
  logoSha256: null,
  logoMimeType: null,
  logoByteSize: null,
  brandAccentHex: null,
  accentFgHex: null,
  darkAccentHex: null,
  darkAccentFgHex: null,
  welcomeEn: null,
  welcomeDe: null,
  magicLinkEnabledDefault: true,
  defaultExpiryDays: null,
  updatedAt: new Date('2026-11-01T10:00:00Z'),
};

const configuredBranding: PortalBrandingSettings = {
  ...defaultBranding,
  hasLogo: true,
  logoStorageKey: 'branding/studio-logo-018f.png',
  logoSha256: 'b'.repeat(64),
  logoMimeType: 'image/png',
  logoByteSize: 20_480,
  brandAccentHex: '#1D4ED8',
  accentFgHex: '#FFFFFF',
  darkAccentHex: '#60A5FA',
  darkAccentFgHex: '#09090B',
  welcomeEn: 'Welcome to your client portal.',
  welcomeDe: 'Willkommen in Ihrem Kundenportal.',
  magicLinkEnabledDefault: false,
  defaultExpiryDays: 90,
};

describe('TASK-0111: Studio Settings Portal Branding UI Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({
      user: { id: 'owner-1', role: 'owner', email: 'owner@example.com' },
    });
    mockGetPortalBrandingSettings.mockResolvedValue(configuredBranding);
  });

  describe('Route, SettingsNav, /settings Grid, and Auth Redirect (AC-1, AC-5, AC-6)', () => {
    it('AC-1, AC-6: SettingsNav and SettingsPage include /settings/portal in EN and DE', () => {
      currentLocale = 'en';
      const navEn = renderToStaticMarkup(<SettingsNav />);
      expect(navEn).toContain('href="/settings/portal"');
      expect(navEn).toContain('data-testid="settings-nav-portal"');
      expect(navEn).toContain('Portal');

      const settingsEn = renderToStaticMarkup(<SettingsPage />);
      expect(settingsEn).toContain('data-testid="settings-card-portal"');
      expect(settingsEn).toContain('href="/settings/portal"');

      currentLocale = 'de';
      const navDe = renderToStaticMarkup(<SettingsNav />);
      expect(navDe).toContain('data-testid="settings-nav-portal"');

      const settingsDe = renderToStaticMarkup(<SettingsPage />);
      expect(settingsDe).toContain('Kundenportal');
      expect(settingsDe).toContain('data-testid="settings-card-portal"');
    });

    it('AC-5: PortalSettingsPage redirects unauthenticated visitors to sign-in', async () => {
      mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
      await expect(
        PortalSettingsPage({ params: Promise.resolve({ locale: 'en' }) }),
      ).rejects.toThrow('REDIRECT:/en/sign-in?callbackUrl=/en/settings/portal');

      mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
      await expect(
        PortalSettingsPage({ params: Promise.resolve({ locale: 'de' }) }),
      ).rejects.toThrow('REDIRECT:/de/sign-in?callbackUrl=/de/settings/portal');
    });

    it('AC-1, AC-6: PortalSettingsPage renders SettingsNav, PortalBrandingCard, and PortalAccessDefaultsCard in EN and DE', async () => {
      const elEn = await PortalSettingsPage({ params: Promise.resolve({ locale: 'en' }) });
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(elEn);

      expect(htmlEn).toContain('data-testid="settings-nav"');
      expect(htmlEn).toContain('data-testid="settings-portal-view"');
      expect(htmlEn).toContain('data-testid="portal-branding-card"');
      expect(htmlEn).toContain('data-testid="portal-access-defaults-card"');
      expect(htmlEn).not.toContain('branding/studio-logo-018f.png');

      const elDe = await PortalSettingsPage({ params: Promise.resolve({ locale: 'de' }) });
      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(elDe);
      expect(htmlDe).toContain('data-testid="portal-branding-card"');
      expect(htmlDe).toContain('data-testid="portal-access-defaults-card"');

      const metaEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(metaEn.title).toBe('Client Portal · Ownlight');

      const metaDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(metaDe.title).toBe('Kundenportal · Ownlight');

      const { getTranslations } = await import('next-intl/server');
      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n error'));
      const fallbackEn = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      expect(fallbackEn.title).toBe('Client Portal · Ownlight');

      vi.mocked(getTranslations).mockRejectedValueOnce(new Error('i18n error'));
      const fallbackDe = await generateMetadata({ params: Promise.resolve({ locale: 'de' }) });
      expect(fallbackDe.title).toBe('Kundenportal · Ownlight');
    });
  });

  describe('PortalBrandingCard Static Render (AC-1, AC-2, AC-3, AC-6)', () => {
    it('AC-1, AC-2: renders unconfigured default state and configured raster logo + WCAG AA preview', () => {
      currentLocale = 'en';
      const unconfiguredHtml = renderToStaticMarkup(
        <PortalBrandingCard initialSettings={defaultBranding} locale="en" />,
      );
      expect(unconfiguredHtml).toContain('data-testid="portal-logo-placeholder"');
      expect(unconfiguredHtml).not.toContain('data-testid="portal-logo-remove-btn"');
      expect(unconfiguredHtml).toContain('Studio default theme');
      expect(unconfiguredHtml).toContain('accept="image/png,image/jpeg,image/webp"');

      const configuredHtml = renderToStaticMarkup(
        <PortalBrandingCard initialSettings={configuredBranding} locale="en" />,
      );
      expect(configuredHtml).toContain('data-testid="portal-logo-preview-img"');
      expect(configuredHtml).toContain(
        `/api/public/branding/logo?v=${configuredBranding.logoSha256 ?? ''}`,
      );
      expect(configuredHtml).toContain('data-testid="portal-logo-remove-btn"');
      expect(configuredHtml).toContain('WCAG AA');
      expect(configuredHtml).toContain('Welcome to your client portal.');
      expect(configuredHtml).toContain('Willkommen in Ihrem Kundenportal.');
      expect(configuredHtml).toContain('data-testid="portal-preview-light"');
      expect(configuredHtml).toContain('data-testid="portal-preview-dark"');
    });

    it('AC-3, AC-6: renders localized logo error, inline field errors, server error banner, and success banner in EN and DE', () => {
      currentLocale = 'en';
      const errorHtml = renderToStaticMarkup(
        <PortalBrandingCard
          initialSettings={configuredBranding}
          locale="en"
          initialLogoError="SVG logos are not allowed."
          initialServerError="Failed to save branding."
          initialSuccessMessage="Saved."
          initialErrors={{
            brandAccentHex: 'Low contrast color',
            welcomeEn: 'Too long EN',
            welcomeDe: 'Too long DE',
          }}
        />,
      );
      expect(errorHtml).toContain('data-testid="portal-logo-error"');
      expect(errorHtml).toContain('SVG logos are not allowed.');
      expect(errorHtml).toContain('data-testid="portal-branding-error-banner"');
      expect(errorHtml).toContain('data-testid="portal-branding-success-banner"');
      expect(errorHtml).toContain('aria-invalid="true"');
      expect(errorHtml).toContain('id="portal-accent-hex-error"');
      expect(errorHtml).toContain('id="portal-welcome-en-error"');
      expect(errorHtml).toContain('id="portal-welcome-de-error"');

      currentLocale = 'de';
      const deHtml = renderToStaticMarkup(
        <PortalBrandingCard initialSettings={configuredBranding} locale="de" />,
      );
      expect(deHtml).toContain('Logo entfernen');
      expect(deHtml).toContain('Branding speichern');

      const failContrastHtml = renderToStaticMarkup(
        <PortalBrandingCard
          initialSettings={{
            ...configuredBranding,
            studioName: '',
            brandAccentHex: '#777777',
            welcomeEn: 'a'.repeat(501),
            welcomeDe: 'b'.repeat(501),
          }}
          locale="de"
        />,
      );
      expect(failContrastHtml).toContain('Kontrast zu gering');

      currentLocale = 'en';
      const invalidHexHtml = renderToStaticMarkup(
        <PortalBrandingCard
          initialSettings={{
            ...defaultBranding,
            brandAccentHex: 'invalid',
          }}
          locale="en"
        />,
      );
      expect(invalidHexHtml).toContain('Invalid #RRGGBB hex');
    });
  });

  describe('PortalAccessDefaultsCard Static Render (AC-1, AC-4, AC-6)', () => {
    it('AC-1, AC-4, AC-6: renders checkbox, expiry input, error/success states in EN and DE', () => {
      currentLocale = 'en';
      const htmlEn = renderToStaticMarkup(
        <PortalAccessDefaultsCard
          initialSettings={configuredBranding}
          locale="en"
          initialServerError="Access save failed"
          initialSuccessMessage="Access defaults saved"
          initialErrors={{ defaultExpiryDays: 'Enter 1 to 365 days' }}
        />,
      );
      expect(htmlEn).toContain('data-testid="portal-magic-link-label"');
      expect(htmlEn).toContain('min-h-[44px]');
      expect(htmlEn).toContain('data-testid="portal-magic-link-checkbox"');
      expect(htmlEn).toContain('data-testid="portal-expiry-days-input"');
      expect(htmlEn).toContain('value="90"');
      expect(htmlEn).toContain('data-testid="portal-access-error-banner"');
      expect(htmlEn).toContain('data-testid="portal-access-success-banner"');
      expect(htmlEn).toContain('id="portal-expiry-days-error"');
      expect(htmlEn).toContain('aria-invalid="true"');

      currentLocale = 'de';
      const htmlDe = renderToStaticMarkup(
        <PortalAccessDefaultsCard initialSettings={defaultBranding} locale="de" />,
      );
      expect(htmlDe).toContain('checked=""');
      expect(htmlDe).toContain('Standardwerte speichern');
    });
  });
});
