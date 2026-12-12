'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  Ban,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileSignature,
  FileText,
  Mail,
  MapPin,
  PackageCheck,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { signContractAction } from '@/server/contracts/actions';
import type { ContractSignatureType } from '@/server/db/schema/contracts';
import {
  type PublicContractData,
  type PublicContractLifecycleState,
  type PublicContractPricingSummary,
  type PublicContractStudioContact,
  createPrefixedTranslator,
  createPublicContractViewController,
  formatContractDate,
  parseContractBodyBlocks,
  resolveContractLifecycleState,
} from './public-contract-helpers';
import { SigningCeremonyModal } from './signing-ceremony-modal';

export interface PublicContractViewProps {
  contract: PublicContractData | null;
  studioContact: PublicContractStudioContact;
  pricingSummary: PublicContractPricingSummary | null;
  token: string;
  locale: string;
  clientContactName?: string;
  clientContactEmail?: string;
  initialModalOpen?: boolean;
  initialSignatureType?: ContractSignatureType;
}

const EMPTY_CONTRACT_PLACEHOLDER: PublicContractData = {
  id: '',
  contractNumber: '',
  title: '',
  locale: 'en',
  status: 'invalid',
  renderedBody: '',
  canonicalBodySha256: '',
  sentAt: null,
  validUntil: null,
  tokenRevokedAt: null,
  clientSignedAt: null,
  clientSignerName: null,
  clientSignerEmail: null,
  clientSignatureType: null,
  studioSignedAt: null,
  studioSignerName: null,
  studioSignerTitle: null,
  pdfSha256: null,
};

function getStatusBadgeClasses(lifecycle: PublicContractLifecycleState): string {
  switch (lifecycle) {
    case 'signed':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
    case 'signed_by_client':
      return 'bg-amber-500/10 text-amber-800 dark:text-amber-300';
    case 'expired':
    case 'revoked':
    case 'invalid':
      return 'bg-destructive/10 text-red-700 dark:text-red-400';
    default:
      return 'bg-primary/10 text-primary';
  }
}

