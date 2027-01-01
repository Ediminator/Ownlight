import type * as React from 'react';
import type { CSSProperties } from 'react';
import type { PublicPortalBranding } from '@/server/portal/branding-service';
import type {
  PortalExtensionSectionId,
  PortalSectionSummary,
} from '@/server/portal/section-registry';
import type { PortalMessageView, PublicPortalActionOutcome } from '@/server/portal/service';
import type { PortalWorkspaceData } from '@/server/portal/workspace';
import type { ClientLocale } from '@/server/db/schema/clients';
import {
  PORTAL_FOREGROUND_DARK,
  PORTAL_FOREGROUND_LIGHT,
  computeContrastRatio,
  safeResolvePortalBrandAccent,
} from '@/lib/portal/branding';
import { formatDateTime } from '@/lib/formatters';

export const PORTAL_CLIENT_MESSAGE_MAX_LENGTH = 4000;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type PortalTranslateFn = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type PortalTabId =
  'overview' | 'proposals' | 'contracts' | 'questionnaires' | 'messages' | 'gallery' | 'invoices';

export interface PortalBrandingDto {
  studioName: string;
  hasLogo: boolean;
  logoSha256: string | null;
  accentHex: string | null;
  accentFgHex: string | null;
  darkAccentHex: string | null;
  darkAccentFgHex: string | null;
  welcomeText: string | null;
}

export interface PortalShootLocationDto {
  id: string;
  shootId: string;
  name: string;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string | null;
}

export interface PortalShootDto {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  locations: PortalShootLocationDto[];
}

export interface PortalAppointmentDto {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  locationType: string;
  locationDetails: string | null;
  meetUrl: string | null;
}

export interface PortalProposalSummaryDto {
  id: string;
  title: string;
  status: string;
  totalMinor: number;
  currency: string;
  validUntil: string | null;
}

export interface PortalContractSummaryDto {
  id: string;
  contractNumber: string;
  title: string;
  status: string;
  validUntil: string | null;
}

export interface PortalQuestionnaireSummaryDto {
  id: string;
  title: string;
  status: string;
  dueAt: string | null;
}

export interface PortalMessageDto {
  id: string;
  projectId: string;
  clientId: string;
  authorRole: 'owner' | 'client';
  contactId: string | null;
  body: string;
  readByOwnerAt: string | null;
  readByClientAt: string | null;
  createdAt: string;
}

export interface PortalExtensionSummaryDto {
  id: PortalExtensionSectionId;
  badgeCount?: number;
  hasContent: boolean;
  labelKey: string;
}

export interface PortalWorkspaceDto {
  accessMode: 'token' | 'session';
  portalLinkId: string;
  locale: 'en' | 'de';
  branding: PortalBrandingDto;
  project: {
    id: string;
    clientId: string;
    clientDisplayName: string;
    title: string;
    projectTypeKey: string;
    stageKey: string;
    stageName: string;
    stageCategory: string;
    currency: string;
    priceMinor: number | null;
    primaryShootStartsAt: string | null;
    primaryShootTimezone: string | null;
  };
  keyDates: {
    shoots: PortalShootDto[];
    appointments: PortalAppointmentDto[];
  };
  proposals: PortalProposalSummaryDto[];
  contracts: PortalContractSummaryDto[];
  questionnaires: PortalQuestionnaireSummaryDto[];
  messages: PortalMessageDto[];
  unreadOwnerMessagesCount: number;
  extensions: PortalExtensionSummaryDto[];
}

export interface PortalTabItem {
  id: PortalTabId;
  label: string;
  badgeCount?: number;
}

export interface PortalNextStepCue {
  id: string;
  kind: 'proposal' | 'contract' | 'questionnaire' | 'messages';
  title: string;
  count?: number;
  targetTab: PortalTabId;
}

function toIsoStringOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toIsoStringOrNow(value: Date | string | null | undefined): string {
  return toIsoStringOrNull(value) ?? new Date().toISOString();
}

/**
 * Converts server-side `PortalWorkspaceData` (with `Date` instances) into a
 * JSON-serializable `PortalWorkspaceDto` safe for RSC → Client Component hydration.
 */
