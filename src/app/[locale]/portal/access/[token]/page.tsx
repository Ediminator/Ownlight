import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { resolveClientIp } from '@/server/http/client-ip';
import { consumePortalViewRateLimit } from '@/server/auth/rate-limiter';
import {
  getPublicPortalBranding,
  type PublicPortalBranding,
} from '@/server/portal/branding-service';
import { inspectPortalMagicLink } from '@/server/portal/service';
import {
  PortalMagicLinkConfirmCard,
  PortalRateLimitView,
} from '@/components/portal/portal-magic-link-form';

export const dynamic = 'force-dynamic';

interface PortalAccessConfirmPageProps {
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

export async function generateMetadata({
  params,
}: PortalAccessConfirmPageProps): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  let studioName = 'Photo Studio';
  try {
    const branding = await getPublicPortalBranding(safeLocale);
    studioName = branding.studioName;
  } catch {
    studioName = 'Photo Studio';
  }

  let title = safeLocale === 'de' ? 'Portal-Anmeldung bestätigen' : 'Confirm Portal Sign-In';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'portal' });
    title = t('meta.accessConfirmTitle');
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
 * Prefetch-Safe Magic-Link Confirmation Route at /[locale]/portal/access/[token] (ADR-0022 §2 / TASK-0113).
 * GET strictly inspects the token read-only without consuming it; POST ("Continue to Portal")
 * invokes `exchangePortalMagicLinkAction` to mint the HttpOnly portal session cookie.
 */
export default async function PortalAccessConfirmPage({ params }: PortalAccessConfirmPageProps) {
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
    const rateCheck = await consumePortalViewRateLimit(clientIp);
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
  const [branding, inspection] = await Promise.all([
    getPublicPortalBranding(safeLocale).catch(() => FALLBACK_BRANDING),
    inspectPortalMagicLink(trimmedToken),
  ]);

  return (
    <PortalMagicLinkConfirmCard
      locale={safeLocale}
      token={trimmedToken}
      status={inspection.status}
      branding={branding}
    />
  );
}
