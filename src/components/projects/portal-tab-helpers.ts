import type * as React from 'react';
import type {
  PortalLinkStatus,
  ProjectDetailPortalLink,
  ProjectDetailPortalMessage,
} from '@/server/projects/service';
import type { PortalLinkOwnerView, PortalMessageView } from '@/server/portal/service';
import type { PortalOwnerActionResult } from '@/server/portal/actions';
import { formatDate, formatDateTime } from '@/lib/formatters';

export const PORTAL_MESSAGE_MAX_LENGTH = 4000;

export const PORTAL_EXPIRY_PRESETS = ['none', '7', '30', '90', '180', '365', 'custom'] as const;
export type PortalExpiryPreset = (typeof PORTAL_EXPIRY_PRESETS)[number];

type TranslateFn = (key: string, values?: Record<string, string | number | Date>) => string;

const noopUnsubscribe = (): void => undefined;
export const emptyOriginSubscribe = () => noopUnsubscribe;
export const getClientOrigin = (): string =>
  typeof window !== 'undefined' ? window.location.origin : '';
export const getServerOrigin = (): string => '';

function toSafeDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Classifies a portal link into its effective display status.
 */
export function classifyPortalLinkStatus(
  link:
    | {
        isEnabled: boolean;
        revokedAt: Date | string | null;
        expiresAt: Date | string | null;
      }
    | null
    | undefined,
  now: Date = new Date(),
): PortalLinkStatus {
  if (!link) return 'not_created';
  if (link.revokedAt !== null) return 'revoked';
  if (!link.isEnabled) return 'disabled';
  const expiresAt = toSafeDate(link.expiresAt);
  if (expiresAt !== null && expiresAt.getTime() <= now.getTime()) {
    return 'expired';
  }
  return 'active';
}

/**
 * Returns WCAG 2.2 AA contrast-safe badge styling classes for a portal link status.
 */
export function getPortalStatusBadgeClasses(status: PortalLinkStatus): string {
  switch (status) {
    case 'active':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
    case 'expired':
      return 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/25';
    case 'revoked':
      return 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/25';
    case 'disabled':
      return 'bg-muted text-muted-foreground border-border';
    case 'not_created':
    default:
      return 'bg-secondary text-secondary-foreground border-border';
  }
}

/**
 * Normalizes a server action `PortalLinkOwnerView` or `ProjectDetailPortalLink`
 * into a secret-free `ProjectDetailPortalLink` (`portalUrl` strictly `null` unless active).
 */
export function toProjectDetailPortalLink(
  link: PortalLinkOwnerView | ProjectDetailPortalLink,
  now: Date = new Date(),
): ProjectDetailPortalLink {
  const status = classifyPortalLinkStatus(link, now);
  return {
    id: link.id,
    projectId: link.projectId,
    clientId: link.clientId,
    isEnabled: link.isEnabled,
    magicLinkEnabled: link.magicLinkEnabled,
    status: status === 'not_created' ? 'disabled' : status,
    expiresAt: toSafeDate(link.expiresAt),
    revokedAt: toSafeDate(link.revokedAt),
    lastAccessedAt: toSafeDate(link.lastAccessedAt),
    lastInvitedAt: toSafeDate(link.lastInvitedAt),
    portalUrl: status === 'active' ? link.portalUrl : null,
    createdAt: toSafeDate(link.createdAt) ?? now,
    updatedAt: toSafeDate(link.updatedAt) ?? now,
  };
}

/**
 * Resolves a full absolute portal URL when an active relative path is available.
 */
export function resolvePortalFullUrl(
  portalUrl: string | null | undefined,
  origin?: string,
): string | null {
  if (!portalUrl) return null;
  if (portalUrl.startsWith('/') && origin) {
    const cleanOrigin = origin.endsWith('/') ? origin.slice(0, -1) : origin;
    return `${cleanOrigin}${portalUrl}`;
  }
  return portalUrl;
}

/**
 * Safely copies text to the browser clipboard.
 */
export async function copyPortalLinkToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const clipboard = (navigator as unknown as { clipboard?: Clipboard }).clipboard;
  if (!clipboard?.writeText) {
    return false;
  }
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats a portal timestamp in the studio timezone.
 */
export function formatPortalDateTime(
  date: Date | string | null | undefined,
  locale: string,
  timeZone: string,
): string {
  const parsed = toSafeDate(date);
  if (!parsed) return '';
  return formatDateTime(parsed, locale, { timeZone });
}

/**
 * Formats a portal date in UTC (used for calendar date labels such as `expiresAt`).
 */