export function serializePortalWorkspaceData(data: PortalWorkspaceData): PortalWorkspaceDto {
  return {
    accessMode: data.accessMode,
    portalLinkId: data.portalLinkId,
    locale: data.locale,
    branding: {
      studioName: data.branding.studioName,
      hasLogo: data.branding.hasLogo,
      logoSha256: data.branding.logoSha256,
      accentHex: data.branding.accentHex,
      accentFgHex: data.branding.accentFgHex,
      darkAccentHex: data.branding.darkAccentHex,
      darkAccentFgHex: data.branding.darkAccentFgHex,
      welcomeText: data.branding.welcomeText,
    },
    project: {
      id: data.project.id,
      clientId: data.project.clientId,
      clientDisplayName: data.project.clientDisplayName,
      title: data.project.title,
      projectTypeKey: data.project.projectTypeKey,
      stageKey: data.project.stageKey,
      stageName: data.project.stageName,
      stageCategory: data.project.stageCategory,
      currency: data.project.currency,
      priceMinor: data.project.priceMinor,
      primaryShootStartsAt: toIsoStringOrNull(data.project.primaryShootStartsAt),
      primaryShootTimezone: data.project.primaryShootTimezone,
    },
    keyDates: {
      shoots: data.keyDates.shoots.map((shoot) => ({
        id: shoot.id,
        title: shoot.title,
        startsAt: toIsoStringOrNow(shoot.startsAt),
        endsAt: toIsoStringOrNull(shoot.endsAt),
        timezone: shoot.timezone,
        locations: shoot.locations.map((loc) => ({ ...loc })),
      })),
      appointments: data.keyDates.appointments.map((appt) => ({
        id: appt.id,
        title: appt.title,
        startsAt: toIsoStringOrNow(appt.startsAt),
        endsAt: toIsoStringOrNow(appt.endsAt),
        timezone: appt.timezone,
        locationType: appt.locationType,
        locationDetails: appt.locationDetails,
        meetUrl: appt.meetUrl,
      })),
    },
    proposals: data.proposals.map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      totalMinor: p.totalMinor,
      currency: p.currency,
      validUntil: toIsoStringOrNull(p.validUntil),
    })),
    contracts: data.contracts.map((c) => ({
      id: c.id,
      contractNumber: c.contractNumber,
      title: c.title,
      status: c.status,
      validUntil: toIsoStringOrNull(c.validUntil),
    })),
    questionnaires: data.questionnaires.map((q) => ({
      id: q.id,
      title: q.title,
      status: q.status,
      dueAt: toIsoStringOrNull(q.dueAt),
    })),
    messages: data.messages.map((m) => ({
      id: m.id,
      projectId: m.projectId,
      clientId: m.clientId,
      authorRole: m.authorRole,
      contactId: m.contactId,
      body: m.body,
      readByOwnerAt: toIsoStringOrNull(m.readByOwnerAt),
      readByClientAt: toIsoStringOrNull(m.readByClientAt),
      createdAt: toIsoStringOrNow(m.createdAt),
    })),
    unreadOwnerMessagesCount: data.unreadOwnerMessagesCount,
    extensions: data.extensions.map((ext: PortalSectionSummary) => ({
      id: ext.id,
      badgeCount: ext.badgeCount,
      hasContent: ext.hasContent,
      labelKey: ext.labelKey,
    })),
  };
}

/**
 * Returns the sandboxed studio logo URL (`/api/public/branding/logo?v=<sha256>`)
 * strictly when `hasLogo === true` and `logoSha256` is a valid 64-char hex digest.
 */
export function buildPortalLogoUrl(hasLogo: boolean, logoSha256: string | null): string | null {
  if (!hasLogo || !logoSha256 || !SHA256_HEX_PATTERN.test(logoSha256)) {
    return null;
  }
  return `/api/public/branding/logo?v=${encodeURIComponent(logoSha256)}`;
}

/**
 * Validates `accentHex` via `safeResolvePortalBrandAccent` and returns strictly
 * sanitized WCAG 2.2 AA CSS custom properties (zero arbitrary CSS injection).
 */
