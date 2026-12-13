import 'server-only';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { logger } from '@/server/log';
import { formatDate } from '@/lib/formatters';
import { emailOutbox, type EmailOutboxItem } from '@/server/db/schema/email-outbox';
import { sanitizeStudioName, type RenderedEmail } from '@/server/email/templates';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

export const QUESTIONNAIRE_EMAIL_HEADERS = {
  'Auto-Submitted': 'auto-generated',
  Precedence: 'bulk',
  'X-Auto-Response-Suppress': 'All',
} as const;

/**
 * Returns RFC 3834 auto-submitted headers for questionnaire transactional notifications.
 */
export function getQuestionnaireEmailHeaders(): Record<string, string> {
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

function resolveQuestionnaireUrl(options: {
  tokenUrl?: string | null;
  token?: string | null;
  baseUrl?: string | null;
}): string {
  const safeBaseUrl = resolveBaseUrl(options.baseUrl);

  if (options.tokenUrl?.trim()) {
    const candidate = options.tokenUrl.trim();
    if (isAbsoluteHttpUrl(candidate)) {
      return candidate;
    }
    if (candidate.startsWith('/')) {
      const safePath = candidate.replaceAll(/^\/+/g, '');
      return safePath ? `${safeBaseUrl}/${safePath}` : safeBaseUrl;
    }
    return '';
  }

  if (options.token?.trim()) {
    const safeToken = options.token.trim().replaceAll(/^\/+/g, '');
    return safeToken ? `${safeBaseUrl}/q/${encodeURIComponent(safeToken)}` : '';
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

export interface QuestionnaireClientEmailPayload {
  id: string;
  title: string;
  projectTitle?: string | null;
  dueAt?: Date | string | null;
  validUntil?: Date | string | null;
  token?: string | null;
  tokenUrl?: string | null;
}

export interface RenderQuestionnaireClientEmailParams {
  questionnaire: QuestionnaireClientEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized questionnaire invitation email (en/de, zero answer PII).
 */
export function renderQuestionnaireSentEmail({
  questionnaire,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderQuestionnaireClientEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.questionnaire.sent
    : enMessages.emails.questionnaire.sent;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(
    questionnaire.title,
    isGerman ? 'Fragebogen' : 'Questionnaire',
  );
  const sanitizedProject = sanitizeSingleLine(questionnaire.projectTitle, '');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedDueAt = formatLocalizedDate(questionnaire.dueAt, activeLocale);
  const formattedValidUntil = formatLocalizedDate(questionnaire.validUntil, activeLocale);

  const formUrl = resolveQuestionnaireUrl({
    tokenUrl: questionnaire.tokenUrl,
    token: questionnaire.token,
    baseUrl,
  });

  const subject = dict.subject
    .replaceAll('{title}', sanitizedTitle)
    .replaceAll('{studioName}', sanitizedStudio)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replaceAll('{clientName}', sanitizedClient),
    '',
    dict.intro.replaceAll('{studioName}', sanitizedStudio),
    '',
    dict.questionnaireTitle.replaceAll('{title}', sanitizedTitle),
  ];

  if (sanitizedProject) {
    textLines.push(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject));
  }
  if (formattedDueAt) {
    textLines.push(dict.dueAt.replaceAll('{date}', formattedDueAt));
  }
  if (formattedValidUntil) {
    textLines.push(dict.validUntil.replaceAll('{date}', formattedValidUntil));
  }
  if (formUrl) {
    textLines.push('');
    textLines.push(dict.linkText.replaceAll('{url}', formUrl));
  }

  textLines.push('');
  textLines.push(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const ctaHtml = formUrl
    ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(formUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(dict.linkText.replaceAll('{url}', ''))} <a href="${escapeHtml(formUrl)}" style="color: #1d4ed8;">${escapeHtml(formUrl)}</a>
        </p>`
    : '';

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replaceAll('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replaceAll('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.questionnaireLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          ${
            sanitizedProject
              ? `<div style="font-size: 14px; color: #334155; margin-bottom: 4px;">${escapeHtml(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject))}</div>`
              : ''
          }
          ${
            formattedDueAt
              ? `<div style="font-size: 13px; color: #475569; margin-top: 6px;">${escapeHtml(dict.dueAt.replaceAll('{date}', formattedDueAt))}</div>`
              : ''
          }
          ${
            formattedValidUntil
              ? `<div style="font-size: 13px; color: #475569; margin-top: 4px;">${escapeHtml(dict.validUntil.replaceAll('{date}', formattedValidUntil))}</div>`
              : ''
          }
        </div>
        ${ctaHtml}
        <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio))}</p>`;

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

/**
 * Renders the localized polite questionnaire reminder email (en/de, zero answer PII).
 */
export function renderQuestionnaireReminderEmail({
  questionnaire,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderQuestionnaireClientEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.questionnaire.reminder
    : enMessages.emails.questionnaire.reminder;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(
    questionnaire.title,
    isGerman ? 'Fragebogen' : 'Questionnaire',
  );
  const sanitizedProject = sanitizeSingleLine(questionnaire.projectTitle, '');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedDueAt = formatLocalizedDate(questionnaire.dueAt, activeLocale);
  const formattedValidUntil = formatLocalizedDate(questionnaire.validUntil, activeLocale);

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const formUrl = resolveQuestionnaireUrl({
    tokenUrl: questionnaire.tokenUrl,
    token: questionnaire.token,
    baseUrl,
  });
  const displayUrl = formUrl || safeBaseUrl;

  const subject = dict.subject
    .replaceAll('{title}', sanitizedTitle)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replaceAll('{clientName}', sanitizedClient),
    '',
    dict.intro.replaceAll('{studioName}', sanitizedStudio),
    '',
    dict.questionnaireTitle.replaceAll('{title}', sanitizedTitle),
  ];

  if (sanitizedProject) {
    textLines.push(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject));
  }
  if (formattedDueAt) {
    textLines.push(dict.dueAt.replaceAll('{date}', formattedDueAt));
  }
  if (formattedValidUntil) {
    textLines.push(dict.validUntil.replaceAll('{date}', formattedValidUntil));
  }

  textLines.push('');
  textLines.push(
    formUrl
      ? dict.linkText.replaceAll('{url}', formUrl)
      : dict.portalLinkText.replaceAll('{url}', safeBaseUrl),
  );
  textLines.push('');
  textLines.push(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const linkLineText = formUrl
    ? dict.linkText.replaceAll('{url}', '')
    : dict.portalLinkText.replaceAll('{url}', '');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replaceAll('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replaceAll('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.questionnaireLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          ${
            sanitizedProject
              ? `<div style="font-size: 14px; color: #334155; margin-bottom: 4px;">${escapeHtml(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject))}</div>`
              : ''
          }
          ${
            formattedDueAt
              ? `<div style="font-size: 13px; color: #475569; margin-top: 6px;">${escapeHtml(dict.dueAt.replaceAll('{date}', formattedDueAt))}</div>`
              : ''
          }
          ${
            formattedValidUntil
              ? `<div style="font-size: 13px; color: #475569; margin-top: 4px;">${escapeHtml(dict.validUntil.replaceAll('{date}', formattedValidUntil))}</div>`
              : ''
          }
        </div>
        ${
          formUrl
            ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(formUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>`
            : ''
        }
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkLineText)} <a href="${escapeHtml(displayUrl)}" style="color: #1d4ed8;">${escapeHtml(displayUrl)}</a>
        </p>
        <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio))}</p>`;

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

export interface QuestionnaireSubmittedClientEmailPayload {
  id: string;
  title: string;
  projectTitle?: string | null;
  submittedAt?: Date | string | null;
  token?: string | null;
  tokenUrl?: string | null;
}

export interface RenderQuestionnaireSubmittedClientEmailParams {
  questionnaire: QuestionnaireSubmittedClientEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized client confirmation receipt for a submitted questionnaire (zero answer PII).
 */
export function renderQuestionnaireSubmittedClientEmail({
  questionnaire,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderQuestionnaireSubmittedClientEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.questionnaire.submittedClient
    : enMessages.emails.questionnaire.submittedClient;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(
    questionnaire.title,
    isGerman ? 'Fragebogen' : 'Questionnaire',
  );
  const sanitizedProject = sanitizeSingleLine(questionnaire.projectTitle, '');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedSubmittedAt = formatLocalizedDate(questionnaire.submittedAt, activeLocale);

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const summaryUrl = resolveQuestionnaireUrl({
    tokenUrl: questionnaire.tokenUrl,
    token: questionnaire.token,
    baseUrl,
  });
  const displayUrl = summaryUrl || safeBaseUrl;

  const subject = dict.subject
    .replaceAll('{title}', sanitizedTitle)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const textLines: string[] = [
    dict.greeting.replaceAll('{clientName}', sanitizedClient),
    '',
    dict.intro.replaceAll('{studioName}', sanitizedStudio),
    '',
    dict.questionnaireTitle.replaceAll('{title}', sanitizedTitle),
  ];

  if (sanitizedProject) {
    textLines.push(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject));
  }
  if (formattedSubmittedAt) {
    textLines.push(dict.submittedAt.replaceAll('{date}', formattedSubmittedAt));
  }

  textLines.push('');
  textLines.push(
    summaryUrl
      ? dict.linkText.replaceAll('{url}', summaryUrl)
      : dict.portalLinkText
          .replaceAll('{url}', safeBaseUrl)
          .replaceAll('{studioName}', sanitizedStudio),
  );
  textLines.push('');
  textLines.push(dict.confirmationNotice);
  textLines.push('');
  textLines.push(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio));
  textLines.push('');
  textLines.push(dict.footer);

  const linkLineText = summaryUrl
    ? dict.linkText.replaceAll('{url}', '')
    : dict.portalLinkText.replaceAll('{url}', '').replaceAll('{studioName}', sanitizedStudio);

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replaceAll('{clientName}', sanitizedClient))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.intro.replaceAll('{studioName}', sanitizedStudio))}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.questionnaireLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          ${
            sanitizedProject
              ? `<div style="font-size: 14px; color: #334155; margin-bottom: 4px;">${escapeHtml(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject))}</div>`
              : ''
          }
          ${
            formattedSubmittedAt
              ? `<div style="font-size: 13px; color: #475569; margin-top: 6px;">${escapeHtml(dict.submittedAt.replaceAll('{date}', formattedSubmittedAt))}</div>`
              : ''
          }
        </div>
        ${
          summaryUrl
            ? `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(summaryUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>`
            : ''
        }
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkLineText)} <a href="${escapeHtml(displayUrl)}" style="color: #1d4ed8;">${escapeHtml(displayUrl)}</a>
        </p>
        <div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 16px; margin: 20px 0 24px 0;">
          <p style="margin: 0; font-size: 14px; line-height: 20px; color: #065f46;">${escapeHtml(dict.confirmationNotice)}</p>
        </div>
        <p style="margin: 0; font-size: 14px; line-height: 20px; color: #475569;">${escapeHtml(dict.contactInfo.replaceAll('{studioName}', sanitizedStudio))}</p>`;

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

export interface QuestionnaireSubmittedOwnerEmailPayload {
  id: string;
  projectId: string;
  title: string;
  projectTitle?: string | null;
  submittedAt?: Date | string | null;
}

export interface RenderQuestionnaireSubmittedOwnerEmailParams {
  questionnaire: QuestionnaireSubmittedOwnerEmailPayload;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized studio owner notification for a submitted questionnaire (zero answer PII).
 */
export function renderQuestionnaireSubmittedOwnerEmail({
  questionnaire,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderQuestionnaireSubmittedOwnerEmailParams): RenderedEmail {
  const isGerman = locale?.toLowerCase().startsWith('de');
  const activeLocale = isGerman ? 'de' : 'en';
  const dict = isGerman
    ? deMessages.emails.questionnaire.submittedOwner
    : enMessages.emails.questionnaire.submittedOwner;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedTitle = sanitizeSingleLine(
    questionnaire.title,
    isGerman ? 'Fragebogen' : 'Questionnaire',
  );
  const sanitizedProject = sanitizeSingleLine(questionnaire.projectTitle, '');
  const sanitizedClient = sanitizeSingleLine(clientName, isGerman ? 'Kunde' : 'Client');
  const formattedSubmittedAt = formatLocalizedDate(questionnaire.submittedAt, activeLocale);

  const safeBaseUrl = resolveBaseUrl(baseUrl);
  const targetUrl = `${safeBaseUrl}/projects/${encodeURIComponent(questionnaire.projectId)}/questionnaires/${encodeURIComponent(questionnaire.id)}`;

  const subject = dict.subject
    .replaceAll('{title}', sanitizedTitle)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const intro = dict.intro
    .replaceAll('{title}', sanitizedTitle)
    .replaceAll('{clientName}', sanitizedClient);

  const textLines: string[] = [
    dict.greeting.replaceAll('{studioName}', sanitizedStudio),
    '',
    intro,
    '',
    dict.questionnaireTitle.replaceAll('{title}', sanitizedTitle),
  ];

  if (sanitizedProject) {
    textLines.push(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject));
  }
  textLines.push(dict.clientLabel.replaceAll('{clientName}', sanitizedClient));
  if (formattedSubmittedAt) {
    textLines.push(dict.submittedAt.replaceAll('{date}', formattedSubmittedAt));
  }

  textLines.push('');
  textLines.push(dict.linkText.replaceAll('{url}', targetUrl));
  textLines.push('');
  textLines.push(dict.footer);

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(dict.greeting.replaceAll('{studioName}', sanitizedStudio))}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.questionnaireLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedTitle)}</div>
          ${
            sanitizedProject
              ? `<div style="font-size: 14px; color: #334155; margin-bottom: 4px;">${escapeHtml(dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject))}</div>`
              : ''
          }
          <div style="font-size: 14px; color: #334155;">${escapeHtml(dict.clientLabel.replaceAll('{clientName}', sanitizedClient))}</div>
          ${
            formattedSubmittedAt
              ? `<div style="font-size: 13px; color: #475569; margin-top: 6px;">${escapeHtml(dict.submittedAt.replaceAll('{date}', formattedSubmittedAt))}</div>`
              : ''
          }
        </div>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(targetUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(dict.buttonText)}</a>
        </div>
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(dict.linkText.replaceAll('{url}', ''))} <a href="${escapeHtml(targetUrl)}" style="color: #1d4ed8;">${escapeHtml(targetUrl)}</a>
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

export type QuestionnaireOutboxKind =
  | 'questionnaire_sent'
  | 'questionnaire_reminder'
  | 'questionnaire_submitted_client'
  | 'questionnaire_submitted_owner';

export interface EnqueueQuestionnaireEmailParams {
  questionnaireId: string;
  kind: QuestionnaireOutboxKind;
  tx?: DbClient;
}

/**
 * Enqueues a questionnaire transactional email in `email_outbox` with zero copied PII
 * (`recipient: null`, `payload: null`). Contact email and active token are resolved at send time.
 */
export async function enqueueQuestionnaireEmail({
  questionnaireId,
  kind,
  tx = defaultDb,
}: EnqueueQuestionnaireEmailParams): Promise<EmailOutboxItem> {
  const now = new Date();
  const [created] = await tx
    .insert(emailOutbox)
    .values({
      id: generateUuidV7(),
      kind,
      questionnaireId,
      recipient: null,
      payload: null,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to enqueue questionnaire email outbox record');
  }

  logger.info(
    {
      questionnaireId,
      outboxId: created.id,
      kind,
    },
    'Questionnaire transactional email enqueued',
  );

  return created;
}

/**
 * Enqueues both client receipt and studio owner notification emails upon questionnaire submission.
 * Stores zero copied PII (`recipient: null`, `payload: null`).
 */
export async function enqueueQuestionnaireSubmittedEmails(
  questionnaireId: string,
  tx: DbClient = defaultDb,
): Promise<{ clientItem: EmailOutboxItem; ownerItem: EmailOutboxItem }> {
  const clientItem = await enqueueQuestionnaireEmail({
    questionnaireId,
    kind: 'questionnaire_submitted_client',
    tx,
  });

  const ownerItem = await enqueueQuestionnaireEmail({
    questionnaireId,
    kind: 'questionnaire_submitted_owner',
    tx,
  });

  return { clientItem, ownerItem };
}
