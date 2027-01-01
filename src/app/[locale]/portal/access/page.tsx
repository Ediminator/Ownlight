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
import {
  PortalMagicLinkRequestForm,
  PortalRateLimitView,
} from '@/components/portal/portal-magic-link-form';

export const dynamic = 'force-dynamic';

interface PortalAccessPageProps {
  params: Promise<{ locale: string }>;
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

export async function generateMetadata({ params }: PortalAccessPageProps): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  let studioName = 'Photo Studio';
  try {
    const branding = await getPublicPortalBranding(safeLocale);
    studioName = branding.studioName;
  } catch {
    studioName = 'Photo Studio';
  }

  let title = safeLocale === 'de' ? 'Portalzugang anfordern' : 'Request Portal Access';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'portal' });
    title = t('meta.accessTitle');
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
 * Magic-Link Request Route at /[locale]/portal/access (ADR-0022 §2 / TASK-0113).
 * Always presents an anti-enumeration request form.
 */
export default async function PortalAccessPage({ params }: PortalAccessPageProps) {
  const { locale } = await params;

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

  let branding = FALLBACK_BRANDING;
  try {
    branding = await getPublicPortalBranding(safeLocale);
  } catch {
    branding = FALLBACK_BRANDING;
  }

  return <PortalMagicLinkRequestForm locale={safeLocale} branding={branding} />;
}