export function buildPortalScopedCssVariables(
  branding: Pick<PortalBrandingDto | PublicPortalBranding, 'accentHex'>,
): Record<string, string> {
  if (!branding.accentHex) {
    return {};
  }
  const resolved = safeResolvePortalBrandAccent(branding.accentHex);
  if (!resolved.ok) {
    return {};
  }

  const { accentHex, foregroundHex, darkAccentHex, darkSurfaceHex } = resolved.value;
  const lightTextHex = foregroundHex === PORTAL_FOREGROUND_LIGHT ? accentHex : darkSurfaceHex;
  const darkLightRatio = computeContrastRatio(darkAccentHex, PORTAL_FOREGROUND_LIGHT);
  const darkDarkRatio = computeContrastRatio(darkAccentHex, PORTAL_FOREGROUND_DARK);
  const darkAccentFgHex =
    darkLightRatio >= darkDarkRatio ? PORTAL_FOREGROUND_LIGHT : PORTAL_FOREGROUND_DARK;

  return {
    '--portal-accent': accentHex,
    '--portal-accent-fg': foregroundHex,
    '--portal-light-text': lightTextHex,
    '--portal-dark-accent': darkAccentHex,
    '--portal-dark-accent-fg': darkAccentFgHex,
    '--portal-dark-surface': darkSurfaceHex,
    '--portal-dark-surface-fg': PORTAL_FOREGROUND_LIGHT,
  };
}

/**
 * Converts a validated CSS custom property record into React `CSSProperties`.
 */
export function toReactCssCustomProperties(vars: Record<string, string>): CSSProperties {
  return vars;
}

/**
 * Filters portal extension summaries strictly to `hasContent === true` and deduplicates by `id`
 * using a `Map` (no empty "Coming Soon" tabs).
 */
export function filterActivePortalExtensions(
  extensions: readonly PortalExtensionSummaryDto[],
): PortalExtensionSummaryDto[] {
  const activeMap = new Map<PortalExtensionSectionId, PortalExtensionSummaryDto>();
  for (const ext of extensions) {
    if (ext.hasContent) {
      activeMap.set(ext.id, ext);
    }
  }
  return Array.from(activeMap.values());
}

/**
 * Builds the portal tab list for `PortalShell`.
 * Always exposes `overview` and `messages`; includes `proposals`/`contracts`/`questionnaires`
 * only when `enableDocumentTabs` is set (TASK-0114 hook); appends E10/E12 extensions
 * strictly when `hasContent === true`.
 */
export function buildPortalTabItems(
  workspace: Pick<PortalWorkspaceDto, 'unreadOwnerMessagesCount' | 'extensions'>,
  options?: { enableDocumentTabs?: boolean; unreadCountOverride?: number },
): PortalTabItem[] {
  const unreadCount = options?.unreadCountOverride ?? workspace.unreadOwnerMessagesCount;
  const items: PortalTabItem[] = [{ id: 'overview', label: 'tabs.overview' }];

  if (options?.enableDocumentTabs) {
    items.push(
      { id: 'proposals', label: 'tabs.proposals' },
      { id: 'contracts', label: 'tabs.contracts' },
      { id: 'questionnaires', label: 'tabs.questionnaires' },
    );
  }

  items.push({
    id: 'messages',
    label: 'tabs.messages',
    badgeCount: unreadCount > 0 ? unreadCount : undefined,
  });

  const activeExtensions = filterActivePortalExtensions(workspace.extensions);
  for (const ext of activeExtensions) {
    const labelKey = ext.id === 'gallery' ? 'tabs.gallery' : 'tabs.invoices';
    items.push({
      id: ext.id,
      label: labelKey,
      badgeCount: ext.badgeCount && ext.badgeCount > 0 ? ext.badgeCount : undefined,
    });
  }

  return items;
}

/**
 * Builds a cookie-free locale switch link for `/portal/[token]` or `/portal/session`.
 */
export function buildPortalLocaleHref(
  targetLocale: 'en' | 'de',
  accessMode: 'token' | 'session',
  portalToken?: string,
): string {
  if (accessMode === 'token' && portalToken && portalToken.trim().length > 0) {
    return `/${targetLocale}/portal/${encodeURIComponent(portalToken.trim())}`;
  }
  return `/${targetLocale}/portal/session`;
}

/**
 * Builds a locale switch link for `/portal/access` and `/portal/access/[token]`.
 */
export function buildPortalAccessLocaleHref(
  targetLocale: 'en' | 'de',
  magicToken?: string,
): string {
  if (magicToken && magicToken.trim().length > 0) {
    return `/${targetLocale}/portal/access/${encodeURIComponent(magicToken.trim())}`;
  }
  return `/${targetLocale}/portal/access`;
}

