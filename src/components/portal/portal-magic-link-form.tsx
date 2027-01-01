'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Camera,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  exchangePortalMagicLinkAction,
  requestPortalMagicLinkAction,
} from '@/server/portal/public-actions';
import type {
  PortalMagicLinkInspectionStatus,
  PublicPortalActionOutcome,
} from '@/server/portal/service';
import type { ClientLocale } from '@/server/db/schema/clients';
import {
  buildPortalAccessLocaleHref,
  buildPortalLogoUrl,
  buildPortalScopedCssVariables,
  createMagicLinkConfirmController,
  createMagicLinkRequestController,
  toReactCssCustomProperties,
  type PortalBrandingDto,
} from './portal-shell-helpers';

interface PortalBrandedCardHeaderProps {
  branding: PortalBrandingDto;
  locale: 'en' | 'de';
  magicToken?: string;
}

function PortalBrandedCardHeader({ branding, locale, magicToken }: PortalBrandedCardHeaderProps) {
  const t = useTranslations('portal');
  const logoUrl = buildPortalLogoUrl(branding.hasLogo, branding.logoSha256);
  const enHref = buildPortalAccessLocaleHref('en', magicToken);
  const deHref = buildPortalAccessLocaleHref('de', magicToken);

  return (
    <div className="flex items-center justify-between gap-3 pb-4 border-b border-border min-w-0">
      <div className="flex items-center gap-3 min-w-0">
        {logoUrl ? (
          <div className="h-10 max-w-[130px] rounded border border-border bg-background px-1.5 py-1 flex items-center justify-center shrink-0 overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element -- sandboxed studio logo */}
            <img
              src={logoUrl}
              alt={t('header.logoAlt', { studioName: branding.studioName })}
              data-testid="portal-access-studio-logo"
              className="max-h-8 w-auto object-contain"
            />
          </div>
        ) : (
          <div className="h-10 w-10 rounded-lg portal-accent-btn flex items-center justify-center shrink-0">
            <Camera className="h-5 w-5" aria-hidden="true" />
          </div>
        )}
        <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
          {branding.studioName}
        </span>
      </div>

      <nav
        aria-label={t('header.localeSwitcherLabel')}
        className="inline-flex items-center rounded-md border border-border bg-background p-0.5 shrink-0"
      >
        <Link
          href={enHref}
          data-testid="portal-access-locale-en"
          aria-current={locale === 'en' ? 'page' : undefined}
          className={cn(
            'inline-flex items-center justify-center rounded px-2 py-1 text-xs font-semibold min-h-[28px] min-w-[28px]',
            locale === 'en' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
          )}
        >
          {t('header.localeEn')}
        </Link>
        <Link
          href={deHref}
          data-testid="portal-access-locale-de"
          aria-current={locale === 'de' ? 'page' : undefined}
          className={cn(
            'inline-flex items-center justify-center rounded px-2 py-1 text-xs font-semibold min-h-[28px] min-w-[28px]',
            locale === 'de' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
          )}
        >
          {t('header.localeDe')}
        </Link>
      </nav>
    </div>
  );
}

export interface PortalMagicLinkRequestFormProps {
  locale: 'en' | 'de';
  branding: PortalBrandingDto;
  initialSubmitted?: boolean;
  initialServerError?: string | null;
  requestActionOverride?: (
    input: unknown,
  ) => Promise<PublicPortalActionOutcome<{ requested: true }>>;
}

