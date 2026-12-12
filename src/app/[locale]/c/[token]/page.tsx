import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { eq, asc, desc } from 'drizzle-orm';
import { ShieldAlert } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { db } from '@/server/db/client';
import { routing } from '@/i18n/routing';
import { resolveClientIp } from '@/server/http/client-ip';
import { checkContractRateLimit, consumeContractRateLimit } from '@/server/auth/rate-limiter';
import { contracts } from '@/server/db/schema/contracts';
import { clientContacts } from '@/server/db/schema/clients';
import { getStudioSettings } from '@/server/settings/repo';
import { hashContractToken } from '@/server/contracts/token';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';
import { PublicContractView } from '@/components/contracts/public-contract-view';
import {
  extractContractPricingSummary,
  resolveContractLifecycleState,
  type PublicContractData,
  type PublicContractStudioContact,
} from '@/components/contracts/public-contract-helpers';

export const dynamic = 'force-dynamic';

interface ContractPageProps {
  params: Promise<{ locale: string; token: string }>;
}

export async function generateMetadata({ params }: ContractPageProps): Promise<Metadata> {
  const { locale, token } = await params;
  const safeLocale = routing.locales.includes(locale as 'en' | 'de')
    ? locale
    : routing.defaultLocale;

  let studioName = 'Ownlight Studio';
  try {
    const settings = await getStudioSettings();
    if (settings.studio_name) {
      studioName = settings.studio_name;
    }
  } catch {
    studioName = 'Ownlight Studio';
  }

  let genericTitle = safeLocale === 'de' ? 'Vertragsvereinbarung' : 'Contract Agreement';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'contracts.client_signing' });
    genericTitle = t('pageTitle');
  } catch {
    // Fallback when translation context is unavailable
  }

  let title = `${genericTitle} | ${studioName}`;

  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside request context
  }

  try {
    const rateCheck = await checkContractRateLimit(clientIp);
    if (rateCheck.allowed) {
      const tokenHash = hashContractToken(token);
      const [contract] = await db
        .select({
          title: contracts.title,
          status: contracts.status,
          tokenRevokedAt: contracts.tokenRevokedAt,
          validUntil: contracts.validUntil,
        })
        .from(contracts)
        .where(eq(contracts.tokenHash, tokenHash))
        .limit(1);

      if (contract) {
        const lifecycle = resolveContractLifecycleState({
          status: contract.status,
          tokenRevokedAt: contract.tokenRevokedAt,
          validUntil: contract.validUntil,
        });
        if (lifecycle === 'active' || lifecycle === 'signed_by_client' || lifecycle === 'signed') {
          title = `${contract.title} | ${studioName}`;
        }
      }
    }
  } catch {
    // Fail closed: keep generic localized metadata title on rate-limit error or lookup error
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
 * Public Cookieless Client Contract Signing Page at /[locale]/c/[token] (TASK-0070 / ADR-0019 §5).
 * Accessible via /c/[token] (locale-negotiated) and /[locale]/c/[token].
 */
export default async function PublicContractPage({ params }: ContractPageProps) {
  const { locale, token } = await params;

  if (!routing.locales.includes(locale as 'en' | 'de')) {
    notFound();
  }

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
    const rateCheck = await consumeContractRateLimit(clientIp);
    if (!rateCheck.allowed) {
      isRateLimited = true;
    }
  } catch {
    isRateLimitError = true;
  }

  const t = await getTranslations({ locale, namespace: 'contracts.client_signing' });

  if (isRateLimited) {
    return (
      <div
        className="mx-auto max-w-md px-4 py-16 text-center space-y-4"
        data-testid="rate-limit-exceeded"
      >
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold text-foreground">{t('rateLimit.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('rateLimit.message')}</p>
      </div>
    );
  }

  if (isRateLimitError) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center space-y-4">
        <h1 className="text-xl font-bold text-foreground">{t('serviceUnavailable.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('serviceUnavailable.message')}</p>
      </div>
    );
  }

  const settings = await getStudioSettings();
  const formattedStudioAddress = [
    settings.studio_address_line1,
    settings.studio_address_line2,
    [settings.studio_postal_code, settings.studio_city].filter(Boolean).join(' '),
    settings.studio_country_code,
  ]
    .filter((part) => Boolean(part?.trim()))
    .join(', ');

  const studioContact: PublicContractStudioContact = {
    studioName: settings.studio_name,
    email: settings.studio_email ?? null,
    phone: settings.studio_phone ?? null,
    address: formattedStudioAddress || null,
    countersignatureMode:
      settings.contract_countersignature_mode === 'explicit' ? 'explicit' : 'pre_signed',
    signatoryName: settings.contract_signatory_name ?? null,
    signatoryTitle: settings.contract_signatory_title ?? null,
  };

  const tokenHash = hashContractToken(token);
  const [contractRow] = await db
    .select({
      id: contracts.id,
      projectId: contracts.projectId,
      clientId: contracts.clientId,
      contractNumber: contracts.contractNumber,
      title: contracts.title,
      locale: contracts.locale,
      status: contracts.status,
      renderedBody: contracts.renderedBody,
      mergeValuesSnapshot: contracts.mergeValuesSnapshot,
      canonicalBodySha256: contracts.canonicalBodySha256,
      sentAt: contracts.sentAt,
      validUntil: contracts.validUntil,
      tokenRevokedAt: contracts.tokenRevokedAt,
      clientSignedAt: contracts.clientSignedAt,
      clientSignerName: contracts.clientSignerName,
      clientSignerEmail: contracts.clientSignerEmail,
      clientSignatureType: contracts.clientSignatureType,
      studioSignedAt: contracts.studioSignedAt,
      studioSignerName: contracts.studioSignerName,
      studioSignerTitle: contracts.studioSignerTitle,
      pdfSha256: contracts.pdfSha256,
    })
    .from(contracts)
    .where(eq(contracts.tokenHash, tokenHash))
    .limit(1);

  if (!contractRow) {
    return (
      <PublicContractView
        contract={null}
        studioContact={studioContact}
        pricingSummary={null}
        token={token}
        locale={locale}
      />
    );
  }

  const resolvedLifecycle = resolveContractLifecycleState({
    status: contractRow.status,
    tokenRevokedAt: contractRow.tokenRevokedAt,
    validUntil: contractRow.validUntil,
  });

  const isTokenRevealingAllowed =
    resolvedLifecycle === 'active' ||
    resolvedLifecycle === 'signed_by_client' ||
    resolvedLifecycle === 'signed';

  let clientContactName = contractRow.clientSignerName ?? '';
  let clientContactEmail = contractRow.clientSignerEmail ?? '';
  let pricingSummary = null;

  if (isTokenRevealingAllowed) {
    if (!clientContactName || !clientContactEmail) {
      const [contact] = await db
        .select({
          givenName: clientContacts.givenName,
          familyName: clientContacts.familyName,
          email: clientContacts.email,
        })
        .from(clientContacts)
        .where(eq(clientContacts.clientId, contractRow.clientId))
        .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
        .limit(1);

      if (contact) {
        const fullName = [contact.givenName, contact.familyName].filter(Boolean).join(' ').trim();
        if (!clientContactName && fullName) clientContactName = fullName;
        if (!clientContactEmail && contact.email) clientContactEmail = contact.email;
      }
    }

    const acceptedProposal = await getAcceptedProposalForProject(contractRow.projectId, db);
    pricingSummary = extractContractPricingSummary(
      contractRow.mergeValuesSnapshot,
      acceptedProposal,
      locale,
      {
        isKleinunternehmer: settings.is_kleinunternehmer,
        kleinunternehmerNotice: settings.kleinunternehmer_notice ?? null,
      },
    );
  }

  const publicContract: PublicContractData = {
    id: contractRow.id,
    contractNumber: contractRow.contractNumber,
    title: isTokenRevealingAllowed ? contractRow.title : '',
    locale: contractRow.locale,
    status: contractRow.status,
    renderedBody: isTokenRevealingAllowed ? contractRow.renderedBody : '',
    canonicalBodySha256: isTokenRevealingAllowed ? contractRow.canonicalBodySha256 : '',
    sentAt: contractRow.sentAt ? contractRow.sentAt.toISOString() : null,
    validUntil: contractRow.validUntil ? contractRow.validUntil.toISOString() : null,
    tokenRevokedAt: contractRow.tokenRevokedAt ? contractRow.tokenRevokedAt.toISOString() : null,
    clientSignedAt:
      isTokenRevealingAllowed && contractRow.clientSignedAt
        ? contractRow.clientSignedAt.toISOString()
        : null,
    clientSignerName: isTokenRevealingAllowed ? contractRow.clientSignerName : null,
    clientSignerEmail: isTokenRevealingAllowed ? contractRow.clientSignerEmail : null,
    clientSignatureType: isTokenRevealingAllowed ? contractRow.clientSignatureType : null,
    studioSignedAt:
      isTokenRevealingAllowed && contractRow.studioSignedAt
        ? contractRow.studioSignedAt.toISOString()
        : null,
    studioSignerName: isTokenRevealingAllowed ? contractRow.studioSignerName : null,
    studioSignerTitle: isTokenRevealingAllowed ? contractRow.studioSignerTitle : null,
    pdfSha256: isTokenRevealingAllowed ? contractRow.pdfSha256 : null,
  };

  return (
    <PublicContractView
      contract={publicContract}
      studioContact={studioContact}
      pricingSummary={pricingSummary}
      token={token}
      locale={locale}
      clientContactName={clientContactName}
      clientContactEmail={clientContactEmail}
    />
  );
}