/**
 * Validates whether a string is a valid IANA time zone supported by `Intl.DateTimeFormat`.
 */
export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats an event timestamp in the explicit IANA timezone (falling back to UTC if invalid).
 */
export function formatPortalEventDateTime(
  dateInput: Date | string,
  locale: 'en' | 'de',
  timeZone: string,
): string {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC';
  return formatDateTime(dateInput, locale, { timeZone: safeTz });
}

/**
 * Formats a shoot or appointment date/time range explicitly in its target IANA timezone.
 */
export function formatPortalEventRange(
  startsAt: Date | string,
  endsAt: Date | string | null,
  locale: 'en' | 'de',
  timeZone: string,
): { dateTimeText: string; timeZoneLabel: string } {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC';
  const startDate = startsAt instanceof Date ? startsAt : new Date(startsAt);
  if (Number.isNaN(startDate.getTime())) {
    return { dateTimeText: '', timeZoneLabel: safeTz };
  }

  const startFormatted = formatDateTime(startDate, locale, { timeZone: safeTz });
  if (!endsAt) {
    return { dateTimeText: startFormatted, timeZoneLabel: safeTz };
  }

  const endDate = endsAt instanceof Date ? endsAt : new Date(endsAt);
  if (Number.isNaN(endDate.getTime())) {
    return { dateTimeText: startFormatted, timeZoneLabel: safeTz };
  }

  const isGerman = locale === 'de';
  const endTimeText = new Intl.DateTimeFormat(locale, {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: isGerman ? false : undefined,
  })
    .format(endDate)
    .replaceAll(/[\u00a0\u202F]/g, ' ');

  return {
    dateTimeText: `${startFormatted} – ${endTimeText}`,
    timeZoneLabel: safeTz,
  };
}

/**
 * Formats a shoot location address line cleanly for client display.
 */
export function formatShootLocationText(loc: PortalShootLocationDto): string {
  const cityLine = [loc.postalCode, loc.city].filter((v) => Boolean(v?.trim())).join(' ');
  return [loc.name, loc.addressLine1, loc.addressLine2, cityLine, loc.countryCode]
    .filter((v) => Boolean(v?.trim()))
    .join(', ');
}

/**
 * Resolves the translation key for an appointment location type using an explicit `switch`.
 */
export function getAppointmentLocationTypeKey(locationType: string): string {
  switch (locationType) {
    case 'video':
      return 'overview.locationTypes.video';
    case 'phone':
      return 'overview.locationTypes.phone';
    case 'in_person':
      return 'overview.locationTypes.in_person';
    default:
      return 'overview.locationTypes.other';
  }
}

function isFutureOrNoExpiry(isoDate: string | null, now: Date): boolean {
  if (!isoDate) return true;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return true;
  return parsed.getTime() > now.getTime();
}

/**
 * Builds prioritized client next-step cue cards for `PortalOverviewSection`.
 */
export function buildPortalNextStepCues(
  workspace: Pick<
    PortalWorkspaceDto,
    'proposals' | 'contracts' | 'questionnaires' | 'unreadOwnerMessagesCount'
  >,
  now: Date = new Date(),
): PortalNextStepCue[] {
  const cues: PortalNextStepCue[] = [];

  for (const proposal of workspace.proposals) {
    if (proposal.status === 'sent' && isFutureOrNoExpiry(proposal.validUntil, now)) {
      cues.push({
        id: `proposal-${proposal.id}`,
        kind: 'proposal',
        title: proposal.title,
        targetTab: 'proposals',
      });
    }
  }

  for (const contract of workspace.contracts) {
    if (contract.status === 'sent' && isFutureOrNoExpiry(contract.validUntil, now)) {
      cues.push({
        id: `contract-${contract.id}`,
        kind: 'contract',
        title: contract.title,
        targetTab: 'contracts',
      });
    }
  }

  for (const questionnaire of workspace.questionnaires) {
    if (questionnaire.status === 'sent' || questionnaire.status === 'in_progress') {
      cues.push({
        id: `questionnaire-${questionnaire.id}`,
        kind: 'questionnaire',
        title: questionnaire.title,
        targetTab: 'questionnaires',
      });
    }
  }

  if (workspace.unreadOwnerMessagesCount > 0) {
    cues.push({
      id: 'unread-messages',
      kind: 'messages',
      title: '',
      count: workspace.unreadOwnerMessagesCount,
      targetTab: 'messages',
    });
  }

  return cues;
}

