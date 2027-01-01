'use client';

import * as React from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Ban, Camera, CheckCircle2, Loader2, MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { confirmUnsubscribeAction } from '@/server/portal/unsubscribe-actions';
import type { UnsubscribeConfirmationInfo } from '@/server/portal/unsubscribe';
import {
  buildPortalLogoUrl,
  buildPortalScopedCssVariables,
  toReactCssCustomProperties,
  type PortalBrandingDto,
} from './portal-shell-helpers';
import {
  buildUnsubscribeLocaleHref,
  createUnsubscribeController,
  type ConfirmUnsubscribeActionFn,
  type UnsubscribeCardStatus,
} from './unsubscribe-helpers';

export interface UnsubscribeConfirmCardProps {
  locale: 'en' | 'de';
  token: string;
  info: Pick<UnsubscribeConfirmationInfo, 'valid' | 'studioName' | 'alreadyWithdrawn'>;
  branding: PortalBrandingDto;
  initialServerError?: string | null;
  confirmActionOverride?: ConfirmUnsubscribeActionFn;
}

function resolveInitialStatus(
  info: Pick<UnsubscribeConfirmationInfo, 'valid' | 'alreadyWithdrawn'>,
): UnsubscribeCardStatus {
  if (!info.valid) {
    return 'invalid';
  }
  if (info.alreadyWithdrawn) {
    return 'already_withdrawn';
  }
  return 'pending';
}

export function UnsubscribeConfirmCard({
  locale,
  token,
  info,
  branding,
  initialServerError = null,
  confirmActionOverride = confirmUnsubscribeAction,
}: UnsubscribeConfirmCardProps) {
  const t = useTranslations('unsubscribe');
  const tPortal = useTranslations('portal');

  const [status, setStatus] = React.useState<UnsubscribeCardStatus>(() =>
    resolveInitialStatus(info),
  );
  const [serverError, setServerError] = React.useState<string | null>(initialServerError);
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);

  const studioName = info.studioName || branding.studioName;
  const scopedVars = buildPortalScopedCssVariables(branding);
  const logoUrl = buildPortalLogoUrl(branding.hasLogo, branding.logoSha256);
  const enHref = buildUnsubscribeLocaleHref('en', token);
  const deHref = buildUnsubscribeLocaleHref('de', token);

  const controller = createUnsubscribeController({
    token,
    setStatus,
    setServerError,
    setIsSubmitting,
    confirmAction: confirmActionOverride,
    t,
  });

  return (
    <div
      data-testid="unsubscribe-confirm-card"
      style={toReactCssCustomProperties(scopedVars)}
      className="w-full max-w-md mx-auto rounded-xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-5 min-w-0"
    >
      {/* Branded Header + Cookieless Locale Switcher */}
      <div className="flex items-center justify-between gap-3 pb-4 border-b border-border min-w-0">
        <div className="flex items-center gap-3 min-w-0">
          {logoUrl ? (
            <div className="h-10 max-w-[130px] rounded border border-border bg-background px-1.5 py-1 flex items-center justify-center shrink-0 overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element -- sandboxed studio logo */}
              <img
                src={logoUrl}
                alt={tPortal('header.logoAlt', { studioName })}
                data-testid="unsubscribe-studio-logo"
                className="max-h-8 w-auto object-contain"
              />
            </div>
          ) : (
            <div className="h-10 w-10 rounded-lg portal-accent-btn flex items-center justify-center shrink-0">
              <Camera className="h-5 w-5" aria-hidden="true" />
            </div>
          )}
          <span
            data-testid="unsubscribe-studio-name"
            className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]"
          >
            {studioName}
          </span>
        </div>

        <nav
          aria-label={tPortal('header.localeSwitcherLabel')}
          className="inline-flex items-center rounded-md border border-border bg-background p-0.5 shrink-0"
        >
          <Link
            href={enHref}
            data-testid="unsubscribe-locale-en"
            aria-current={locale === 'en' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center justify-center rounded px-2 py-1 text-xs font-semibold min-h-[28px] min-w-[28px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              locale === 'en' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
            )}
          >
            {tPortal('header.localeEn')}
          </Link>
          <Link
            href={deHref}
            data-testid="unsubscribe-locale-de"
            aria-current={locale === 'de' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center justify-center rounded px-2 py-1 text-xs font-semibold min-h-[28px] min-w-[28px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              locale === 'de' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
            )}
          >
            {tPortal('header.localeDe')}
          </Link>
        </nav>
      </div>

      {status === 'invalid' && (
        <div data-testid="unsubscribe-invalid-banner" role="status" className="space-y-3">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Ban className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {t('invalid.title')}
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {t('invalid.description', { studioName })}
            </p>
          </div>
        </div>
      )}

      {(status === 'confirmed' || status === 'already_withdrawn') && (
        <div data-testid="unsubscribe-confirmed-banner" role="status" className="space-y-3">
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-4 text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h1 className="text-base font-bold">{t('confirmed.title')}</h1>
              <p className="text-sm leading-relaxed">
                {status === 'already_withdrawn'
                  ? t('confirmed.alreadyDescription', { studioName })
                  : t('confirmed.description', { studioName })}
              </p>
            </div>
          </div>
        </div>
      )}

      {status === 'pending' && (
        <form
          data-testid="unsubscribe-confirm-form"
          onSubmit={controller.handleFormSubmitSync}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted portal-accent-text">
              <MailCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {t('confirm.title')}
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {t('confirm.description', { studioName })}
            </p>
          </div>

          {serverError && (
            <div
              role="alert"
              data-testid="unsubscribe-error-banner"
              className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{serverError}</span>
            </div>
          )}

          <Button
            type="submit"
            data-testid="unsubscribe-confirm-btn"
            disabled={isSubmitting}
            className="w-full min-h-[44px] portal-accent-btn gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {isSubmitting ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('confirm.submitting')}</span>
              </>
            ) : (
              <span>{t('confirm.button')}</span>
            )}
          </Button>

          <p className="text-xs text-muted-foreground leading-relaxed">
            {t('confirm.prefetchNote')}
          </p>
        </form>
      )}
    </div>
  );
}