export function formatPortalDate(date: Date | string | null | undefined, locale: string): string {
  const parsed = toSafeDate(date);
  if (!parsed) return '';
  return formatDate(parsed, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export interface PortalMessageValidation {
  rawLength: number;
  trimmedLength: number;
  isEmpty: boolean;
  isTooLong: boolean;
  error: string | null;
}

/**
 * Validates plain-text portal message drafts against the 1..4,000 character cap.
 */
export function validatePortalMessageDraft(
  body: string,
  t: TranslateFn,
  maxLength: number = PORTAL_MESSAGE_MAX_LENGTH,
): PortalMessageValidation {
  const rawLength = body.length;
  const trimmedLength = body.trim().length;
  const isEmpty = trimmedLength === 0;
  const isTooLong = rawLength > maxLength;

  return {
    rawLength,
    trimmedLength,
    isEmpty,
    isTooLong,
    error: isTooLong ? t('messages.validationTooLong', { max: maxLength }) : null,
  };
}

/**
 * Maps server action error codes to localized `projects.portal.errors.*` messages.
 */
export function getPortalErrorMessage(
  code: string | undefined,
  fallbackError: string | undefined,
  t: TranslateFn,
): string {
  switch (code) {
    case 'RATE_LIMITED':
      return t('errors.RATE_LIMITED');
    case 'VALIDATION_FAILED':
      return t('errors.VALIDATION_FAILED');
    case 'INVALID_STATUS':
      return t('errors.INVALID_STATUS');
    case 'NOT_FOUND':
      return t('errors.NOT_FOUND');
    case 'FORBIDDEN':
      return t('errors.FORBIDDEN');
    case 'UNAUTHENTICATED':
      return t('errors.UNAUTHENTICATED');
    default:
      return fallbackError && fallbackError.trim().length > 0 ? fallbackError : t('errors.GENERIC');
  }
}

/**
 * Counts unread client-authored messages (`readByOwnerAt === null`).
 */
export function countUnreadClientMessages(
  messages: Pick<ProjectDetailPortalMessage, 'authorRole' | 'readByOwnerAt'>[],
): number {
  let unread = 0;
  for (const msg of messages) {
    if (msg.authorRole === 'client' && msg.readByOwnerAt === null) {
      unread += 1;
    }
  }
  return unread;
}

/**
 * Derives the matching expiry preset and `YYYY-MM-DD` date string from a link's `expiresAt`.
 */
export function deriveExpiryPreset(
  expiresAt: Date | string | null | undefined,
  now: Date = new Date(),
): { preset: PortalExpiryPreset; dateInputValue: string } {
  const parsed = toSafeDate(expiresAt);
  if (!parsed) {
    return { preset: 'none', dateInputValue: '' };
  }

  const dateInputValue = parsed.toISOString().slice(0, 10);
  const diffDays = Math.round((parsed.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
  const candidatePresets = [7, 30, 90, 180, 365] as const;
  for (const days of candidatePresets) {
    if (Math.abs(diffDays - days) <= 1) {
      return { preset: String(days) as PortalExpiryPreset, dateInputValue };
    }
  }
  return { preset: 'custom', dateInputValue };
}

/**
 * Computes an `expiresAt` Date (or `null`) from an expiry preset and optional `YYYY-MM-DD` string.
 * Returns `undefined` when `'custom'` is chosen with an invalid or empty date string.
 */
export function computeExpiryDateFromPreset(
  preset: PortalExpiryPreset,
  customDateValue: string,
  now: Date = new Date(),
): Date | null | undefined {
  if (preset === 'none') return null;

  if (preset === 'custom') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customDateValue)) {
      return undefined;
    }
    const candidate = new Date(`${customDateValue}T23:59:59.000Z`);
    return Number.isNaN(candidate.getTime()) ? undefined : candidate;
  }

  const days = Number(preset);
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * Creates controlled Radix `<Dialog>` handlers.
 */
export function createConfirmDialogController(
  setOpen: (open: boolean) => void,
  onConfirm: () => void | Promise<void>,
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) {
        setOpen(false);
      }
    },
    handleCancelClick: () => {
      setOpen(false);
    },
    handleConfirmClick: () => {
      void onConfirm();
    },
  };
}

export interface PortalLinkActions {
  createLink: (projectId: string) => Promise<PortalOwnerActionResult<PortalLinkOwnerView>>;
  rotateLink: (projectId: string) => Promise<PortalOwnerActionResult<PortalLinkOwnerView>>;
  revokeLink: (projectId: string) => Promise<PortalOwnerActionResult<PortalLinkOwnerView>>;
  updateSettings: (
    projectId: string,
    input: { magicLinkEnabled?: boolean; expiresAt?: Date | null },
  ) => Promise<PortalOwnerActionResult<PortalLinkOwnerView>>;
  sendInvite: (
    projectId: string,
  ) => Promise<PortalOwnerActionResult<{ portalLinkId: string; invitedAt: Date }>>;
}

