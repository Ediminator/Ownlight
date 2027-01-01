import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockPush = vi.fn();
const mockRefresh = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/portal/sample-token',
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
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

import type { PortalWorkspaceDto } from '@/components/portal/portal-shell-helpers';
import { PortalShell } from '@/components/portal/portal-shell';
import { PortalOverviewSection } from '@/components/portal/portal-overview-section';
import { PortalMessagesView } from '@/components/portal/portal-messages-view';
import {
  PortalMagicLinkConfirmCard,
  PortalMagicLinkRequestForm,
  PortalRateLimitView,
  PortalUnavailableView,
} from '@/components/portal/portal-magic-link-form';

const baseWorkspace: PortalWorkspaceDto = {
  accessMode: 'token',
  portalLinkId: '01920000-0000-7000-8000-000000000101',
  locale: 'en',
  branding: {
    studioName: 'Lichtwerk Studio',
    hasLogo: true,
    logoSha256: 'a'.repeat(64),
    accentHex: '#1D4ED8',
    accentFgHex: '#FFFFFF',
    darkAccentHex: '#60A5FA',
    darkAccentFgHex: '#09090B',
    welcomeText: 'Welcome to your personal wedding portal.',
  },
  project: {
    id: '01920000-0000-7000-8000-000000000201',
    clientId: '01920000-0000-7000-8000-000000000301',
    clientDisplayName: 'Clara & Jonas',
    title: 'Summer Estate Wedding',
    projectTypeKey: 'wedding',
    stageKey: 'booked',
    stageName: 'Booked',
    stageCategory: 'active',
    currency: 'EUR',
    priceMinor: 350000,
    primaryShootStartsAt: '2027-06-15T14:00:00.000Z',
    primaryShootTimezone: 'Europe/Berlin',
  },
  keyDates: {
    shoots: [
      {
        id: 's1',
        title: 'Ceremony & Portraits',
        startsAt: '2027-06-15T14:00:00.000Z',
        endsAt: '2027-06-15T18:00:00.000Z',
        timezone: 'Europe/Berlin',
        locations: [
          {
            id: 'l1',
            shootId: 's1',
            name: 'Orangerie',
            addressLine1: 'Schlossallee 12',
            addressLine2: null,
            postalCode: '80638',
            city: 'Munich',
            countryCode: 'DE',
          },
        ],
      },
    ],
    appointments: [
      {
        id: 'a1',
        title: 'Planning Call',
        startsAt: '2027-05-10T16:00:00.000Z',
        endsAt: '2027-05-10T16:30:00.000Z',
        timezone: 'America/New_York',
        locationType: 'video',
        locationDetails: null,
        meetUrl: 'https://meet.example.com/planning',
      },
    ],
  },
  proposals: [
    {
      id: 'p1',
      title: 'Wedding Collection',
      status: 'sent',
      totalMinor: 350000,
      currency: 'EUR',
      validUntil: '2099-01-01T00:00:00.000Z',
    },
  ],
  contracts: [
    {
      id: 'c1',
      contractNumber: 'CTR-2027-001',
      title: 'Wedding Agreement',
      status: 'sent',
      validUntil: '2099-01-01T00:00:00.000Z',
    },
  ],
  questionnaires: [
    {
      id: 'q1',
      title: 'Day-Of Timeline',
      status: 'sent',
      dueAt: '2099-01-01T00:00:00.000Z',
    },
  ],
  messages: [
    {
      id: 'm1',
      projectId: '01920000-0000-7000-8000-000000000201',
      clientId: '01920000-0000-7000-8000-000000000301',
      authorRole: 'owner',
      contactId: null,
      body: 'Looking forward to working together!',
      readByOwnerAt: '2027-05-01T09:00:00.000Z',
      readByClientAt: null,
      createdAt: '2027-05-01T09:00:00.000Z',
    },
    {
      id: 'm2',
      projectId: '01920000-0000-7000-8000-000000000201',
      clientId: '01920000-0000-7000-8000-000000000301',
      authorRole: 'client',
      contactId: null,
      body: 'Safe test <script>alert("xss")</script>',
      readByOwnerAt: null,
      readByClientAt: '2027-05-01T09:05:00.000Z',
      createdAt: '2027-05-01T09:05:00.000Z',
    },
  ],
  unreadOwnerMessagesCount: 1,
  extensions: [
    { id: 'gallery', hasContent: false, labelKey: 'tabs.gallery' },
    { id: 'invoices', hasContent: true, badgeCount: 2, labelKey: 'tabs.invoices' },
  ],
};

