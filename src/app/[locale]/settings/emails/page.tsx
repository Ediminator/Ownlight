import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ChevronRight } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { requireOwner } from '@/server/auth/guards';
import { getSmtpSettingsSummary } from '@/server/email/smtp-config';
import { resolveEnvSmtpConfig } from '@/server/email/smtp-env';
import { listEmailTemplates } from '@/server/email/templates-repo';
import { SettingsNav } from '@/components/settings/settings-nav';
import { SmtpSettingsCard } from '@/components/settings/smtp-settings-card';
import { SendTestEmailDialog } from '@/components/settings/send-test-email-dialog';
import { EmailTemplatesList } from '@/components/settings/email-templates-list';
import type { EnvSmtpFallbackSummary } from '@/components/settings/smtp-settings-helpers';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  try {
    const t = await getTranslations({ locale, namespace: 'settings.emails' });
    return {
      title: `${t('title')} · Ownlight`,
    };
  } catch {
    return {
      title: locale === 'de' ? 'E-Mail & SMTP · Ownlight' : 'Email & SMTP · Ownlight',
    };
  }
}

export default async function EmailsSettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  let auth;
  try {
    auth = await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/settings/emails`);
  }

  const resolvedLocale = locale === 'de' ? 'de' : 'en';
  const [t, summary, initialTemplates] = await Promise.all([
    getTranslations({ locale: resolvedLocale, namespace: 'settings.emails' }),
    getSmtpSettingsSummary(),
    listEmailTemplates({}, auth),
  ]);

  const envConfig = resolveEnvSmtpConfig();
  const envFallback: EnvSmtpFallbackSummary = {
    host: envConfig.host,
    port: envConfig.port,
    securityMode: envConfig.securityMode,
    fromEmail: envConfig.fromEmail,
  };

  return (
    <div className="container mx-auto px-4 py-6">
      <SettingsNav />

      <div className="space-y-8 max-w-5xl mx-auto" data-testid="settings-emails-view">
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
            {t('breadcrumbs.emails')}
          </span>
        </nav>

        {/* Page Header + Test Email Trigger */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
              {t('title')}
            </h1>
            <p className="text-sm text-muted-foreground max-w-2xl">{t('description')}</p>
          </div>

          <SendTestEmailDialog defaultRecipientEmail={auth.user.email} locale={resolvedLocale} />
        </div>

        <SmtpSettingsCard
          initialSummary={summary}
          envFallback={envFallback}
          locale={resolvedLocale}
        />

        <EmailTemplatesList initialTemplates={initialTemplates} locale={resolvedLocale} />
      </div>
    </div>
  );
}
