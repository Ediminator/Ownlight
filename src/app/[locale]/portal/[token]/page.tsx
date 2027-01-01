import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { db } from '@/server/db/client';
import { projects } from '@/server/db/schema/projects';
import { resolveClientIp } from '@/server/http/client-ip';
import { checkPortalViewRateLimit, consumePortalViewRateLimit } from '@/server/auth/rate-limiter';
import { getStudioSettings } from '@/server/settings/repo';
import {
  getPublicPortalBranding,
  type PublicPortalBranding,
} from '@/server/portal/branding-service';
import {
  PortalExpiredError,
  PortalUnauthorizedError,
  resolvePortalSessionByToken,
} from '@/server/portal/service-auth';
import { getPortalWorkspaceData } from '@/server/portal/workspace';
import { PortalShell } from '@/components/portal/portal-shell';
import {
  PortalRateLimitView,
  PortalUnavailableView,
} from '@/components/portal/portal-magic-link-form';
import { serializePortalWorkspaceData } from '@/components/portal/portal-shell-helpers';
import {
  serializePortalDocumentsData,
  type PortalDocumentsDto,
} from '@/components/portal/portal-documents-helpers';

export const dynamic = 'force-dynamic';

interface PortalTokenPageProps {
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

export async function generateMetadata({ params }: PortalTokenPageProps): Promise<Metadata> {
  const { locale, token } = await params;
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

  let title = `${baseTitle} | ${studioName}`;

  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside request context
  }

  try {
    const trimmedToken = token.trim();
    if (trimmedToken && trimmedToken.length <= 256) {
      const rateCheck = await checkPortalViewRateLimit(clientIp);
      if (rateCheck.allowed) {
        const session = await resolvePortalSessionByToken(trimmedToken);
        const [projectRow] = await db
          .select({ title: projects.title })
          .from(projects)
          .where(eq(projects.id, session.projectId))
          .limit(1);
        if (projectRow?.title) {
          title = `${projectRow.title} | ${studioName}`;
        }
      }
    }
  } catch {
    // Fail closed: never leak project title for invalid, revoked, or expired tokens
  }

  return {
    title,
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
  };
}

/**
 * Cookieless Public Client Portal Entry Route at /[locale]/portal/[token] (ADR-0022 §2 / TASK-0113).
 * Set-Cookie headers are stripped in middleware (`isCookielessPortalRoute`).
 */
export default async function PublicPortalTokenPage({ params }: PortalTokenPageProps) {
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

  let branding = FALLBACK_BRANDING;
  let showMagicLinkRecovery = true;
  try {
    const [loadedBranding, settings] = await Promise.all([
      getPublicPortalBranding(safeLocale),
      getStudioSettings(),
    ]);
    branding = loadedBranding;
    showMagicLinkRecovery = settings.portal_magic_link_enabled_default;
  } catch {
    branding = FALLBACK_BRANDING;
  }

  const trimmedToken = token.trim();
  if (!trimmedToken || trimmedToken.length > 256) {
    return (
      <PortalUnavailableView
        locale={safeLocale}
        reason="revoked"
        branding={branding}
        showMagicLinkRecovery={showMagicLinkRecovery}
      />
    );
  }

  let workspaceDto = null;
  let documentsDto: PortalDocumentsDto | undefined;
  let unavailableReason: 'revoked' | 'expired' | null = null;

  try {
    const session = await resolvePortalSessionByToken(trimmedToken);
    const workspace = await getPortalWorkspaceData(session, safeLocale);
    workspaceDto = serializePortalWorkspaceData(workspace);
    documentsDto = serializePortalDocumentsData(workspace);
  } catch (err) {
    if (err instanceof PortalExpiredError) {
      unavailableReason = 'expired';
    } else if (err instanceof PortalUnauthorizedError) {
      unavailableReason = 'revoked';
    } else {
      throw err;
    }
  }

  if (unavailableReason || !workspaceDto) {
    return (
      <PortalUnavailableView
        locale={safeLocale}
        reason={unavailableReason ?? 'revoked'}
        branding={branding}
        showMagicLinkRecovery={showMagicLinkRecovery}
      />
    );
  }

  return (
    <PortalShell
      workspace={workspaceDto}
      portalToken={trimmedToken}
      enableDocumentTabs
      documents={documentsDto}
    />
  );
}