export interface PortalLinkControllerDeps {
  projectId: string;
  link: ProjectDetailPortalLink | null;
  fullPortalUrl: string | null;
  expiryPreset: PortalExpiryPreset;
  customExpiryDate: string;
  setLink: React.Dispatch<React.SetStateAction<ProjectDetailPortalLink | null>>;
  setStatusMessage: (msg: string | null) => void;
  setErrorMessage: (msg: string | null) => void;
  setBusyAction: (
    action: 'create' | 'copy' | 'invite' | 'rotate' | 'revoke' | 'settings' | null,
  ) => void;
  setIsRotateOpen: (open: boolean) => void;
  setIsRevokeOpen: (open: boolean) => void;
  setExpiryPreset: (preset: PortalExpiryPreset) => void;
  setCustomExpiryDate: (date: string) => void;
  actions: PortalLinkActions;
  router: { refresh: () => void };
  t: TranslateFn;
}

/**
 * Pure controller factory for `PortalLinkManagerCard` interactions.
 */
export function createPortalLinkManagerController(deps: PortalLinkControllerDeps) {
  const {
    projectId,
    link,
    fullPortalUrl,
    customExpiryDate,
    setLink,
    setStatusMessage,
    setErrorMessage,
    setBusyAction,
    setIsRotateOpen,
    setIsRevokeOpen,
    setExpiryPreset,
    setCustomExpiryDate,
    actions,
    router,
    t,
  } = deps;

  const syncFromLinkView = (view: PortalLinkOwnerView) => {
    const normalized = toProjectDetailPortalLink(view);
    setLink(normalized);
    const derived = deriveExpiryPreset(normalized.expiresAt);
    setExpiryPreset(derived.preset);
    setCustomExpiryDate(derived.dateInputValue);
    return normalized;
  };

  const handleCreateLink = async () => {
    setBusyAction('create');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.createLink(projectId);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      syncFromLinkView(res.data);
      setStatusMessage(t('linkManager.createdStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyLink = async (urlToCopy: string | null) => {
    if (!urlToCopy) {
      setErrorMessage(t('linkManager.copyError'));
      return;
    }
    setErrorMessage(null);
    const ok = await copyPortalLinkToClipboard(urlToCopy);
    if (ok) {
      setStatusMessage(t('linkManager.linkCopiedStatus'));
    } else {
      setErrorMessage(t('linkManager.copyError'));
    }
  };

  const handleSendInvite = async () => {
    setBusyAction('invite');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.sendInvite(projectId);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      setLink((prev) => (prev ? { ...prev, lastInvitedAt: res.data.invitedAt } : prev));
      setStatusMessage(t('linkManager.inviteSentStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenRotate = () => {
    setErrorMessage(null);
    setIsRotateOpen(true);
  };

  const handleOpenRevoke = () => {
    setErrorMessage(null);
    setIsRevokeOpen(true);
  };

  const handleConfirmRotate = async () => {
    setBusyAction('rotate');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.rotateLink(projectId);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      syncFromLinkView(res.data);
      setIsRotateOpen(false);
      setStatusMessage(t('linkManager.rotatedStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmRevoke = async () => {
    setBusyAction('revoke');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.revokeLink(projectId);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      syncFromLinkView(res.data);
      setIsRevokeOpen(false);
      setStatusMessage(t('linkManager.revokedStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const applyMagicLinkToggle = async (nextValue: boolean) => {
    if (!link) return;
    const previousValue = link.magicLinkEnabled;
    setLink((prev) => (prev ? { ...prev, magicLinkEnabled: nextValue } : prev));
    setBusyAction('settings');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.updateSettings(projectId, { magicLinkEnabled: nextValue });
      if (!res.success) {
        setLink((prev) => (prev ? { ...prev, magicLinkEnabled: previousValue } : prev));
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      syncFromLinkView(res.data);
      setStatusMessage(t('linkManager.settingsSavedStatus'));
      router.refresh();
    } catch {
      setLink((prev) => (prev ? { ...prev, magicLinkEnabled: previousValue } : prev));
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleMagicLinkToggle = (e: React.ChangeEvent<HTMLInputElement>) => {
    void applyMagicLinkToggle(e.target.checked);
  };

  const applyExpiryUpdate = async (preset: PortalExpiryPreset, dateVal: string) => {
    if (!link) return;
    const expiresAt = computeExpiryDateFromPreset(preset, dateVal);
    if (expiresAt === undefined) {
      setErrorMessage(t('errors.VALIDATION_FAILED'));
      return;
    }
    setBusyAction('settings');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await actions.updateSettings(projectId, { expiresAt });
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      syncFromLinkView(res.data);
      setStatusMessage(t('linkManager.settingsSavedStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleExpiryPresetChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextPreset = e.target.value as PortalExpiryPreset;
    setExpiryPreset(nextPreset);
    if (nextPreset !== 'custom') {
      void applyExpiryUpdate(nextPreset, customExpiryDate);
    }
  };

  const handleCustomDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setCustomExpiryDate(e.target.value);
  };

  const handleApplyCustomExpiry = () => {
    void applyExpiryUpdate('custom', customExpiryDate);
  };

  const handleCreateLinkClick = () => {
    void handleCreateLink();
  };

  const handleCopyLinkClick = () => {
    void handleCopyLink(fullPortalUrl);
  };

  const handleSendInviteClick = () => {
    void handleSendInvite();
  };

  return {
    handleCreateLink,
    handleCreateLinkClick,
    handleCopyLink,
    handleCopyLinkClick,
    handleSendInvite,
    handleSendInviteClick,
    handleOpenRotate,
    handleOpenRevoke,
    handleConfirmRotate,
    handleConfirmRevoke,
    applyMagicLinkToggle,
    handleMagicLinkToggle,
    handleExpiryPresetChange,
    handleCustomDateChange,
    handleApplyCustomExpiry,
  };
}

export interface PortalMessagesActions {
  sendMessage: (
    projectId: string,
    body: string,
  ) => Promise<PortalOwnerActionResult<PortalMessageView>>;
  markRead: (projectId: string) => Promise<PortalOwnerActionResult<{ updatedCount: number }>>;
}

export interface PortalMessagesControllerDeps {
  projectId: string;
  messages: ProjectDetailPortalMessage[];
  draftBody: string;
  setMessages: React.Dispatch<React.SetStateAction<ProjectDetailPortalMessage[]>>;
  setDraftBody: (body: string) => void;
  setErrorMessage: (msg: string | null) => void;
  setStatusMessage: (msg: string | null) => void;
  setIsSending: (sending: boolean) => void;
  setIsMarkingRead: (marking: boolean) => void;
  onUnreadCountChange?: (count: number) => void;
  actions: PortalMessagesActions;
  router: { refresh: () => void };
  t: TranslateFn;
}

/**
 * Pure controller factory for `PortalMessagesPanel` interactions.
 */
export function createPortalMessagesController(deps: PortalMessagesControllerDeps) {
  const {
    projectId,
    messages,
    draftBody,
    setMessages,
    setDraftBody,
    setErrorMessage,
    setStatusMessage,
    setIsSending,
    setIsMarkingRead,
    onUnreadCountChange,
    actions,
    router,
    t,
  } = deps;

  const handleDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value;
    setDraftBody(nextValue);
    setStatusMessage(null);
    const validation = validatePortalMessageDraft(nextValue, t);
    setErrorMessage(validation.error);
  };

  const handleSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    const validation = validatePortalMessageDraft(draftBody, t);
    if (validation.isEmpty) {
      setErrorMessage(t('messages.validationEmpty'));
      return;
    }
    if (validation.isTooLong) {
      setErrorMessage(validation.error);
      return;
    }

    setIsSending(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await actions.sendMessage(projectId, draftBody);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      setMessages((prev) => [...prev, res.data]);
      setDraftBody('');
      setStatusMessage(t('messages.sentStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setIsSending(false);
    }
  };

  const handleMarkAsRead = async () => {
    setIsMarkingRead(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await actions.markRead(projectId);
      if (!res.success) {
        setErrorMessage(getPortalErrorMessage(res.code, res.error, t));
        return;
      }
      const now = new Date();
      const updated = messages.map((m) =>
        m.authorRole === 'client' && m.readByOwnerAt === null ? { ...m, readByOwnerAt: now } : m,
      );
      setMessages(updated);
      onUnreadCountChange?.(0);
      setStatusMessage(t('messages.markedReadStatus'));
      router.refresh();
    } catch {
      setErrorMessage(t('errors.GENERIC'));
    } finally {
      setIsMarkingRead(false);
    }
  };

  const handleFormSubmit = (e: React.SyntheticEvent) => {
    void handleSubmit(e);
  };

  const handleMarkAsReadClick = () => {
    void handleMarkAsRead();
  };

  return {
    handleDraftChange,
    handleSubmit,
    handleFormSubmit,
    handleMarkAsRead,
    handleMarkAsReadClick,
  };
}
