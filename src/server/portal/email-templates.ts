import 'server-only';
import { escapeHtml } from '@/lib/contracts/merge-tokens';
import { sanitizeSingleLine, wrapEmailHtml } from '@/lib/email/template-renderer';
import { sanitizeStudioName, type RenderedEmail } from '@/server/email/templates';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

/**
 * Returns RFC 3834 auto-submitted headers for client portal transactional notifications.
 */
export function getPortalEmailHeaders(): Record<string, string> {
  return {
    'Auto-Submitted': 'auto-generated',
    Precedence: 'bulk',
    'X-Auto-Response-Suppress': 'All',
  };
}

function isAbsoluteHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function resolvePortalBaseUrl(baseUrl?: string | null): string {
  const raw = baseUrl?.trim()
    ? baseUrl.trim()
    : (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000');
  const trimmed = raw.replaceAll(/\/+$/g, '');
  return isAbsoluteHttpUrl(trimmed) ? trimmed : 'http://localhost:3000';
}

function resolveActiveLocale(locale?: string | null): 'en' | 'de' {
  return locale?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

function buildPortalCtaHtml(buttonText: string, linkPrefix: string, targetUrl: string): string {
  return `<div style="text-align: center; margin: 32px 0;">
          <a href="${escapeHtml(targetUrl)}" style="display: inline-block; padding: 12px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">${escapeHtml(buttonText)}</a>
        </div>
        <p style="font-size: 13px; line-height: 20px; color: #475569; word-break: break-all;">
          ${escapeHtml(linkPrefix)} <a href="${escapeHtml(targetUrl)}" style="color: #1d4ed8;">${escapeHtml(targetUrl)}</a>
        </p>`;
}

export interface RenderPortalInviteEmailParams {
  portalToken: string;
  projectTitle?: string | null;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized client portal invitation email (en/de, plain-text + tracking-free HTML).
 */
export function renderPortalInviteEmail({
  portalToken,
  projectTitle,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderPortalInviteEmailParams): RenderedEmail {
  const activeLocale = resolveActiveLocale(locale);
  const dict =
    activeLocale === 'de' ? deMessages.emails.portal.invite : enMessages.emails.portal.invite;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedProject = sanitizeSingleLine(
    projectTitle,
    activeLocale === 'de' ? 'Ihr Projekt' : 'Your Project',
  );
  const sanitizedClient = sanitizeSingleLine(
    clientName,
    activeLocale === 'de' ? 'Kunde' : 'Client',
  );
  const safeBaseUrl = resolvePortalBaseUrl(baseUrl);
  const portalUrl = `${safeBaseUrl}/${activeLocale}/portal/${encodeURIComponent(portalToken.trim())}`;

  const subject = dict.subject
    .replaceAll('{projectTitle}', sanitizedProject)
    .replaceAll('{studioName}', sanitizedStudio)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const greeting = dict.greeting.replaceAll('{clientName}', sanitizedClient);
  const intro = dict.intro.replaceAll('{studioName}', sanitizedStudio);
  const projectLine = dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject);
  const contactInfo = dict.contactInfo.replaceAll('{studioName}', sanitizedStudio);

  const text = [
    greeting,
    '',
    intro,
    '',
    projectLine,
    '',
    dict.linkText.replaceAll('{url}', portalUrl),
    '',
    contactInfo,
    '',
    dict.footer,
  ].join('\n');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(greeting)}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.portalLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a;">${escapeHtml(sanitizedProject)}</div>
        </div>
        ${buildPortalCtaHtml(dict.buttonText, dict.linkText.replaceAll('{url}', ''), portalUrl)}
        <p style="font-size: 14px; line-height: 20px; color: #475569; margin-top: 24px;">${escapeHtml(contactInfo)}</p>`;

  return {
    subject,
    text,
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface RenderPortalMagicLinkEmailParams {
  magicToken: string;
  projectTitle?: string | null;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized single-use 15-minute magic-link email (en/de, plain-text + tracking-free HTML).
 */
export function renderPortalMagicLinkEmail({
  magicToken,
  projectTitle,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderPortalMagicLinkEmailParams): RenderedEmail {
  const activeLocale = resolveActiveLocale(locale);
  const dict =
    activeLocale === 'de' ? deMessages.emails.portal.magicLink : enMessages.emails.portal.magicLink;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedProject = sanitizeSingleLine(
    projectTitle,
    activeLocale === 'de' ? 'Ihr Projekt' : 'Your Project',
  );
  const sanitizedClient = sanitizeSingleLine(
    clientName,
    activeLocale === 'de' ? 'Kunde' : 'Client',
  );
  const safeBaseUrl = resolvePortalBaseUrl(baseUrl);
  const magicUrl = `${safeBaseUrl}/${activeLocale}/portal/access/${encodeURIComponent(magicToken.trim())}`;

  const subject = dict.subject
    .replaceAll('{studioName}', sanitizedStudio)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const greeting = dict.greeting.replaceAll('{clientName}', sanitizedClient);
  const intro = dict.intro.replaceAll('{studioName}', sanitizedStudio);
  const projectLine = dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject);

  const text = [
    greeting,
    '',
    intro,
    '',
    projectLine,
    dict.expiryNotice,
    '',
    dict.linkText.replaceAll('{url}', magicUrl),
    '',
    dict.ignoreNotice,
    '',
    dict.footer,
  ].join('\n');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(greeting)}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.portalLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedProject)}</div>
          <div style="font-size: 13px; color: #475569;">${escapeHtml(dict.expiryNotice)}</div>
        </div>
        ${buildPortalCtaHtml(dict.buttonText, dict.linkText.replaceAll('{url}', ''), magicUrl)}
        <p style="font-size: 13px; line-height: 20px; color: #64748b; margin-top: 24px;">${escapeHtml(dict.ignoreNotice)}</p>`;

  return {
    subject,
    text,
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface RenderPortalMessageClientEmailParams {
  portalToken: string;
  projectId: string;
  projectTitle?: string | null;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized client notification for a new studio message.
 * Strictly omits all raw message body text (zero PII/body leakage over SMTP).
 */
export function renderPortalMessageClientEmail({
  portalToken,
  projectTitle,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderPortalMessageClientEmailParams): RenderedEmail {
  const activeLocale = resolveActiveLocale(locale);
  const dict =
    activeLocale === 'de'
      ? deMessages.emails.portal.messageClient
      : enMessages.emails.portal.messageClient;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedProject = sanitizeSingleLine(
    projectTitle,
    activeLocale === 'de' ? 'Ihr Projekt' : 'Your Project',
  );
  const sanitizedClient = sanitizeSingleLine(
    clientName,
    activeLocale === 'de' ? 'Kunde' : 'Client',
  );
  const safeBaseUrl = resolvePortalBaseUrl(baseUrl);
  const portalUrl = `${safeBaseUrl}/${activeLocale}/portal/${encodeURIComponent(portalToken.trim())}`;

  const subject = dict.subject
    .replaceAll('{studioName}', sanitizedStudio)
    .replaceAll('{projectTitle}', sanitizedProject)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const greeting = dict.greeting.replaceAll('{clientName}', sanitizedClient);
  const intro = dict.intro.replaceAll('{studioName}', sanitizedStudio);
  const projectLine = dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject);
  const contactInfo = dict.contactInfo.replaceAll('{studioName}', sanitizedStudio);

  const text = [
    greeting,
    '',
    intro,
    '',
    projectLine,
    dict.privacyNotice,
    '',
    dict.linkText.replaceAll('{url}', portalUrl),
    '',
    contactInfo,
    '',
    dict.footer,
  ].join('\n');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(greeting)}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.portalLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedProject)}</div>
          <div style="font-size: 13px; color: #475569;">${escapeHtml(dict.privacyNotice)}</div>
        </div>
        ${buildPortalCtaHtml(dict.buttonText, dict.linkText.replaceAll('{url}', ''), portalUrl)}
        <p style="font-size: 14px; line-height: 20px; color: #475569; margin-top: 24px;">${escapeHtml(contactInfo)}</p>`;

  return {
    subject,
    text,
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}

export interface RenderPortalMessageOwnerEmailParams {
  projectId: string;
  projectTitle?: string | null;
  clientName?: string | null;
  studioName?: string | null;
  locale?: string | null;
  baseUrl?: string | null;
}

/**
 * Renders the localized studio owner notification for a new client portal message.
 * Strictly omits all raw message body text (zero PII/body leakage over SMTP).
 */
export function renderPortalMessageOwnerEmail({
  projectId,
  projectTitle,
  clientName,
  studioName,
  locale = 'en',
  baseUrl,
}: RenderPortalMessageOwnerEmailParams): RenderedEmail {
  const activeLocale = resolveActiveLocale(locale);
  const dict =
    activeLocale === 'de'
      ? deMessages.emails.portal.messageOwner
      : enMessages.emails.portal.messageOwner;

  const sanitizedStudio = sanitizeStudioName(studioName);
  const sanitizedProject = sanitizeSingleLine(
    projectTitle,
    activeLocale === 'de' ? 'Projekt' : 'Project',
  );
  const sanitizedClient = sanitizeSingleLine(
    clientName,
    activeLocale === 'de' ? 'Kunde' : 'Client',
  );
  const safeBaseUrl = resolvePortalBaseUrl(baseUrl);
  const projectUrl = `${safeBaseUrl}/projects/${encodeURIComponent(projectId.trim())}`;

  const subject = dict.subject
    .replaceAll('{projectTitle}', sanitizedProject)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .trim();

  const greeting = dict.greeting.replaceAll('{studioName}', sanitizedStudio);
  const intro = dict.intro
    .replaceAll('{clientName}', sanitizedClient)
    .replaceAll('{projectTitle}', sanitizedProject);
  const projectLine = dict.projectLabel.replaceAll('{projectTitle}', sanitizedProject);
  const clientLine = dict.clientLabel.replaceAll('{clientName}', sanitizedClient);

  const text = [
    greeting,
    '',
    intro,
    '',
    projectLine,
    clientLine,
    dict.privacyNotice,
    '',
    dict.linkText.replaceAll('{url}', projectUrl),
    '',
    dict.footer,
  ].join('\n');

  const bodyHtml = `
        <p style="margin: 0 0 12px 0; font-size: 16px; line-height: 24px;">${escapeHtml(greeting)}</p>
        <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 24px;">${escapeHtml(intro)}</p>
        <div style="background-color: #f1f5f9; border-radius: 6px; padding: 20px; margin-bottom: 24px;">
          <div style="font-size: 14px; color: #475569; margin-bottom: 4px;">${escapeHtml(dict.portalLabel)}</div>
          <div style="font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 8px;">${escapeHtml(sanitizedProject)}</div>
          <div style="font-size: 14px; color: #334155; margin-bottom: 6px;">${escapeHtml(clientLine)}</div>
          <div style="font-size: 13px; color: #475569;">${escapeHtml(dict.privacyNotice)}</div>
        </div>
        ${buildPortalCtaHtml(dict.buttonText, dict.linkText.replaceAll('{url}', ''), projectUrl)}`;

  return {
    subject,
    text,
    html: wrapEmailHtml({
      locale: activeLocale,
      subject,
      studioName: sanitizedStudio,
      bodyHtml,
      footer: dict.footer,
    }),
  };
}
