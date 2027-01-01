import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { resolveClientIp } from '@/server/http/client-ip';
import { consumePortalViewRateLimit } from '@/server/auth/rate-limiter';
import { getPublicPortalBranding } from '@/server/portal/branding-service';
import {
  PortalExpiredError,
  PortalUnauthorizedError,
  resolvePortalSessionByCookie,
} from '@/server/portal/service-auth';
import { getPortalWorkspaceData } from '@/server/portal/workspace';
import { PortalShell } from '@/components/portal/portal-shell';
import { PortalRateLimitView } from '@/components/portal/portal-magic-link-form';
import { serializePortalWorkspaceData } from '@/components/portal/portal-shell-helpers';
import {
  serializePortalDocumentsData,
  type PortalDocumentsDto,
} from '@/components/portal/portal-documents-helpers';

export const dynamic = 'force-dynamic';

interface PortalSessionPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PortalSessionPageProps): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  let studioName = 'Photo Studio';
  try {
    const branding = await getPublicPortalBranding(safeLocale);
    studioName = branding.studioName;
  } catch {
    studioName = 'Photo Studio';
  }

  let baseTitle = safeLocale === 'de' ? 'Kundenportal' : 'Client Portal';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'portal' });
    baseTitle = t('meta.title');
  } catch {
    // Fallback when translation context is unavailable
  }

  return {
    title: `${baseTitle} | ${studioName}`,
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
  };
}

/**
 * Cookie-Authenticated Client Portal Session Route at /[locale]/portal/session (ADR-0022 §2 / TASK-0113).
 * Redirects to /[locale]/portal/access when unauthenticated, revoked, or expired.
 */
export default async function PortalSessionPage({ params }: PortalSessionPageProps) {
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

  let workspaceDto = null;
  let documentsDto: PortalDocumentsDto | undefined;
  let shouldRedirectToAccess = false;

  try {
    const session = await resolvePortalSessionByCookie();
    const workspace = await getPortalWorkspaceData(session, safeLocale);
    workspaceDto = serializePortalWorkspaceData(workspace);
    documentsDto = serializePortalDocumentsData(workspace);
  } catch (err) {
    if (err instanceof PortalUnauthorizedError || err instanceof PortalExpiredError) {
      shouldRedirectToAccess = true;
    } else {
      throw err;
    }
  }

  if (shouldRedirectToAccess || !workspaceDto) {
    redirect(`/${safeLocale}/portal/access`);
  }

  return <PortalShell workspace={workspaceDto} enableDocumentTabs documents={documentsDto} />;
}
