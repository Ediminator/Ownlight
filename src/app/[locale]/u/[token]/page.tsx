import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { resolveClientIp } from '@/server/http/client-ip';
import { consumeUnsubscribeRateLimit } from '@/server/auth/rate-limiter';
import {
  getPublicPortalBranding,
  type PublicPortalBranding,
} from '@/server/portal/branding-service';
import { getUnsubscribeConfirmationInfo } from '@/server/portal/unsubscribe';
import { PortalRateLimitView } from '@/components/portal/portal-magic-link-form';
import { UnsubscribeConfirmCard } from '@/components/portal/unsubscribe-confirm-card';

export const dynamic = 'force-dynamic';

interface UnsubscribePageProps {
  params: Promise<{ locale: string; token: string }>;
}

const FALLBACK_BRANDING: PublicPortalBranding = {
  studioName: 'Photo Studio',
  hasLogo: false,
  logoSha256: null,
  accentHex: null,
  accentFgHex: null,
  darkAccentHex: null,
  darkAccentFgHex: null,
  welcomeText: null,
};

export async function generateMetadata({ params }: UnsubscribePageProps): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  let studioName = 'Photo Studio';
  try {
    const branding = await getPublicPortalBranding(safeLocale);
    studioName = branding.studioName;
  } catch {
    studioName = 'Photo Studio';
  }

  let title =
    safeLocale === 'de' ? 'Von Marketing-E-Mails abmelden' : 'Unsubscribe from Marketing Emails';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'unsubscribe' });
    title = t('meta.title');
  } catch {
    // Fallback when translation context is unavailable
  }

  return {
    title: `${title} | ${studioName}`,
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
  };
}

/**
 * Cookieless Two-Step Marketing Unsubscribe Page at /[locale]/u/[token] (ADR-0022 §7 / TASK-0114 AC-4).
 * GET performs strictly read-only confirmation lookup (zero DB mutation, zero client PII);
 * POST via Confirm Unsubscribe invokes `confirmUnsubscribeAction`.
 */
export default async function PublicUnsubscribePage({ params }: UnsubscribePageProps) {
  const { locale, token } = await params;

  if (!routing.locales.includes(locale as 'en' | 'de')) {
    notFound();
  }
  const safeLocale = locale as 'en' | 'de';

  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside request context
  }

  let isRateLimited = false;
  let isRateLimitError = false;
  try {
    const rateCheck = await consumeUnsubscribeRateLimit(clientIp);
    if (!rateCheck.allowed) {
      isRateLimited = true;
    }
  } catch {
    isRateLimitError = true;
  }

  if (isRateLimited) {
    return <PortalRateLimitView kind="rate_limit" />;
  }

  if (isRateLimitError) {
    return <PortalRateLimitView kind="service_unavailable" />;
  }

  const trimmedToken = token.trim();
  const [branding, info] = await Promise.all([
    getPublicPortalBranding(safeLocale).catch(() => FALLBACK_BRANDING),
    getUnsubscribeConfirmationInfo(trimmedToken),
  ]);

  return (
    <UnsubscribeConfirmCard
      locale={safeLocale}
      token={trimmedToken}
      info={info}
      branding={branding}
    />
  );
}