export function PortalMagicLinkRequestForm({
  locale,
  branding,
  initialSubmitted = false,
  initialServerError = null,
  requestActionOverride = requestPortalMagicLinkAction,
}: PortalMagicLinkRequestFormProps) {
  const t = useTranslations('portal');

  const [email, setEmail] = React.useState<string>('');
  const [honeypotValue, setHoneypotValue] = React.useState<string>('');
  const [emailError, setEmailError] = React.useState<string | null>(null);
  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);
  const [isSubmitted, setIsSubmitted] = React.useState<boolean>(initialSubmitted);

  const scopedVars = buildPortalScopedCssVariables(branding);
  const controller = createMagicLinkRequestController({
    locale,
    email,
    honeypotValue,
    setEmail,
    setHoneypotValue,
    setEmailError,
    setServerError,
    setIsSubmitting,
    setIsSubmitted,
    requestAction: requestActionOverride,
    t,
  });

  return (
    <div
      data-testid="portal-access-container"
      style={toReactCssCustomProperties(scopedVars)}
      className="w-full max-w-md mx-auto rounded-xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-5 min-w-0"
    >
      <PortalBrandedCardHeader branding={branding} locale={locale} />

      {isSubmitted ? (
        <div data-testid="portal-magic-link-confirmation" className="space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-4 text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h1 className="text-base font-bold">{t('access.confirmationTitle')}</h1>
              <p className="text-sm leading-relaxed">{t('access.confirmationMessage')}</p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            data-testid="portal-magic-link-reset-btn"
            onClick={controller.handleResetClick}
            className="w-full min-h-[44px]"
          >
            {t('access.requestAnother')}
          </Button>
        </div>
      ) : (
        <form
          data-testid="portal-magic-link-form"
          onSubmit={controller.handleFormSubmit}
          noValidate
          className="relative space-y-4"
        >
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {t('access.title')}
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {t('access.description')}
            </p>
          </div>

          {serverError && (
            <div
              role="alert"
              data-testid="portal-magic-link-server-error"
              className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{serverError}</span>
            </div>
          )}

          {/* Off-screen honeypot field hidden from screen readers and keyboard focus */}
          <input
            type="text"
            name="website"
            data-testid="portal-magic-link-honeypot"
            value={honeypotValue}
            onChange={controller.handleHoneypotChange}
            aria-hidden="true"
            tabIndex={-1}
            autoComplete="off"
            className="pointer-events-none absolute -left-[9999px] h-px w-px overflow-hidden opacity-0"
          />

          <div className="space-y-1.5">
            <label
              htmlFor="portal-magic-link-email"
              className="block text-sm font-medium text-foreground"
            >
              {t('access.emailLabel')}
            </label>
            <input
              id="portal-magic-link-email"
              data-testid="portal-magic-link-email-input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={controller.handleEmailChange}
              placeholder={t('access.emailPlaceholder')}
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? 'portal-magic-link-email-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px]"
            />
            {emailError && (
              <p
                id="portal-magic-link-email-error"
                role="alert"
                data-testid="portal-magic-link-email-error"
                className="text-xs text-red-600 dark:text-red-400 font-medium"
              >
                {emailError}
              </p>
            )}
          </div>

          <Button
            type="submit"
            data-testid="portal-magic-link-submit-btn"
            disabled={isSubmitting}
            className="w-full min-h-[44px] portal-accent-btn gap-2"
          >
            {isSubmitting ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('access.submitting')}</span>
              </>
            ) : (
              <>
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>{t('access.submit')}</span>
              </>
            )}
          </Button>
        </form>
      )}
    </div>
  );
}

export interface PortalMagicLinkConfirmCardProps {
  locale: 'en' | 'de';
  token: string;
  status: PortalMagicLinkInspectionStatus;
  branding: PortalBrandingDto;
  initialServerError?: string | null;
  exchangeActionOverride?: (input: { token: string }) => Promise<
    PublicPortalActionOutcome<{
      sessionId: string;
      projectId: string;
      clientId: string;
      redirectTo: '/portal/session';
      locale: ClientLocale;
    }>
  >;
}

export function PortalMagicLinkConfirmCard({
  locale,
  token,
  status,
  branding,
  initialServerError = null,
  exchangeActionOverride = exchangePortalMagicLinkAction,
}: PortalMagicLinkConfirmCardProps) {
  const t = useTranslations('portal');
  const router = useRouter();

  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);

  const scopedVars = buildPortalScopedCssVariables(branding);
  const controller = createMagicLinkConfirmController({
    locale,
    token,
    setServerError,
    setIsSubmitting,
    exchangeAction: exchangeActionOverride,
    router,
    t,
  });

  const getInvalidDescription = (): string => {
    switch (status) {
      case 'consumed':
        return t('accessConfirm.consumedMessage');
      case 'expired':
        return t('accessConfirm.expiredMessage');
      case 'revoked':
        return t('accessConfirm.revokedMessage', { studioName: branding.studioName });
      default:
        return t('accessConfirm.invalidMessage');
    }
  };

  return (
    <div
      data-testid="portal-access-confirm-container"
      style={toReactCssCustomProperties(scopedVars)}
      className="w-full max-w-md mx-auto rounded-xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-5 min-w-0"
    >
      <PortalBrandedCardHeader branding={branding} locale={locale} magicToken={token} />

      {status === 'valid' ? (
        <form
          onSubmit={controller.handleFormSubmit}
          className="space-y-4"
          data-testid="portal-magic-link-confirm-form"
        >
          <div className="space-y-1.5">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted portal-accent-text">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {t('accessConfirm.title')}
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {t('accessConfirm.description', { studioName: branding.studioName })}
            </p>
          </div>

          {serverError && (
            <div
              role="alert"
              data-testid="portal-magic-link-confirm-error"
              className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{serverError}</span>
            </div>
          )}

          <Button
            type="submit"
            data-testid="portal-magic-link-continue-btn"
            disabled={isSubmitting}
            className="w-full min-h-[44px] portal-accent-btn gap-2"
          >
            {isSubmitting ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('accessConfirm.continuing')}</span>
              </>
            ) : (
              <>
                <span>{t('accessConfirm.continueButton')}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </Button>

          <p className="text-xs text-muted-foreground leading-relaxed">
            {t('accessConfirm.securityNote')}
          </p>
        </form>
      ) : (
        <div data-testid="portal-magic-link-invalid" role="status" className="space-y-4">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Ban className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {t('accessConfirm.invalidTitle')}
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {getInvalidDescription()}
            </p>
          </div>
          <Link
            href={`/${locale}/portal/access`}
            data-testid="portal-magic-link-retry-link"
            className="inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium min-h-[44px] portal-accent-btn"
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            <span>{t('accessConfirm.requestNewLink')}</span>
          </Link>
        </div>
      )}
    </div>
  );
}

