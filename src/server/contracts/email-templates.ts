import 'server-only';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { logger } from '@/server/log';
import { formatDate } from '@/lib/formatters';
import { emailOutbox, type EmailOutboxItem } from '@/server/db/schema/email-outbox';
import { sanitizeStudioName, type RenderedEmail } from '@/server/email/templates';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

export const CONTRACT_EMAIL_HEADERS = {
  'Auto-Submitted': 'auto-generated',
  Precedence: 'bulk',
  'X-Auto-Response-Suppress': 'All',
} as const;

/**
 * Returns RFC 3834 auto-submitted headers for contract transactional notifications.
 */
export function getContractEmailHeaders(): Record<string, string> {
  return {
    'Auto-Submitted': 'auto-generated',
    Precedence: 'bulk',
    'X-Auto-Response-Suppress': 'All',
  };
}

function sanitizeSingleLine(input?: string | null, fallback = ''): string {
  if (!input || typeof input !== 'string') {
    return fallback;
  }
  return input.replaceAll(/[\r\n\x00]+/g, ' ').trim() || fallback;
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isAbsoluteHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveBaseUrl(baseUrl?: string | null): string {
  const raw = baseUrl?.trim()
    ? baseUrl.trim()
    : (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000');
  const trimmed = raw.replaceAll(/\/+$/g, '');
  return isAbsoluteHttpUrl(trimmed) ? trimmed : 'http://localhost:3000';
}

function resolveContractUrl(options: {
  tokenUrl?: string | null;
  token?: string | null;
  suffix?: string;
  baseUrl?: string | null;
}): string {
  const safeBaseUrl = resolveBaseUrl(options.baseUrl);
  const suffix = options.suffix ?? '';

  if (options.tokenUrl?.trim()) {
    const candidate = options.tokenUrl.trim();
    if (isAbsoluteHttpUrl(candidate)) {
      return candidate;
    }
    if (candidate.startsWith('/')) {
      const safePath = candidate.replaceAll(/^\/+/g, '');
      return safePath ? `${safeBaseUrl}/${safePath}` : safeBaseUrl;
    }
    // Reject non-http schemes such as javascript: or data:
    return '';
  }

  if (options.token?.trim()) {
    const safeToken = options.token.trim().replaceAll(/^\/+/g, '');
    return safeToken ? `${safeBaseUrl}/c/${encodeURIComponent(safeToken)}${suffix}` : '';
  }

  return '';
}

function formatLocalizedDate(value: Date | string | null | undefined, locale: 'en' | 'de'): string {
  if (!value) return '';
  const dateObj = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dateObj.getTime())) return '';
  return formatDate(dateObj, locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function wrapEmailHtml(params: {
  locale: 'en' | 'de';
  subject: string;
  studioName: string;
  bodyHtml: string;
  footer: string;
}): string {
  return `<!DOCTYPE html>
<html lang="${params.locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(params.subject)}</title>
</head>
<body style="margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden;">
    <tr>
      <td style="padding: 32px 32px 16px 32px;">
        <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #0f172a;">${escapeHtml(params.studioName)}</h2>
        ${params.bodyHtml}
      </td>
    </tr>
    <tr>
      <td style="padding: 16px 32px 24px 32px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; text-align: center;">
        ${escapeHtml(params.footer)}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface ContractSentEmailPayload {
  id: string;
  contractNumber: string;
  title: string;
  validUntil?: Date | string | null;
  token?: string | null;
  tokenUrl?: string | null;
}

export interface RenderContractSentEmailParams {
  contract: ContractSentEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized contract signing invitation email (en/de, plain-text + semantic HTML, tracking-free).
 */
export function renderContractSentEmail({
  contract,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderContractSentEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman ? deMessages.emails.contract.sent : enMessages.emails.contract.sent;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(contract.title, isGerman ? 'Vertrag' : 'Contract');
  const sanitizedNumber = sanitizeSingleLine(contract.contractNumber, 'CTR');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedValidUntil = formatLocalizedDate(contract.validUntil, activeLocale);

  const signingUrl = resolveContractUrl({
    tokenUrl: contract.tokenUrl,
    token: contract.token,
    baseUrl,
  });

  const subject = dict.subject
    .replace('{title}', sanitizedTitle)
    .replace('{contractNumber}', sanitizedNumber)
    .replace('{studioName}', sanitizedStudio)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replace('{clientName}', sanitizedClient),
    '',
    dict.intro.replace('{studioName}', sanitizedStudio),
    '',
    dict.contractTitle.replace('{title}', sanitizedTitle),
    dict.contractNumber.replace('{contractNumber}', sanitizedNumber),
  ];

  if (formattedValidUntil) {
    textLines.push(dict.validUntil.replace('{date}', formattedValidUntil));
  }

  if (signingUrl) {
    textLines.push('');
    textLines.push(dict.linkText.replace('{url}', signingUrl));
  }

  textLines.push('');
  textLines.push(dict.contactInfo.replace('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const ctaHtml = signingUrl
    ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(signingUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(dict.linkText.replace('{url}', ''))} <a href="${escapeHtml(signingUrl)}" style="color: #1d4ed8;">${escapeHtml(signingUrl)}</a>
        </p>`
    : '';

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replace('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replace('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.contractLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          <div style="font-size: 14px; color: #334155;">${escapeHtml(dict.contractNumber.replace('{contractNumber}', sanitizedNumber))}</div>
          ${
            formattedValidUntil
              ? `<div style="font-size: 13px; color: #475569; margin-top: 8px;">${escapeHtml(dict.validUntil.replace('{date}', formattedValidUntil))}</div>`
              : ''
          }
        </div>
        ${ctaHtml}
        <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replace('{studioName}', sanitizedStudio))}</p>`;

  return {
    subject,
    text: textLines.join('\n'),
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface RenderContractReminderEmailParams {
  contract: ContractSentEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized polite contract signing reminder email (en/de, plain-text + semantic HTML).
 */
export function renderContractReminderEmail({
  contract,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderContractReminderEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman ? deMessages.emails.contract.reminder : enMessages.emails.contract.reminder;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(contract.title, isGerman ? 'Vertrag' : 'Contract');
  const sanitizedNumber = sanitizeSingleLine(contract.contractNumber, 'CTR');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedValidUntil = formatLocalizedDate(contract.validUntil, activeLocale);

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const signingUrl = resolveContractUrl({
    tokenUrl: contract.tokenUrl,
    token: contract.token,
    baseUrl,
  });
  const displayUrl = signingUrl || safeBaseUrl;

  const subject = dict.subject
    .replace('{title}', sanitizedTitle)
    .replace('{contractNumber}', sanitizedNumber)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replace('{clientName}', sanitizedClient),
    '',
    dict.intro.replace('{studioName}', sanitizedStudio),
    '',
    dict.contractTitle.replace('{title}', sanitizedTitle),
    dict.contractNumber.replace('{contractNumber}', sanitizedNumber),
  ];

  if (formattedValidUntil) {
    textLines.push(dict.validUntil.replace('{date}', formattedValidUntil));
  }

  textLines.push('');
  textLines.push(
    signingUrl
      ? dict.linkText.replace('{url}', signingUrl)
      : dict.portalLinkText.replace('{url}', safeBaseUrl),
  );
  textLines.push('');
  textLines.push(dict.contactInfo.replace('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const linkLineText = signingUrl
    ? dict.linkText.replace('{url}', '')
    : dict.portalLinkText.replace('{url}', '');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replace('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replace('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.contractLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          <div style="font-size: 14px; color: #334155;">${escapeHtml(dict.contractNumber.replace('{contractNumber}', sanitizedNumber))}</div>
          ${
            formattedValidUntil
              ? `<div style="font-size: 13px; color: #475569; margin-top: 8px;">${escapeHtml(dict.validUntil.replace('{date}', formattedValidUntil))}</div>`
              : ''
          }
        </div>
        ${
          signingUrl
            ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(signingUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>`
            : ''
        }
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkLineText)} <a href="${escapeHtml(displayUrl)}" style="color: #1d4ed8;">${escapeHtml(displayUrl)}</a>
        </p>
        <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replace('{studioName}', sanitizedStudio))}</p>`;

  return {
    subject,
    text: textLines.join('\n'),
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface ContractSignedClientEmailPayload {
  id: string;
  contractNumber: string;
  title: string;
  signedAt?: Date | string | null;
  token?: string | null;
  tokenUrl?: string | null;
}

export interface RenderContractSignedClientEmailParams {
  contract: ContractSignedClientEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized client confirmation receipt for a fully executed contract (en/de).
 */
export function renderContractSignedClientEmail({
  contract,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderContractSignedClientEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.contract.signedClient
    : enMessages.emails.contract.signedClient;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(contract.title, isGerman ? 'Vertrag' : 'Contract');
  const sanitizedNumber = sanitizeSingleLine(contract.contractNumber, 'CTR');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedSignedAt = formatLocalizedDate(contract.signedAt, activeLocale);

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const downloadUrl = resolveContractUrl({
    tokenUrl: contract.tokenUrl,
    token: contract.token,
    suffix: '/pdf',
    baseUrl,
  });
  const displayUrl = downloadUrl || safeBaseUrl;

  const subject = dict.subject
    .replace('{title}', sanitizedTitle)
    .replace('{contractNumber}', sanitizedNumber)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replace('{clientName}', sanitizedClient),
    '',
    dict.intro.replace('{studioName}', sanitizedStudio),
    '',
    dict.contractTitle.replace('{title}', sanitizedTitle),
    dict.contractNumber.replace('{contractNumber}', sanitizedNumber),
  ];

  if (formattedSignedAt) {
    textLines.push(dict.signedAt.replace('{date}', formattedSignedAt));
  }

  textLines.push('');
  textLines.push(
    downloadUrl
      ? dict.linkText.replace('{url}', downloadUrl)
      : dict.portalLinkText.replace('{url}', safeBaseUrl).replace('{studioName}', sanitizedStudio),
  );
  textLines.push('');
  textLines.push(dict.sealedNotice);
  textLines.push('');
  textLines.push(dict.contactInfo.replace('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const linkLineText = downloadUrl
    ? dict.linkText.replace('{url}', '')
    : dict.portalLinkText.replace('{url}', '').replace('{studioName}', sanitizedStudio);

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replace('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replace('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.contractLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          <div style="font-size: 14px; color: #334155;">${escapeHtml(dict.contractNumber.replace('{contractNumber}', sanitizedNumber))}</div>
          ${
            formattedSignedAt
              ? `<div style="font-size: 13px; color: #475569; margin-top: 8px;">${escapeHtml(dict.signedAt.replace('{date}', formattedSignedAt))}</div>`
              : ''
          }
        </div>
        ${
          downloadUrl
            ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(downloadUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>`
            : ''
        }
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkLineText)} <a href="${escapeHtml(displayUrl)}" style="color: #1d4ed8;">${escapeHtml(displayUrl)}</a>
        </p>
        <div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 16px; margin: 20px 0 24px 0;">
          <p style="margin: 0; font-size: 14px; line-height: 20px; color: #065f46;">${escapeHtml(dict.sealedNotice)}</p>
        </div>
        <p style="margin: 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replace('{studioName}', sanitizedStudio))}</p>`;

  return {
    subject,
    text: textLines.join('\n'),
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface ContractSignedOwnerEmailPayload {
  id: string;
  projectId: string;
  contractNumber: string;
  title: string;
  status?: string;
}

export interface RenderContractSignedOwnerEmailParams {
  contract: ContractSignedOwnerEmailPayload;
  countersignaturePending?: boolean;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized studio owner notification for contract execution or pending countersignature (en/de).
 */
export function renderContractSignedOwnerEmail({
  contract,
  countersignaturePending,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderContractSignedOwnerEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.contract.signedOwner
    : enMessages.emails.contract.signedOwner;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(contract.title, isGerman ? 'Vertrag' : 'Contract');
  const sanitizedNumber = sanitizeSingleLine(contract.contractNumber, 'CTR');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const needsCountersign = countersignaturePending ?? contract.status === 'signed_by_client';

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const projectUrl = `${safeBaseUrl}/projects/${encodeURIComponent(contract.projectId)}`;
  const targetUrl = needsCountersign
    ? `${projectUrl}/contracts/${encodeURIComponent(contract.id)}`
    : projectUrl;

  const subjectTemplate = needsCountersign ? dict.subjectCountersignNeeded : dict.subjectSigned;
  const introTemplate = needsCountersign ? dict.introCountersignNeeded : dict.introSigned;
  const buttonText = needsCountersign ? dict.buttonTextCountersignNeeded : dict.buttonText;
  const linkTextTemplate = needsCountersign ? dict.linkTextCountersignNeeded : dict.linkText;

  const subject = subjectTemplate
    .replace('{title}', sanitizedTitle)
    .replace('{contractNumber}', sanitizedNumber)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const intro = introTemplate
    .replace('{title}', sanitizedTitle)
    .replace('{contractNumber}', sanitizedNumber)
    .replace('{clientName}', sanitizedClient);

  const textLines: string[] = [
    dict.greeting.replace('{studioName}', sanitizedStudio),
    '',
    intro,
    '',
    dict.contractTitle.replace('{title}', sanitizedTitle),
    dict.contractNumber.replace('{contractNumber}', sanitizedNumber),
    dict.clientLabel.replace('{clientName}', sanitizedClient),
    '',
    linkTextTemplate.replace('{url}', targetUrl),
    '',
    dict.footer,
  ];

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replace('{studioName}', sanitizedStudio))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.contractLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          <div style="font-size: 14px; color: #334155; margin-bottom: 4px;">${escapeHtml(dict.contractNumber.replace('{contractNumber}', sanitizedNumber))}</div>
          <div style="font-size: 14px; color: #334155;">${escapeHtml(dict.clientLabel.replace('{clientName}', sanitizedClient))}</div>
        </div>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(targetUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(buttonText)}</a>
        </div>
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkTextTemplate.replace('{url}', ''))} <a href="${escapeHtml(targetUrl)}" style="color: #1d4ed8;">${escapeHtml(targetUrl)}</a>
        </p>`;

  return {
    subject,
    text: textLines.join('\n'),
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export type ContractOutboxKind =
  'contract_sent' | 'contract_reminder' | 'contract_signed_client' | 'contract_signed_owner';

export interface EnqueueContractEmailParams {
  contractId: string;
  kind: ContractOutboxKind;
  payload?: Record<string, unknown> | null;
  tx?: DbClient;
}

/**
 * Enqueues a contract transactional email in `email_outbox` with zero client PII and zero raw secrets.
 * Recipient email and commission metadata are resolved from PostgreSQL at delivery time.
 */
export async function enqueueContractEmail({
  contractId,
  kind,
  payload = null,
  tx = defaultDb,
}: EnqueueContractEmailParams): Promise<EmailOutboxItem> {
  const now = new Date();
  const [created] = await tx
    .insert(emailOutbox)
    .values({
      id: generateUuidV7(),
      kind,
      contractId,
      recipient: null,
      payload,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to enqueue contract email outbox record');
  }

  logger.info(
    {
      contractId,
      outboxId: created.id,
      kind,
    },
    'Contract transactional email enqueued',
  );

  return created;
}

/**
 * Enqueues both client confirmation and owner notification emails upon contract execution.
 * Stores zero client PII in outbox rows.
 */
export async function enqueueContractSignedEmails(
  contractId: string,
  tx: DbClient = defaultDb,
  options?: { encryptedToken?: string | null },
): Promise<{ clientItem: EmailOutboxItem; ownerItem: EmailOutboxItem }> {
  const clientPayload = options?.encryptedToken ? { encryptedToken: options.encryptedToken } : null;

  const clientItem = await enqueueContractEmail({
    contractId,
    kind: 'contract_signed_client',
    payload: clientPayload,
    tx,
  });

  const ownerItem = await enqueueContractEmail({
    contractId,
    kind: 'contract_signed_owner',
    payload: null,
    tx,
  });

  return { clientItem, ownerItem };
}