/**
 * Counts unread owner-authored messages (`readByClientAt === null`).
 */
export function countUnreadOwnerMessages(
  messages: readonly Pick<PortalMessageDto, 'authorRole' | 'readByClientAt'>[],
): number {
  let count = 0;
  for (const msg of messages) {
    if (msg.authorRole === 'owner' && msg.readByClientAt === null) {
      count += 1;
    }
  }
  return count;
}

export interface ClientMessageValidationResult {
  rawLength: number;
  trimmedLength: number;
  isEmpty: boolean;
  isTooLong: boolean;
  error: string | null;
}

/**
 * Validates client plain-text message drafts against the 1..4,000 character cap.
 */
export function validateClientMessageDraft(
  body: string,
  t: PortalTranslateFn,
  maxLength: number = PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
  locale: 'en' | 'de' = 'en',
): ClientMessageValidationResult {
  const rawLength = body.length;
  const trimmedLength = body.trim().length;
  const isEmpty = trimmedLength === 0;
  const isTooLong = rawLength > maxLength;
  const formattedMax = new Intl.NumberFormat(locale).format(maxLength);

  return {
    rawLength,
    trimmedLength,
    isEmpty,
    isTooLong,
    error: isTooLong ? t('messages.validationTooLong', { max: formattedMax }) : null,
  };
}

/**
 * Maps public portal action error codes to localized `portal.errors.*` messages.
 */
export function mapClientPortalErrorCode(code: string | undefined, t: PortalTranslateFn): string {
  switch (code) {
    case 'RATE_LIMITED':
      return t('errors.RATE_LIMITED');
    case 'SERVICE_UNAVAILABLE':
      return t('errors.SERVICE_UNAVAILABLE');
    case 'VALIDATION_FAILED':
      return t('errors.VALIDATION_FAILED');
    case 'BOT_DETECTED':
      return t('errors.BOT_DETECTED');
    case 'PORTAL_EXPIRED':
      return t('errors.PORTAL_EXPIRED');
    case 'PORTAL_UNAUTHORIZED':
      return t('errors.PORTAL_UNAUTHORIZED');
    case 'TOKEN_CONSUMED':
      return t('errors.TOKEN_CONSUMED');
    case 'EXPIRED':
      return t('errors.EXPIRED');
    case 'REVOKED':
      return t('errors.REVOKED');
    case 'INVALID_OR_EXPIRED':
      return t('errors.INVALID_OR_EXPIRED');
    default:
      return t('errors.GENERIC');
  }
}

/**
 * Validates the magic-link request email input.
 */
export function validateMagicLinkEmail(email: string, t: PortalTranslateFn): string | null {
  const trimmed = email.trim();
  if (trimmed.length === 0) {
    return t('access.validation.emailRequired');
  }
  if (trimmed.length > 254 || !SIMPLE_EMAIL_PATTERN.test(trimmed)) {
    return t('access.validation.emailInvalid');
  }
  return null;
}

export interface PortalShellControllerDeps {
  locale: 'en' | 'de';
  tabs: readonly PortalTabItem[];
  activeTab: PortalTabId;
  setActiveTab: (tab: PortalTabId) => void;
  setIsSigningOut: (signingOut: boolean) => void;
  setShellError: (err: string | null) => void;
  signOutAction: () => Promise<PublicPortalActionOutcome<{ signedOut: true }>>;
  router: { push: (url: string) => void; refresh: () => void };
  t: PortalTranslateFn;
}

/**
 * Pure controller factory for `PortalShell` tab keyboard navigation & session sign-out.
 */