export interface PortalUnavailableViewProps {
  locale: 'en' | 'de';
  reason: 'revoked' | 'expired';
  branding: PortalBrandingDto;
  showMagicLinkRecovery?: boolean;
}

export function PortalUnavailableView({
  locale,
  reason,
  branding,
  showMagicLinkRecovery = true,
}: PortalUnavailableViewProps) {
  const t = useTranslations('portal');
  const scopedVars = buildPortalScopedCssVariables(branding);
  const logoUrl = buildPortalLogoUrl(branding.hasLogo, branding.logoSha256);

  return (
    <div
      data-testid="portal-unavailable"
      data-reason={reason}
      style={toReactCssCustomProperties(scopedVars)}
      className="w-full max-w-md mx-auto rounded-xl border border-border bg-card p-6 text-center shadow-xs space-y-4 min-w-0"
    >
      <div className="flex flex-col items-center gap-3">
        {logoUrl ? (
          <div className="h-12 max-w-[160px] rounded border border-border bg-background px-2 py-1 flex items-center justify-center overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element -- sandboxed studio logo */}
            <img
              src={logoUrl}
              alt={t('header.logoAlt', { studioName: branding.studioName })}
              className="max-h-10 w-auto object-contain"
            />
          </div>
        ) : (
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            {reason === 'expired' ? (
              <Clock className="h-6 w-6" aria-hidden="true" />
            ) : (
              <Ban className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
        )}

        <p className="text-xs font-semibold text-muted-foreground">{branding.studioName}</p>
      </div>

      <div className="space-y-1.5" role="status">
        <h1 className="text-xl font-bold tracking-tight text-foreground">
          {reason === 'expired' ? t('unavailable.expiredTitle') : t('unavailable.title')}
        </h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {reason === 'expired'
            ? t('unavailable.expiredMessage', { studioName: branding.studioName })
            : t('unavailable.message', { studioName: branding.studioName })}
        </p>
      </div>

      {showMagicLinkRecovery && (
        <div className="pt-2">
          <Link
            href={`/${locale}/portal/access`}
            data-testid="portal-unavailable-access-link"
            className="inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium min-h-[44px] portal-accent-btn"
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            <span>{t('unavailable.requestAccessLink')}</span>
          </Link>
        </div>
      )}
    </div>
  );
}

export interface PortalRateLimitViewProps {
  kind: 'rate_limit' | 'service_unavailable';
}

export function PortalRateLimitView({ kind }: PortalRateLimitViewProps) {
  const t = useTranslations('portal');
  const isRateLimit = kind === 'rate_limit';

  return (
    <div
      data-testid={isRateLimit ? 'portal-rate-limit-exceeded' : 'portal-service-unavailable'}
      role="alert"
      className="w-full max-w-md mx-auto rounded-xl border border-border bg-card p-6 text-center shadow-xs space-y-3"
    >
      <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-800 dark:text-amber-300">
        <ShieldAlert className="h-6 w-6" aria-hidden="true" />
      </div>
      <h1 className="text-xl font-bold text-foreground">
        {isRateLimit ? t('rateLimit.title') : t('serviceUnavailable.title')}
      </h1>
      <p className="text-sm text-muted-foreground leading-relaxed">
        {isRateLimit ? t('rateLimit.message') : t('serviceUnavailable.message')}
      </p>
    </div>
  );
}
