import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ChevronRight } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { requireOwner } from '@/server/auth/guards';
import { getPortalBrandingSettings } from '@/server/portal/branding-service';
import { SettingsNav } from '@/components/settings/settings-nav';
import { PortalBrandingCard } from '@/components/settings/portal-branding-card';
import { PortalAccessDefaultsCard } from '@/components/settings/portal-access-defaults-card';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  try {
    const t = await getTranslations({ locale, namespace: 'settings.portal' });
    return {
      title: `${t('title')} · Ownlight`,
    };
  } catch {
    return {
      title: locale === 'de' ? 'Kundenportal · Ownlight' : 'Client Portal · Ownlight',
    };
  }
}

export default async function PortalSettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  let auth;
  try {
    auth = await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/settings/portal`);
  }

  const resolvedLocale = locale === 'de' ? 'de' : 'en';
  const [t, initialSettings] = await Promise.all([
    getTranslations({ locale: resolvedLocale, namespace: 'settings.portal' }),
    getPortalBrandingSettings({ auth }),
  ]);

  return (
    <div className="container mx-auto px-4 py-6">
      <SettingsNav />

      <div className="space-y-8 max-w-5xl mx-auto" data-testid="settings-portal-view">
        {/* Breadcrumbs */}
        <nav
          aria-label={t('breadcrumbs.ariaLabel')}
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Link
            href="/settings"
            className="inline-flex items-center min-h-[24px] hover:text-foreground transition-colors"
            data-testid="breadcrumb-settings"
          >
            {t('breadcrumbs.settings')}
          </Link>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="font-medium text-foreground select-none" aria-current="page">
            {t('breadcrumbs.portal')}
          </span>
        </nav>

        {/* Page Header */}
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {t('title')}
          </h1>
          <p className="text-sm text-muted-foreground max-w-2xl">{t('description')}</p>
        </div>

        <PortalBrandingCard initialSettings={initialSettings} locale={resolvedLocale} />

        <PortalAccessDefaultsCard initialSettings={initialSettings} locale={resolvedLocale} />
      </div>
    </div>
  );
}