export function createPortalShellController(deps: PortalShellControllerDeps) {
  const handleSelectTab = (tabId: PortalTabId) => {
    deps.setActiveTab(tabId);
  };

  const getTabClickHandler = (tabId: PortalTabId) => () => {
    deps.setActiveTab(tabId);
  };

  const getTabKeyDownHandler = (index: number) => (e: React.KeyboardEvent) => {
    handleTabKeyDown(e, index);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    const count = deps.tabs.length;
    if (count === 0) return;

    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % count;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + count) % count;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = count - 1;
    }

    if (nextIndex === null) return;
    e.preventDefault();
    const target = deps.tabs.at(nextIndex);
    if (target) {
      deps.setActiveTab(target.id);
      if (typeof document !== 'undefined') {
        const btn = document.getElementById(`portal-tab-${target.id}`);
        btn?.focus();
      }
    }
  };

  const handleSignOut = async () => {
    deps.setIsSigningOut(true);
    deps.setShellError(null);
    try {
      const outcome = await deps.signOutAction();
      if (!outcome.success) {
        deps.setShellError(mapClientPortalErrorCode(outcome.code, deps.t));
        return;
      }
      deps.router.push(`/${deps.locale}/portal/access`);
      deps.router.refresh();
    } catch {
      deps.setShellError(deps.t('errors.GENERIC'));
    } finally {
      deps.setIsSigningOut(false);
    }
  };

  const handleSignOutClick = () => {
    void handleSignOut();
  };

  return {
    handleSelectTab,
    getTabClickHandler,
    getTabKeyDownHandler,
    handleTabKeyDown,
    handleSignOut,
    handleSignOutClick,
  };
}

export interface PortalMessagesViewControllerDeps {
  accessMode: 'token' | 'session';
  portalToken?: string;
  locale?: 'en' | 'de';
  draftBody: string;
  honeypotValue: string;
  setMessages: React.Dispatch<React.SetStateAction<PortalMessageDto[]>>;
  setDraftBody: (val: string) => void;
  setHoneypotValue: (val: string) => void;
  setErrorMessage: (msg: string | null) => void;
  setStatusMessage: (msg: string | null) => void;
  setIsSending: (sending: boolean) => void;
  onUnreadCountChange?: (count: number) => void;
  sendAction: (input: unknown) => Promise<PublicPortalActionOutcome<PortalMessageView>>;
  markReadAction: (input: unknown) => Promise<PublicPortalActionOutcome<{ updatedCount: number }>>;
  router: { refresh: () => void };
  t: PortalTranslateFn;
}

/**
 * Pure controller factory for `PortalMessagesView`.
 */
export function createPortalMessagesViewController(deps: PortalMessagesViewControllerDeps) {
  const activeLocale = deps.locale ?? 'en';

  const handleDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value;
    deps.setDraftBody(nextValue);
    deps.setStatusMessage(null);
    const validation = validateClientMessageDraft(
      nextValue,
      deps.t,
      PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
      activeLocale,
    );
    deps.setErrorMessage(validation.error);
  };

  const handleHoneypotChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setHoneypotValue(e.target.value);
  };

  const submitMessage = async () => {
    const validation = validateClientMessageDraft(
      deps.draftBody,
      deps.t,
      PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
      activeLocale,
    );
    if (validation.isEmpty) {
      deps.setErrorMessage(deps.t('messages.validationEmpty'));
      return;
    }
    if (validation.isTooLong) {
      deps.setErrorMessage(validation.error);
      return;
    }

    deps.setIsSending(true);
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);

    const payload: Record<string, unknown> = {
      body: deps.draftBody,
      honeypot: deps.honeypotValue,
    };
    if (deps.accessMode === 'token' && deps.portalToken) {
      payload.portalToken = deps.portalToken;
    }

    try {
      const res = await deps.sendAction(payload);
      if (!res.success) {
        deps.setErrorMessage(mapClientPortalErrorCode(res.code, deps.t));
        return;
      }

      const newMsg: PortalMessageDto = {
        id: res.data.id,
        projectId: res.data.projectId,
        clientId: res.data.clientId,
        authorRole: res.data.authorRole,
        contactId: res.data.contactId,
        body: res.data.body,
        readByOwnerAt: toIsoStringOrNull(res.data.readByOwnerAt),
        readByClientAt: toIsoStringOrNull(res.data.readByClientAt),
        createdAt: toIsoStringOrNow(res.data.createdAt),
      };

      deps.setMessages((prev) => [...prev, newMsg]);
      deps.setDraftBody('');
      deps.setStatusMessage(deps.t('messages.sentStatus'));
      deps.router.refresh();
    } catch {
      deps.setErrorMessage(deps.t('errors.GENERIC'));
    } finally {
      deps.setIsSending(false);
    }
  };

  const handleFormSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitMessage();
  };

  const markOwnerMessagesRead = async () => {
    const payload =
      deps.accessMode === 'token' && deps.portalToken ? { portalToken: deps.portalToken } : {};
    try {
      const res = await deps.markReadAction(payload);
      if (res.success && res.data.updatedCount > 0) {
        const nowIso = new Date().toISOString();
        deps.setMessages((prev) =>
          prev.map((m) =>
            m.authorRole === 'owner' && m.readByClientAt === null
              ? { ...m, readByClientAt: nowIso }
              : m,
          ),
        );
        deps.onUnreadCountChange?.(0);
      }
    } catch {
      // Non-fatal background read-receipt failure
    }
  };

  return {
    handleDraftChange,
    handleHoneypotChange,
    submitMessage,
    handleFormSubmit,
    markOwnerMessagesRead,
  };
}