describe('TASK-0113: Portal Shell, Overview, Messages, and Magic-Link UI Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
  });

  it('AC-1 & AC-5: renders PortalShell in EN and DE with logo, scoped --portal-accent, zero empty Coming Soon tabs, and Sign Out strictly in session mode', () => {
    currentLocale = 'en';
    const tokenHtmlEn = renderToStaticMarkup(
      <PortalShell workspace={baseWorkspace} portalToken="tok-en-123" />,
    );
    expect(tokenHtmlEn).toContain('data-testid="portal-shell"');
    expect(tokenHtmlEn).toContain('/api/public/branding/logo?v=');
    expect(tokenHtmlEn).toContain('--portal-accent:#1D4ED8');
    expect(tokenHtmlEn).toContain('Lichtwerk Studio');
    expect(tokenHtmlEn).toContain('Summer Estate Wedding');
    expect(tokenHtmlEn).toContain('data-testid="portal-tab-overview"');
    expect(tokenHtmlEn).toContain('data-testid="portal-tab-messages"');
    expect(tokenHtmlEn).toContain('data-testid="portal-tab-invoices"');
    expect(tokenHtmlEn).not.toContain('data-testid="portal-tab-gallery"');
    expect(tokenHtmlEn).not.toContain('Coming Soon');
    expect(tokenHtmlEn).not.toContain('data-testid="portal-sign-out-btn"');
    expect(tokenHtmlEn).toContain('href="/de/portal/tok-en-123"');
    // I1-U01: focusable tabpanel must include visible focus-visible ring replacement
    expect(tokenHtmlEn).toContain('focus-visible:ring-2');
    expect(tokenHtmlEn).toContain('focus-visible:ring-ring');

    currentLocale = 'de';
    const sessionHtmlDe = renderToStaticMarkup(
      <PortalShell
        workspace={{
          ...baseWorkspace,
          accessMode: 'session',
          locale: 'de',
          branding: { ...baseWorkspace.branding, hasLogo: false, logoSha256: null },
        }}
        initialTab="messages"
      />,
    );
    expect(sessionHtmlDe).toContain('data-testid="portal-sign-out-btn"');
    expect(sessionHtmlDe).toContain('data-testid="portal-studio-emblem"');
    expect(sessionHtmlDe).toContain('href="/en/portal/session"');
    expect(sessionHtmlDe).toContain('data-testid="portal-messages-view"');

    // Extension tab + document tab hooks
    currentLocale = 'en';
    const extensionTabHtml = renderToStaticMarkup(
      <PortalShell
        workspace={{
          ...baseWorkspace,
          extensions: [
            { id: 'gallery', hasContent: true, badgeCount: 3, labelKey: 'tabs.gallery' },
          ],
        }}
        initialTab="gallery"
        enableDocumentTabs
      />,
    );
    expect(extensionTabHtml).toContain('data-testid="portal-tab-proposals"');
    expect(extensionTabHtml).toContain('data-testid="portal-extension-panel-gallery"');

    const invoicesExtHtml = renderToStaticMarkup(
      <PortalShell
        workspace={baseWorkspace}
        initialTab="invoices"
        renderExtensionTab={(tab) => <div data-testid={`custom-${tab}`}>Custom Invoices</div>}
      />,
    );
    expect(invoicesExtHtml).toContain('data-testid="custom-invoices"');
  });

  it('AC-1 & AC-5: renders PortalOverviewSection with welcome copy, next-step cues, shoot.timezone dates, and conditional extension cards', () => {
    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <PortalOverviewSection workspace={{ ...baseWorkspace, locale: 'de' }} />,
    );
    expect(htmlDe).toContain('data-testid="portal-overview-welcome"');
    expect(htmlDe).toContain('Welcome to your personal wedding portal.');
    expect(htmlDe).toContain('data-testid="portal-overview-next-steps"');
    expect(htmlDe).toContain('Wedding Collection');
    expect(htmlDe).toContain('Wedding Agreement');
    expect(htmlDe).toContain('Day-Of Timeline');
    expect(htmlDe).toContain('data-testid="portal-overview-key-dates"');
    expect(htmlDe).toContain('Europe/Berlin');
    expect(htmlDe).toContain('16:00');
    expect(htmlDe).toContain('America/New_York');
    expect(htmlDe).toContain('data-testid="portal-overview-extensions"');
    expect(htmlDe).toContain('data-testid="portal-extension-card-invoices"');
    expect(htmlDe).not.toContain('data-testid="portal-extension-card-gallery"');

    // Empty overview fallback state (no welcomeText, no cues, no keyDates, gallery extension)
    currentLocale = 'en';
    const emptyOverviewHtml = renderToStaticMarkup(
      <PortalOverviewSection
        workspace={{
          ...baseWorkspace,
          branding: { ...baseWorkspace.branding, welcomeText: null },
          proposals: [],
          contracts: [],
          questionnaires: [],
          unreadOwnerMessagesCount: 0,
          keyDates: { shoots: [], appointments: [] },
          extensions: [{ id: 'gallery', hasContent: true, labelKey: 'tabs.gallery' }],
        }}
        onSelectTab={vi.fn()}
      />,
    );
    expect(emptyOverviewHtml).toContain('data-testid="portal-next-steps-empty"');
    expect(emptyOverviewHtml).toContain('data-testid="portal-key-dates-empty"');
    expect(emptyOverviewHtml).toContain('data-testid="portal-extension-card-gallery"');
    expect(emptyOverviewHtml).toContain('data-testid="portal-extension-open-gallery"');
  });

  it('AC-2 & AC-5: renders PortalMessagesView with HTML-escaped plain text, character counter, off-screen honeypot, and rate-limit alert', () => {
    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(
      <PortalMessagesView
        accessMode="token"
        portalToken="tok-en-123"
        locale="en"
        timeZone="Europe/Berlin"
        initialMessages={baseWorkspace.messages}
        initialErrorMessage="Too many messages sent."
      />,
    );
    expect(htmlEn).toContain('data-testid="portal-messages-view"');
    expect(htmlEn).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(htmlEn).not.toContain('<script>alert("xss")</script>');
    expect(htmlEn).toContain('data-testid="portal-client-message-honeypot"');
    expect(htmlEn).toContain('aria-hidden="true"');
    expect(htmlEn).toContain('tabindex="-1"');
    expect(htmlEn).toContain('data-testid="portal-client-message-error"');
    expect(htmlEn).toContain('0 / 4,000');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <PortalMessagesView
        accessMode="session"
        locale="de"
        timeZone="Europe/Berlin"
        initialMessages={[]}
        initialDraftBody={'a'.repeat(4001)}
        initialStatusMessage="Sent"
      />,
    );
    expect(htmlDe).toContain('data-testid="portal-client-messages-empty"');
    expect(htmlDe).toContain('data-testid="portal-client-message-status"');
    expect(htmlDe).toContain('4.001 / 4.000');
    // I1-U03: German validation error formats 4.000 consistently with counter
    expect(htmlDe).toContain('Die Nachricht darf maximal 4.000 Zeichen lang sein.');
    // I1-U02: error and status banners render after textarea inside form, adjacent to counter
    expect(htmlDe.indexOf('data-testid="portal-client-message-error"')).toBeGreaterThan(
      htmlDe.indexOf('data-testid="portal-client-message-input"'),
    );
    expect(htmlDe.indexOf('data-testid="portal-client-message-error"')).toBeLessThan(
      htmlDe.indexOf('data-testid="portal-client-message-counter"'),
    );
  });

  it('AC-3, AC-4 & AC-5: renders PortalMagicLinkRequestForm, PortalMagicLinkConfirmCard, and PortalUnavailableView in EN and DE without PII leaks', () => {
    currentLocale = 'en';
    const requestHtml = renderToStaticMarkup(
      <PortalMagicLinkRequestForm
        locale="en"
        branding={baseWorkspace.branding}
        initialServerError="Too many requests."
      />,
    );
    expect(requestHtml).toContain('data-testid="portal-magic-link-form"');
    expect(requestHtml).toContain('data-testid="portal-magic-link-email-input"');
    expect(requestHtml).toContain('data-testid="portal-magic-link-server-error"');

    const confirmedHtml = renderToStaticMarkup(
      <PortalMagicLinkRequestForm
        locale="de"
        branding={{ ...baseWorkspace.branding, hasLogo: false, logoSha256: null }}
        initialSubmitted
      />,
    );
    expect(confirmedHtml).toContain('data-testid="portal-magic-link-confirmation"');

    const sampleMagicRef = 'sample-ref';
    currentLocale = 'de';
    const confirmCardHtml = renderToStaticMarkup(
      <PortalMagicLinkConfirmCard
        locale="de"
        token={sampleMagicRef}
        status="valid"
        branding={baseWorkspace.branding}
        initialServerError="Link expired"
      />,
    );
    expect(confirmCardHtml).toContain('data-testid="portal-magic-link-continue-btn"');
    expect(confirmCardHtml).toContain('data-testid="portal-magic-link-confirm-error"');

    for (const badStatus of ['consumed', 'expired', 'revoked', 'invalid'] as const) {
      const invalidCardHtml = renderToStaticMarkup(
        <PortalMagicLinkConfirmCard
          locale="en"
          token={sampleMagicRef}
          status={badStatus}
          branding={baseWorkspace.branding}
        />,
      );
      expect(invalidCardHtml).toContain('data-testid="portal-magic-link-invalid"');
      expect(invalidCardHtml).toContain('href="/en/portal/access"');
    }

    const unavailableRevokedHtml = renderToStaticMarkup(
      <PortalUnavailableView
        locale="de"
        reason="revoked"
        branding={baseWorkspace.branding}
        showMagicLinkRecovery
      />,
    );
    expect(unavailableRevokedHtml).toContain('data-testid="portal-unavailable"');
    expect(unavailableRevokedHtml).toContain('href="/de/portal/access"');
    expect(unavailableRevokedHtml).not.toContain('Summer Estate Wedding');
    expect(unavailableRevokedHtml).not.toContain('Clara &amp; Jonas');

    const unavailableExpiredHtml = renderToStaticMarkup(
      <PortalUnavailableView
        locale="en"
        reason="expired"
        branding={{ ...baseWorkspace.branding, hasLogo: false, logoSha256: null }}
        showMagicLinkRecovery={false}
      />,
    );
    expect(unavailableExpiredHtml).toContain('data-reason="expired"');
    expect(unavailableExpiredHtml).not.toContain('data-testid="portal-unavailable-access-link"');

    const rateLimitHtml = renderToStaticMarkup(<PortalRateLimitView kind="rate_limit" />);
    expect(rateLimitHtml).toContain('data-testid="portal-rate-limit-exceeded"');

    const serviceUnavailableHtml = renderToStaticMarkup(
      <PortalRateLimitView kind="service_unavailable" />,
    );
    expect(serviceUnavailableHtml).toContain('data-testid="portal-service-unavailable"');
  });
});
