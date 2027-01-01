import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import {
  Shield,
  Cloud,
  ClipboardList,
  ClipboardCheck,
  CalendarClock,
  CalendarSync,
  Package,
  FileText,
  Mail,
  Globe,
} from 'lucide-react';

export default function SettingsPage() {
  const t = useTranslations('pages.settings');
  const tSec = useTranslations('settings.security');
  const tInt = useTranslations('settings.integrations');
  const tInq = useTranslations('settings.inquiryForms');
  const tAvail = useTranslations('settings.availability');
  const tPkg = useTranslations('settings.packages');
  const tContract = useTranslations('settings.contracts');
  const tQuest = useTranslations('settings.questionnaires');
  const tEmails = useTranslations('settings.emails');
  const tPortal = useTranslations('settings.portal');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <Mail className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tEmails('title')}</h2>
              <p className="text-sm text-muted-foreground">{tEmails('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/emails"
              data-testid="settings-card-emails"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tEmails('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <Globe className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tPortal('title')}</h2>
              <p className="text-sm text-muted-foreground">{tPortal('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/portal"
              data-testid="settings-card-portal"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tPortal('manage')}
            </Link>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <Package className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tPkg('title')}</h2>
              <p className="text-sm text-muted-foreground">{tPkg('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/packages"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tPkg('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <FileText className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tContract('title')}</h2>
              <p className="text-sm text-muted-foreground">{tContract('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/contracts"
              data-testid="settings-card-contracts"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tContract('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <ClipboardCheck className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tQuest('title')}</h2>
              <p className="text-sm text-muted-foreground">{tQuest('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/questionnaires"
              data-testid="settings-card-questionnaires"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tQuest('manage')}
            </Link>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <CalendarClock className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tAvail('title')}</h2>
              <p className="text-sm text-muted-foreground">{tAvail('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/calendar/availability"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tAvail('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <Shield className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tSec('title')}</h2>
              <p className="text-sm text-muted-foreground">{tSec('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/security"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tSec('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <Cloud className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tInt('google.title')}</h2>
              <p className="text-sm text-muted-foreground">{tInt('google.description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/integrations/google"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tInt('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <CalendarSync className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tInt('caldav.title')}</h2>
              <p className="text-sm text-muted-foreground">{tInt('caldav.description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/integrations/caldav"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tInt('manage')}
            </Link>
          </div>
        </div>

        <div className="rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <ClipboardList className="h-6 w-6 text-primary shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">{tInq('title')}</h2>
              <p className="text-sm text-muted-foreground">{tInq('description')}</p>
            </div>
          </div>
          <div>
            <Link
              href="/settings/inquiry-forms"
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 min-h-[36px] py-2 px-4 shadow-sm"
            >
              {tInq('manage')}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