export function PublicContractView({
  contract,
  studioContact,
  pricingSummary,
  token,
  locale,
  clientContactName = '',
  clientContactEmail = '',
  initialModalOpen = false,
  initialSignatureType = 'drawn',
}: PublicContractViewProps) {
  const t = useTranslations('contracts.client_signing');
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);

  const [contractState, setContractState] = React.useState<PublicContractData>(
    contract ?? EMPTY_CONTRACT_PLACEHOLDER,
  );
  const [modalOpen, setModalOpen] = React.useState(initialModalOpen);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [serverError, setServerError] = React.useState<string | null>(null);

  const lifecycleState: PublicContractLifecycleState = contract
    ? resolveContractLifecycleState({
        status: contractState.status,
        tokenRevokedAt: contractState.tokenRevokedAt,
        validUntil: contractState.validUntil,
      })
    : 'invalid';

  const translateError = React.useMemo(
    () => createPrefixedTranslator(t as (k: string) => string, 'errors'),
    [t],
  );

  const controller = React.useMemo(
    () =>
      createPublicContractViewController({
        token,
        setModalOpen,
        setIsSubmitting,
        setServerError,
        setContractState,
        tError: translateError,
        signAction: signContractAction,
      }),
    [token, translateError],
  );

  const showDocumentContent =
    lifecycleState === 'active' ||
    lifecycleState === 'signed_by_client' ||
    lifecycleState === 'signed';

  const bodyBlocks = React.useMemo(
    () => (showDocumentContent ? parseContractBodyBlocks(contractState.renderedBody) : []),
    [showDocumentContent, contractState.renderedBody],
  );

  const pdfDownloadHref = `/c/${encodeURIComponent(token)}/pdf`;

  const hasPricingCard = Boolean(
    pricingSummary &&
    ((pricingSummary.packageName ?? '').length > 0 ||
      pricingSummary.deliverables.length > 0 ||
      pricingSummary.addons.length > 0 ||
      (pricingSummary.totalText ?? '').length > 0),
  );

  return (
    <div
      data-testid="public-contract-view"
      className={`mx-auto w-full min-w-0 max-w-4xl px-4 py-8 sm:px-6 lg:px-8 space-y-6 ${
        lifecycleState === 'active' ? 'pb-28' : 'pb-12'
      }`}
    >
      {/* Studio Brand Header */}
      <header className="border-b border-border/50 pb-6 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div className="space-y-1.5 min-w-0 max-w-full">
          <div className="flex items-center gap-2 text-primary font-semibold text-sm tracking-wide uppercase">
            <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="break-words [overflow-wrap:anywhere]">{studioContact.studioName}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 min-w-0 max-w-full">
            <h1
              lang={locale}
              className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground break-words [overflow-wrap:anywhere] hyphens-auto min-w-0 max-w-full"
            >
              {showDocumentContent && contractState.title ? contractState.title : t('pageTitle')}
            </h1>
            <span
              data-testid="contract-lifecycle-badge"
              className={`inline-flex max-w-full items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${getStatusBadgeClasses(lifecycleState)}`}
            >
              {t(`status.${lifecycleState}`)}
            </span>
          </div>
          {showDocumentContent && contractState.contractNumber && (
            <p className="text-xs text-muted-foreground font-mono">
              {t('contractNumberLabel', { number: contractState.contractNumber })}
            </p>
          )}
        </div>

        {showDocumentContent && Boolean(contractState.sentAt ?? contractState.validUntil) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground shrink-0">
            {contractState.sentAt && (
              <div className="flex items-center gap-1.5 bg-muted/50 px-3 py-1.5 rounded-full border border-border/50">
                <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('issueDateLabel', {
                    date: formatContractDate(contractState.sentAt, locale),
                  })}
                </span>
              </div>
            )}
            {contractState.validUntil && lifecycleState === 'active' && (
              <div className="flex items-center gap-1.5 bg-muted/50 px-3 py-1.5 rounded-full border border-border/50">
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('validUntilLabel', {
                    date: formatContractDate(contractState.validUntil, locale),
                  })}
                </span>
              </div>
            )}
          </div>
        )}
      </header>

      {/* Invalid / Revoked / Expired Banners */}
      {lifecycleState === 'invalid' && (
        <section
          data-testid="contract-invalid-banner"
          role="status"
          className="rounded-lg border border-destructive/30 bg-destructive/10 p-5 text-red-700 dark:text-red-300 space-y-2"
        >
          <div className="flex items-start gap-3">
            <Ban className="h-5 w-5 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold">{t('banners.invalidTitle')}</h2>
              <p className="mt-1 text-sm leading-relaxed">
                {t('banners.invalidMessage', { studioName: studioContact.studioName })}
              </p>
            </div>
          </div>
        </section>
      )}

      {lifecycleState === 'revoked' && (
        <section
          data-testid="contract-revoked-banner"
          role="status"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-5 text-amber-900 dark:text-amber-200 space-y-2"
        >
          <div className="flex items-start gap-3">
            <Ban className="h-5 w-5 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold">{t('banners.revokedTitle')}</h2>
              <p className="mt-1 text-sm leading-relaxed">
                {t('banners.revokedMessage', { studioName: studioContact.studioName })}
              </p>
            </div>
          </div>
        </section>
      )}

      {lifecycleState === 'expired' && (
        <section
          data-testid="contract-expired-banner"
          role="status"
          className="rounded-lg border border-destructive/30 bg-destructive/10 p-5 text-red-700 dark:text-red-300 space-y-2"
        >
          <div className="flex items-start gap-3">
            <Clock className="h-5 w-5 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold">
                {t('banners.expiredTitle', {
                  date: formatContractDate(contractState.validUntil, locale),
                })}
              </h2>
              <p className="mt-1 text-sm leading-relaxed">
                {t('banners.expiredMessage', { studioName: studioContact.studioName })}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Awaiting Studio Countersignature (Explicit Mode) */}
      {lifecycleState === 'signed_by_client' && (
        <section
          data-testid="contract-awaiting-countersign-banner"
          role="status"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-5 text-amber-900 dark:text-amber-200 space-y-2"
        >
          <div className="flex items-start gap-3">
            <Clock className="h-5 w-5 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold">{t('banners.awaitingCountersignTitle')}</h2>
              <p className="text-sm leading-relaxed">
                {t('banners.awaitingCountersignMessage', {
                  name: contractState.clientSignerName ?? '',
                  date: formatContractDate(
                    contractState.clientSignedAt ?? new Date().toISOString(),
                    locale,
                  ),
                  studioName: studioContact.studioName,
                })}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Fully Executed & Sealed Completed View */}
      {lifecycleState === 'signed' && (
        <section
          data-testid="contract-signed-banner"
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-5 text-emerald-950 dark:text-emerald-200 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2
                className="h-6 w-6 mt-0.5 text-emerald-700 dark:text-emerald-400 shrink-0"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2 className="text-base font-semibold">{t('banners.signedTitle')}</h2>
                <p className="text-sm leading-relaxed">
                  {t('banners.signedMessage', {
                    date: formatContractDate(
                      contractState.studioSignedAt ??
                        contractState.clientSignedAt ??
                        new Date().toISOString(),
                      locale,
                    ),
                  })}
                </p>
              </div>
            </div>

            <Button
              asChild
              className="w-full sm:w-auto min-h-[40px] shrink-0 bg-primary text-primary-foreground hover:bg-primary/90 gap-2"
            >
              <a href={pdfDownloadHref} download data-testid="download-signed-pdf-btn">
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{t('actions.downloadPdf')}</span>
              </a>
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-emerald-500/20 pt-3 text-xs">
            {contractState.clientSignerName && (
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {t('banners.clientSignedSummary', {
                    name: contractState.clientSignerName,
                    email: contractState.clientSignerEmail ?? '',
                    date: formatContractDate(contractState.clientSignedAt, locale),
                  })}
                </span>
              </div>
            )}
            {Boolean(contractState.studioSignerName ?? studioContact.signatoryName) && (
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {t('banners.studioSignedSummary', {
                    name:
                      contractState.studioSignerName ??
                      studioContact.signatoryName ??
                      studioContact.studioName,
                    date: formatContractDate(
                      contractState.studioSignedAt ?? contractState.clientSignedAt,
                      locale,
                    ),
                  })}
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Studio Business Contact Card (always shown on invalid/expired/revoked; subtle footer otherwise) */}
      {(lifecycleState === 'invalid' ||
        lifecycleState === 'revoked' ||
        lifecycleState === 'expired') && (
        <section
          data-testid="studio-contact-card"
          aria-labelledby="studio-contact-heading"
          className="rounded-lg border border-border bg-card p-6 shadow-sm space-y-3"
        >
          <h2 id="studio-contact-heading" className="text-base font-semibold text-foreground">
            {t('studioContact.heading')}
          </h2>
          <p className="text-sm font-medium text-foreground">{studioContact.studioName}</p>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {studioContact.email && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
                <dt className="sr-only">{t('studioContact.emailLabel')}</dt>
                <dd className="break-all text-foreground">{studioContact.email}</dd>
              </div>
            )}
            {studioContact.phone && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
                <dt className="sr-only">{t('studioContact.phoneLabel')}</dt>
                <dd className="text-foreground">{studioContact.phone}</dd>
              </div>
            )}
            {studioContact.address && (
              <div className="flex items-start gap-2 text-muted-foreground sm:col-span-2">
                <MapPin className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                <dt className="sr-only">{t('studioContact.addressLabel')}</dt>
                <dd className="text-foreground">{studioContact.address}</dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {/* Pricing & Deliverables Summary Cards */}
      {showDocumentContent && hasPricingCard && pricingSummary && (
        <section
          data-testid="contract-pricing-deliverables-section"
          aria-labelledby="deliverables-summary-heading"
          className="grid grid-cols-1 md:grid-cols-2 gap-4"
        >
          {/* Deliverables Card */}
          <div className="rounded-lg border border-border bg-card p-5 shadow-sm space-y-3">
            <h2
              id="deliverables-summary-heading"
              className="text-base font-semibold text-foreground flex items-center gap-2"
            >
              <PackageCheck className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
              <span>{t('summary.deliverablesTitle')}</span>
            </h2>
            {pricingSummary.packageName && (
              <p className="text-sm font-medium text-foreground">{pricingSummary.packageName}</p>
            )}
            {pricingSummary.deliverables.length > 0 && (
              <ul className="list-disc pl-5 space-y-1 text-sm text-muted-foreground">
                {pricingSummary.deliverables.map((item, idx) => (
                  <li key={`del-${String(idx)}`}>{item}</li>
                ))}
              </ul>
            )}
            {pricingSummary.addons.length > 0 && (
              <div className="pt-2 border-t border-border/50 space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('summary.addonsTitle')}
                </p>
                <ul className="list-disc pl-5 space-y-1 text-sm text-muted-foreground">
                  {pricingSummary.addons.map((addon, idx) => (
                    <li key={`addon-${String(idx)}`}>{addon}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Financial Summary Card */}
          <div className="rounded-lg border border-border bg-card p-5 shadow-sm space-y-3">
            <h2 className="text-base font-semibold text-foreground">
              {t('summary.financialTitle')}
            </h2>
            <dl className="space-y-2 text-sm">
              {pricingSummary.subtotalText && (
                <div className="flex items-center justify-between text-muted-foreground">
                  <dt>{t('summary.subtotal')}</dt>
                  <dd className="font-medium text-foreground">{pricingSummary.subtotalText}</dd>
                </div>
              )}
              {pricingSummary.isKleinunternehmer ? (
                <div className="text-xs text-muted-foreground bg-muted/40 p-2.5 rounded border border-border/40">
                  <dt className="sr-only">{t('summary.tax')}</dt>
                  <dd>
                    {pricingSummary.kleinunternehmerNotice ?? t('summary.kleinunternehmerNotice')}
                  </dd>
                </div>
              ) : (
                pricingSummary.taxText && (
                  <div className="flex items-center justify-between text-muted-foreground">
                    <dt>{t('summary.tax')}</dt>
                    <dd className="font-medium text-foreground">{pricingSummary.taxText}</dd>
                  </div>
                )
              )}
              {pricingSummary.totalText && (
                <div className="border-t border-border pt-2.5 flex items-baseline justify-between">
                  <dt className="text-base font-bold text-foreground">{t('summary.total')}</dt>
                  <dd
                    data-testid="contract-summary-total"
                    className="text-xl font-bold text-foreground"
                  >
                    {pricingSummary.totalText}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        </section>
      )}

      {/* Frozen Contract Clauses */}
      {showDocumentContent && (
        <section
          aria-labelledby="contract-clauses-heading"
          className="rounded-lg border border-border bg-card p-6 sm:p-8 shadow-sm space-y-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-3">
            <h2
              id="contract-clauses-heading"
              className="text-lg font-semibold text-foreground flex items-center gap-2"
            >
              <FileText className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
              <span>{t('clauses.heading')}</span>
            </h2>
          </div>

          <div
            data-testid="contract-clauses-body"
            lang={locale}
            className="space-y-4 text-sm leading-relaxed text-foreground min-w-0"
          >
            {bodyBlocks.map((block, idx) => {
              if (block.kind === 'h1') {
                return (
                  <h3
                    key={`blk-${String(idx)}`}
                    className="text-lg font-bold text-foreground pt-2 break-words [overflow-wrap:anywhere] hyphens-auto"
                  >
                    {block.text}
                  </h3>
                );
              }
              if (block.kind === 'h2') {
                return (
                  <h4
                    key={`blk-${String(idx)}`}
                    className="text-base font-semibold text-foreground pt-1 break-words [overflow-wrap:anywhere] hyphens-auto"
                  >
                    {block.text}
                  </h4>
                );
              }
              if (block.kind === 'list') {
                return (
                  <ul
                    key={`blk-${String(idx)}`}
                    className="list-disc pl-5 space-y-1 text-foreground"
                  >
                    {block.items.map((item, itemIdx) => (
                      <li
                        key={`item-${String(itemIdx)}`}
                        className="break-words [overflow-wrap:anywhere]"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                );
              }
              return (
                <p
                  key={`blk-${String(idx)}`}
                  className="whitespace-pre-line text-foreground break-words [overflow-wrap:anywhere]"
                >
                  {block.text}
                </p>
              );
            })}
          </div>

          {contractState.canonicalBodySha256 && (
            <div className="pt-4 border-t border-border/40 text-xs text-muted-foreground font-mono break-all">
              {t('clauses.canonicalHashLabel')}: {contractState.canonicalBodySha256}
            </div>
          )}
        </section>
      )}

      {/* Footer Studio Contact */}
      <footer className="text-center text-xs text-muted-foreground pt-4 border-t border-border/40 space-y-1">
        <p>{t('studioContact.footerNotice', { studioName: studioContact.studioName })}</p>
        {Boolean(studioContact.email ?? studioContact.phone) && (
          <p>{[studioContact.email, studioContact.phone].filter(Boolean).join(' · ')}</p>
        )}
      </footer>

      {/* Floating / Sticky Action Bar for Active Contracts */}
      {lifecycleState === 'active' && (
        <div
          data-testid="signing-action-bar"
          className="sticky bottom-4 z-30 w-full min-w-0 rounded-lg border border-border bg-card/95 backdrop-blur p-4 shadow-lg flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground truncate">{contractState.title}</p>
            <p className="text-xs text-muted-foreground">{t('actions.stickyReadyNotice')}</p>
          </div>
          <Button
            ref={triggerRef}
            type="button"
            data-testid="open-signing-modal-btn"
            onClick={controller.handleOpenModal}
            className="w-full sm:w-auto min-h-[42px] bg-primary text-primary-foreground hover:bg-primary/90 px-6 font-semibold gap-2 shadow-sm"
          >
            <FileSignature className="h-4 w-4" aria-hidden="true" />
            <span>{t('actions.signContract')}</span>
          </Button>
        </div>
      )}

      {/* Interactive Signing Ceremony Modal */}
      <SigningCeremonyModal
        isOpen={modalOpen}
        onClose={controller.handleCloseModal}
        triggerRef={triggerRef}
        contractTitle={contractState.title}
        contractNumber={contractState.contractNumber}
        isSubmitting={isSubmitting}
        serverError={serverError}
        defaultName={clientContactName}
        defaultEmail={clientContactEmail}
        initialSignatureType={initialSignatureType}
        onSubmit={controller.handleSignSubmit}
      />
    </div>
  );
}