export interface MagicLinkRequestControllerDeps {
  locale: ClientLocale;
  email: string;
  honeypotValue: string;
  setEmail: (val: string) => void;
  setHoneypotValue: (val: string) => void;
  setEmailError: (msg: string | null) => void;
  setServerError: (msg: string | null) => void;
  setIsSubmitting: (submitting: boolean) => void;
  setIsSubmitted: (submitted: boolean) => void;
  requestAction: (input: unknown) => Promise<PublicPortalActionOutcome<{ requested: true }>>;
  t: PortalTranslateFn;
}

/**
 * Pure controller factory for `/portal/access` magic-link request form.
 */
export function createMagicLinkRequestController(deps: MagicLinkRequestControllerDeps) {
  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setEmail(e.target.value);
    deps.setEmailError(null);
    deps.setServerError(null);
  };

  const handleHoneypotChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setHoneypotValue(e.target.value);
  };

  const handleResetClick = () => {
    deps.setIsSubmitted(false);
    deps.setEmail('');
    deps.setEmailError(null);
    deps.setServerError(null);
  };

  const submitRequest = async () => {
    deps.setServerError(null);
    const validationErr = validateMagicLinkEmail(deps.email, deps.t);
    if (validationErr) {
      deps.setEmailError(validationErr);
      return;
    }

    deps.setEmailError(null);
    deps.setIsSubmitting(true);
    try {
      const res = await deps.requestAction({
        email: deps.email.trim(),
        locale: deps.locale,
        honeypot: deps.honeypotValue,
      });
      if (!res.success) {
        deps.setServerError(mapClientPortalErrorCode(res.code, deps.t));
        return;
      }
      deps.setIsSubmitted(true);
    } catch {
      deps.setServerError(deps.t('errors.GENERIC'));
    } finally {
      deps.setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitRequest();
  };

  return {
    handleEmailChange,
    handleHoneypotChange,
    handleResetClick,
    submitRequest,
    handleFormSubmit,
  };
}

export interface MagicLinkConfirmControllerDeps {
  locale: 'en' | 'de';
  token: string;
  setServerError: (msg: string | null) => void;
  setIsSubmitting: (submitting: boolean) => void;
  exchangeAction: (input: { token: string }) => Promise<
    PublicPortalActionOutcome<{
      sessionId: string;
      projectId: string;
      clientId: string;
      redirectTo: '/portal/session';
      locale: ClientLocale;
    }>
  >;
  router: { push: (url: string) => void; refresh: () => void };
  t: PortalTranslateFn;
}

/**
 * Pure controller factory for `/portal/access/[token]` explicit POST confirmation.
 */
export function createMagicLinkConfirmController(deps: MagicLinkConfirmControllerDeps) {
  const confirmExchange = async () => {
    deps.setIsSubmitting(true);
    deps.setServerError(null);
    try {
      const res = await deps.exchangeAction({ token: deps.token });
      if (!res.success) {
        deps.setServerError(mapClientPortalErrorCode(res.code, deps.t));
        return;
      }
      deps.router.push(`/${deps.locale}/portal/session`);
      deps.router.refresh();
    } catch {
      deps.setServerError(deps.t('errors.GENERIC'));
    } finally {
      deps.setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void confirmExchange();
  };

  return {
    confirmExchange,
    handleFormSubmit,
  };
}
