import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { QuestionnaireStatus } from '@/server/db/schema/questionnaires';
import type { Shoot } from '@/server/db/schema/projects';
import type {
  ProjectDetailQuestionnaire,
  ProjectDetailTimelineItem,
} from '@/server/projects/service';
import type {
  PreviewQuestionnaireTimelineSyncResult,
  SyncQuestionnaireToShootTimelineResult,
} from '@/server/questionnaires/timeline-sync';
import type { TimelineSyncMode } from '@/server/questionnaires/schema';
import {
  getQuestionnaireShareLinkAction,
  sendQuestionnaireReminderAction,
  revokeQuestionnaireTokenAction,
  reopenQuestionnaireAction,
  previewQuestionnaireTimelineSyncAction,
  syncQuestionnaireToShootTimelineAction,
} from '@/server/questionnaires/actions';
import { formatDate, formatDateTime } from '@/lib/formatters';

function toSafeDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Checks whether a questionnaire's link is past its `validUntil` timestamp while still open.
 */
export function isQuestionnaireExpired(
  questionnaire: Pick<ProjectDetailQuestionnaire, 'status' | 'validUntil'>,
  now: Date = new Date(),
): boolean {
  if (questionnaire.status === 'expired') return true;
  if (questionnaire.status !== 'sent' && questionnaire.status !== 'in_progress') {
    return false;
  }
  const validUntil = toSafeDate(questionnaire.validUntil);
  return validUntil !== null && validUntil.getTime() <= now.getTime();
}

/**
 * Resolves the effective display status accounting for time-based link expiration.
 */
export function getEffectiveQuestionnaireStatus(
  questionnaire: Pick<ProjectDetailQuestionnaire, 'status' | 'validUntil'>,
  now: Date = new Date(),
): QuestionnaireStatus {
  if (isQuestionnaireExpired(questionnaire, now)) {
    return 'expired';
  }
  return questionnaire.status;
}

/**
 * Returns WCAG AA contrast-safe Tailwind classes for questionnaire status badges.
 */
export function getQuestionnaireStatusBadgeClasses(status: QuestionnaireStatus): string {
  switch (status) {
    case 'completed':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20';
    case 'in_progress':
      return 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/20';
    case 'sent':
      return 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20';
    case 'expired':
      return 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/20';
    case 'archived':
      return 'bg-muted text-muted-foreground border-border';
    case 'draft':
    default:
      return 'bg-secondary text-secondary-foreground border-border';
  }
}

/**
 * Formats a date-only field (`dueAt`, `validUntil`) in UTC to avoid off-by-one timezone shifts.
 */
export function formatQuestionnaireDate(
  date: Date | string | null | undefined,
  locale: string,
): string {
  const d = toSafeDate(date);
  if (!d) return '';
  return formatDate(d, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Formats a timestamp (`sentAt`, `submittedAt`, `reopenedAt`, `timelineSyncedAt`) in studio timezone.
 */
export function formatQuestionnaireDateTime(
  date: Date | string | null | undefined,
  locale: string,
  timeZone: string,
): string {
  const d = toSafeDate(date);
  if (!d) return '';
  return formatDateTime(d, locale, { timeZone });
}

export interface QuestionnaireActionVisibility {
  isExpired: boolean;
  isLinkRevoked: boolean;
  canCopyLink: boolean;
  canRemind: boolean;
  canRevoke: boolean;
  canReopen: boolean;
  canExport: boolean;
  canSyncTimeline: boolean;
}

/**
 * Computes pure status-based action visibility flags for a questionnaire summary row.
 */
export function getQuestionnaireActionVisibility(
  questionnaire: Pick<
    ProjectDetailQuestionnaire,
    'status' | 'validUntil' | 'tokenRevokedAt' | 'hasTimelineGroup'
  >,
  now: Date = new Date(),
): QuestionnaireActionVisibility {
  const expired = isQuestionnaireExpired(questionnaire, now);
  const isOpenStatus = questionnaire.status === 'sent' || questionnaire.status === 'in_progress';
  const isLinkRevoked = isOpenStatus && Boolean(questionnaire.tokenRevokedAt);
  const isLinkActive = isOpenStatus && !questionnaire.tokenRevokedAt && !expired;

  return {
    isExpired: expired,
    isLinkRevoked,
    canCopyLink: isLinkActive,
    canRemind: isLinkActive,
    canRevoke: isOpenStatus && !questionnaire.tokenRevokedAt,
    canReopen: questionnaire.status === 'completed',
    canExport: questionnaire.status !== 'draft',
    canSyncTimeline: questionnaire.status === 'completed' && questionnaire.hasTimelineGroup,
  };
}

/**
 * Resolves a full public `/q/[token]` share URL using the active origin.
 */
export function resolveQuestionnaireShareUrl(
  tokenUrl: string | null | undefined,
  origin?: string,
): string {
  if (!tokenUrl) return '';
  if (tokenUrl.startsWith('/') && origin) {
    const cleanOrigin = origin.endsWith('/') ? origin.slice(0, -1) : origin;
    return `${cleanOrigin}${tokenUrl}`;
  }
  return tokenUrl;
}

/**
 * Safely copies text to the clipboard, returning false when unavailable or denied.
 */
export async function copyQuestionnaireTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const clipboard = (navigator as unknown as { clipboard?: Clipboard }).clipboard;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Fetches and copies the active `/q/[token]` URL for a questionnaire.
 */
export async function executeCopyQuestionnaireLink(
  questionnaireId: string,
  origin: string,
  fetchAction: (input: { questionnaireId: string }) => Promise<{
    success: boolean;
    data?: { tokenUrl: string };
    error?: string;
  }>,
  fallbackError: string,
): Promise<{ success: true; url: string } | { success: false; error: string }> {
  const res = await fetchAction({ questionnaireId });
  if (!res.success || !res.data?.tokenUrl) {
    return {
      success: false,
      error: res.error && res.error.length > 0 ? res.error : fallbackError,
    };
  }
  const fullUrl = resolveQuestionnaireShareUrl(res.data.tokenUrl, origin);
  await copyQuestionnaireTextToClipboard(fullUrl);
  return { success: true, url: fullUrl };
}

/**
 * Sends a 24h-cooldown reminder for an active questionnaire and updates local state.
 */
export async function executeSendQuestionnaireReminder(
  questionnaireId: string,
  currentList: ProjectDetailQuestionnaire[],
  remindAction: (input: { questionnaireId: string }) => Promise<{
    success: boolean;
    code?: string;
    data?: { questionnaireId: string; remindedAt: Date; reminderCount: number };
    error?: string;
  }>,
  messages: { rateLimited: string; fallbackError: string },
): Promise<{ success: boolean; error?: string; updated?: ProjectDetailQuestionnaire[] }> {
  const res = await remindAction({ questionnaireId });
  if (!res.success || !res.data) {
    const errorMsg =
      res.code === 'RATE_LIMITED'
        ? messages.rateLimited
        : res.error && res.error.length > 0
          ? res.error
          : messages.fallbackError;
    return { success: false, error: errorMsg };
  }

  const { remindedAt, reminderCount } = res.data;
  const updated = currentList.map((q) =>
    q.id === questionnaireId ? { ...q, remindedAt, reminderCount } : q,
  );
  return { success: true, updated };
}

/**
 * Revokes an active questionnaire token and updates local state.
 */
export async function executeRevokeQuestionnaireToken(
  questionnaireId: string,
  currentList: ProjectDetailQuestionnaire[],
  revokeAction: (input: { questionnaireId: string }) => Promise<{
    success: boolean;
    data?: { questionnaireId: string; tokenRevokedAt: Date };
    error?: string;
  }>,
  fallbackError: string,
): Promise<{ success: boolean; error?: string; updated?: ProjectDetailQuestionnaire[] }> {
  const res = await revokeAction({ questionnaireId });
  if (!res.success || !res.data) {
    return {
      success: false,
      error: res.error && res.error.length > 0 ? res.error : fallbackError,
    };
  }
  const { tokenRevokedAt } = res.data;
  const updated = currentList.map((q) => (q.id === questionnaireId ? { ...q, tokenRevokedAt } : q));
  return { success: true, updated };
}

/**
 * Reopens a completed questionnaire back to `'in_progress'` and updates local state.
 */
export async function executeReopenQuestionnaire(
  questionnaireId: string,
  currentList: ProjectDetailQuestionnaire[],
  reopenAction: (input: { questionnaireId: string }) => Promise<{
    success: boolean;
    data?: { status: QuestionnaireStatus; reopenedAt: Date | null };
    error?: string;
  }>,
  fallbackError: string,
): Promise<{ success: boolean; error?: string; updated?: ProjectDetailQuestionnaire[] }> {
  const res = await reopenAction({ questionnaireId });
  if (!res.success || !res.data) {
    return {
      success: false,
      error: res.error && res.error.length > 0 ? res.error : fallbackError,
    };
  }
  const { status, reopenedAt } = res.data;
  const updated = currentList.map((q) =>
    q.id === questionnaireId ? { ...q, status, reopenedAt } : q,
  );
  return { success: true, updated };
}

/**
 * Formats a preview item's UTC timestamp into `HH:MM` (plus date/time) in `shoot.timezone`.
 */
export function formatPreviewTimeInShootTimezone(
  startsAt: Date | string,
  shootTimezone: string,
  locale: string,
): string {
  const d = toSafeDate(startsAt);
  if (!d) return '';
  return formatDateTime(d, locale, {
    timeZone: shootTimezone,
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Maps previewed sync items into `ProjectDetailTimelineItem[]` for immediate UI reflection.
 */
export function buildSyncedTimelineItemsFromPreview(
  preview: PreviewQuestionnaireTimelineSyncResult,
  shootTitle: string,
): ProjectDetailTimelineItem[] {
  const now = new Date();
  return preview.itemsToInsert.map((item, idx) => ({
    id: `pending-sync-${preview.shootId}-${String(idx)}-${String(item.order)}`,
    shootId: preview.shootId,
    locationId: item.locationId,
    startsAt: new Date(item.startsAt),
    endsAt: null,
    title: item.title,
    description: item.description,
    order: item.order,
    shootTitle,
    locationName: item.matchedLocationName ?? null,
    createdAt: now,
    updatedAt: now,
  }));
}

/**
 * Reconciles `ProjectDetailView` local `timelineItems` state with updated server props
 * after `router.refresh()`, replacing optimistic `pending-sync-...` entries with real DB UUIDs.
 */
export function reconcileProjectTimelineItems(params: {
  prevInitial: ProjectDetailTimelineItem[];
  nextInitial: ProjectDetailTimelineItem[];
  current: ProjectDetailTimelineItem[];
}): ProjectDetailTimelineItem[] {
  if (params.prevInitial !== params.nextInitial) {
    return params.nextInitial;
  }
  return params.current;
}

export interface TimelineSyncedPayload {
  questionnaireId: string;
  shootId: string;
  mode: TimelineSyncMode;
  syncedItems: ProjectDetailTimelineItem[];
  timelineSyncedAt: Date;
}

export interface QuestionnairesSectionMessages {
  copyError: string;
  linkCopiedSuccess: string;
  reminderSent: string;
  reminderRateLimited: string;
  reminderError: string;
  revokeSuccess: string;
  revokeError: string;
  reopenSuccess: string;
  reopenError: string;
}

export interface UseQuestionnairesSectionControllerParams {
  initialQuestionnaires: ProjectDetailQuestionnaire[];
  messages: QuestionnairesSectionMessages;
  onTimelineSynced?: (payload: TimelineSyncedPayload) => void;
  onRefresh?: () => void;
}

export function useQuestionnairesSectionController({
  initialQuestionnaires,
  messages,
  onTimelineSynced,
  onRefresh,
}: UseQuestionnairesSectionControllerParams) {
  const router = useRouter();
  const refreshPage =
    onRefresh ??
    (() => {
      router.refresh();
    });

  const [questionnaires, setQuestionnaires] =
    React.useState<ProjectDetailQuestionnaire[]>(initialQuestionnaires);
  const [prevInitialQuestionnaires, setPrevInitialQuestionnaires] =
    React.useState<ProjectDetailQuestionnaire[]>(initialQuestionnaires);
  if (prevInitialQuestionnaires !== initialQuestionnaires) {
    setPrevInitialQuestionnaires(initialQuestionnaires);
    setQuestionnaires(initialQuestionnaires);
  }
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [busyReminderId, setBusyReminderId] = React.useState<string | null>(null);
  const [busyReopenId, setBusyReopenId] = React.useState<string | null>(null);

  const [revokingQuestionnaire, setRevokingQuestionnaire] =
    React.useState<ProjectDetailQuestionnaire | null>(null);
  const [isRevoking, setIsRevoking] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState<string | null>(null);

  const [syncingQuestionnaire, setSyncingQuestionnaire] =
    React.useState<ProjectDetailQuestionnaire | null>(null);

  const [actionSuccess, setActionSuccess] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const revokeTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const syncTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  const handleCopyLink = async (q: ProjectDetailQuestionnaire) => {
    setActionError(null);
    setActionSuccess(null);
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const res = await executeCopyQuestionnaireLink(
      q.id,
      origin,
      getQuestionnaireShareLinkAction,
      messages.copyError,
    );
    if (!res.success) {
      setActionError(res.error);
      return;
    }
    setCopiedId(q.id);
    setActionSuccess(messages.linkCopiedSuccess);
    setTimeout(() => {
      setCopiedId((current) => (current === q.id ? null : current));
    }, 2500);
  };

  const handleSendReminder = async (q: ProjectDetailQuestionnaire) => {
    setBusyReminderId(q.id);
    setActionError(null);
    setActionSuccess(null);

    const result = await executeSendQuestionnaireReminder(
      q.id,
      questionnaires,
      sendQuestionnaireReminderAction,
      {
        rateLimited: messages.reminderRateLimited,
        fallbackError: messages.reminderError,
      },
    );

    setBusyReminderId(null);

    if (!result.success || !result.updated) {
      setActionError(result.error ?? messages.reminderError);
      return;
    }

    setQuestionnaires(result.updated);
    setActionSuccess(messages.reminderSent);
    refreshPage();
  };

  const handleReopen = async (q: ProjectDetailQuestionnaire) => {
    setBusyReopenId(q.id);
    setActionError(null);
    setActionSuccess(null);

    const result = await executeReopenQuestionnaire(
      q.id,
      questionnaires,
      reopenQuestionnaireAction,
      messages.reopenError,
    );

    setBusyReopenId(null);

    if (!result.success || !result.updated) {
      setActionError(result.error ?? messages.reopenError);
      return;
    }

    setQuestionnaires(result.updated);
    setActionSuccess(messages.reopenSuccess);
    refreshPage();
  };

  const handleCloseRevoke = () => {
    setRevokingQuestionnaire(null);
    setRevokeError(null);
  };

  const handleRevokeOpenChange = (open: boolean) => {
    if (!open) handleCloseRevoke();
  };

  const handleRevokeCloseAutoFocus = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    revokeTriggerRef.current?.focus();
  };

  const handleConfirmRevoke = async () => {
    if (!revokingQuestionnaire) return;
    setIsRevoking(true);
    setRevokeError(null);

    const result = await executeRevokeQuestionnaireToken(
      revokingQuestionnaire.id,
      questionnaires,
      revokeQuestionnaireTokenAction,
      messages.revokeError,
    );

    setIsRevoking(false);

    if (!result.success || !result.updated) {
      setRevokeError(result.error ?? messages.revokeError);
      return;
    }

    setQuestionnaires(result.updated);
    setRevokingQuestionnaire(null);
    setActionSuccess(messages.revokeSuccess);
    refreshPage();
  };

  const handleConfirmRevokeClick = () => {
    void handleConfirmRevoke();
  };

  const handleCloseSync = () => {
    setSyncingQuestionnaire(null);
  };

  const handleTimelineSynced = (payload: TimelineSyncedPayload, successMessage: string) => {
    setQuestionnaires((prev) =>
      prev.map((q) =>
        q.id === payload.questionnaireId ? { ...q, timelineSyncedAt: payload.timelineSyncedAt } : q,
      ),
    );
    setSyncingQuestionnaire(null);
    setActionError(null);
    setActionSuccess(successMessage);
    onTimelineSynced?.(payload);
    refreshPage();
  };

  const viewController = {
    handleCopyClick: (q: ProjectDetailQuestionnaire) => () => {
      void handleCopyLink(q);
    },
    handleRemindClick: (q: ProjectDetailQuestionnaire) => () => {
      void handleSendReminder(q);
    },
    handleReopenClick: (q: ProjectDetailQuestionnaire) => () => {
      void handleReopen(q);
    },
    handleRevokeClick:
      (q: ProjectDetailQuestionnaire) => (e: React.MouseEvent<HTMLButtonElement>) => {
        revokeTriggerRef.current = e.currentTarget;
        setRevokingQuestionnaire(q);
        setRevokeError(null);
      },
    handleOpenSyncClick:
      (q: ProjectDetailQuestionnaire) => (e: React.MouseEvent<HTMLButtonElement>) => {
        syncTriggerRef.current = e.currentTarget;
        setSyncingQuestionnaire(q);
      },
  };

  return {
    questionnaires,
    copiedId,
    busyReminderId,
    busyReopenId,
    revokingQuestionnaire,
    isRevoking,
    revokeError,
    syncingQuestionnaire,
    actionSuccess,
    actionError,
    revokeTriggerRef,
    syncTriggerRef,
    viewController,
    handleCloseRevoke,
    handleRevokeOpenChange,
    handleRevokeCloseAutoFocus,
    handleConfirmRevoke,
    handleConfirmRevokeClick,
    handleCloseSync,
    handleTimelineSynced,
  };
}

export type QuestionnairesSectionController = ReturnType<typeof useQuestionnairesSectionController>;

export interface UseSyncTimelineModalControllerParams {
  questionnaire: ProjectDetailQuestionnaire | null;
  shoots: Shoot[];
  isOpen: boolean;
  initialPreviewOverride?: PreviewQuestionnaireTimelineSyncResult | null;
  previewErrorFallback: string;
  applyErrorFallback: string;
  onClose: () => void;
  onSuccess: (
    payload: TimelineSyncedPayload,
    result: SyncQuestionnaireToShootTimelineResult,
  ) => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}

export interface LoadTimelineSyncPreviewDeps {
  questionnaireId: string;
  shootId: string;
  mode: TimelineSyncMode;
  seq: number;
  getCurrentSeq: () => number;
  previewAction: typeof previewQuestionnaireTimelineSyncAction;
  previewErrorFallback: string;
  setPreview: (p: PreviewQuestionnaireTimelineSyncResult | null) => void;
  setPreviewError: (msg: string | null) => void;
  setIsLoadingPreview: (loading: boolean) => void;
}

/**
 * Fetches timeline sync preview while guarding against stale out-of-order async responses.
 */
export async function loadTimelineSyncPreview({
  questionnaireId,
  shootId,
  mode,
  seq,
  getCurrentSeq,
  previewAction,
  previewErrorFallback,
  setPreview,
  setPreviewError,
  setIsLoadingPreview,
}: LoadTimelineSyncPreviewDeps): Promise<void> {
  setIsLoadingPreview(true);
  setPreviewError(null);
  try {
    const res = await previewAction({ questionnaireId, shootId, mode });
    if (seq !== getCurrentSeq()) return;
    if (!res.success) {
      setPreview(null);
      setPreviewError(res.error && res.error.length > 0 ? res.error : previewErrorFallback);
      return;
    }
    setPreview(res.data);
  } catch {
    if (seq !== getCurrentSeq()) return;
    setPreview(null);
    setPreviewError(previewErrorFallback);
  } finally {
    if (seq === getCurrentSeq()) {
      setIsLoadingPreview(false);
    }
  }
}

/**
 * Resolves the active shoot ID when opening the modal, keeping the current selection if valid.
 */
export function resolveSelectedShootId(current: string, shoots: readonly Shoot[]): string {
  return current && shoots.some((s) => s.id === current) ? current : (shoots[0]?.id ?? '');
}

/**
 * Wraps timeline sync completion to format the localized success message before notifying parent.
 */
export function createSyncSuccessForwarder(
  onTimelineSynced: (payload: TimelineSyncedPayload, successMessage: string) => void,
  formatSuccessMessage: (count: number) => string,
) {
  return (payload: TimelineSyncedPayload, result: SyncQuestionnaireToShootTimelineResult): void => {
    onTimelineSynced(payload, formatSuccessMessage(result.insertedCount));
  };
}

/**
 * Effect runner for `useSyncTimelineModalController` preview loading.
 */
export function runSyncPreviewEffect(params: {
  isOpen: boolean;
  questionnaire: ProjectDetailQuestionnaire | null;
  selectedShootId: string;
  mode: TimelineSyncMode;
  initialPreviewOverride: PreviewQuestionnaireTimelineSyncResult | null;
  previewErrorFallback: string;
  requestSeqRef: React.RefObject<number>;
  previewAction: typeof previewQuestionnaireTimelineSyncAction;
  setPreview: (p: PreviewQuestionnaireTimelineSyncResult | null) => void;
  setPreviewError: (msg: string | null) => void;
  setIsLoadingPreview: (loading: boolean) => void;
}): void {
  if (params.initialPreviewOverride) {
    params.setPreview(params.initialPreviewOverride);
    return;
  }
  if (!params.isOpen || !params.questionnaire || !params.selectedShootId) {
    params.setPreview(null);
    return;
  }

  const seq = ++params.requestSeqRef.current;
  void loadTimelineSyncPreview({
    questionnaireId: params.questionnaire.id,
    shootId: params.selectedShootId,
    mode: params.mode,
    seq,
    getCurrentSeq: () => params.requestSeqRef.current,
    previewAction: params.previewAction,
    previewErrorFallback: params.previewErrorFallback,
    setPreview: params.setPreview,
    setPreviewError: params.setPreviewError,
    setIsLoadingPreview: params.setIsLoadingPreview,
  });
}

export function useSyncTimelineModalController({
  questionnaire,
  shoots,
  isOpen,
  initialPreviewOverride = null,
  previewErrorFallback,
  applyErrorFallback,
  onClose,
  onSuccess,
  triggerRef,
}: UseSyncTimelineModalControllerParams) {
  const [selectedShootId, setSelectedShootId] = React.useState<string>(shoots[0]?.id ?? '');
  const [mode, setMode] = React.useState<TimelineSyncMode>(
    initialPreviewOverride?.mode ?? 'append',
  );
  const [preview, setPreview] = React.useState<PreviewQuestionnaireTimelineSyncResult | null>(
    initialPreviewOverride,
  );
  const [isLoadingPreview, setIsLoadingPreview] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [isApplying, setIsApplying] = React.useState(false);
  const [applyError, setApplyError] = React.useState<string | null>(null);

  const requestSeqRef = React.useRef(0);
  const effectiveShootId = resolveSelectedShootId(selectedShootId, shoots);

  React.useEffect(() => {
    runSyncPreviewEffect({
      isOpen,
      questionnaire,
      selectedShootId: effectiveShootId,
      mode,
      initialPreviewOverride,
      previewErrorFallback,
      requestSeqRef,
      previewAction: previewQuestionnaireTimelineSyncAction,
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
  }, [isOpen, questionnaire, effectiveShootId, mode, initialPreviewOverride, previewErrorFallback]);

  const resetModalState = () => {
    setApplyError(null);
    setMode(initialPreviewOverride?.mode ?? 'append');
  };

  const handleClose = () => {
    if (isApplying) return;
    resetModalState();
    onClose();
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      handleClose();
    }
  };

  const handleCloseAutoFocus = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    triggerRef?.current?.focus();
  };

  const handleShootChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedShootId(e.target.value);
  };

  const handleModeAppend = () => {
    setMode('append');
  };

  const handleModeReplaceAll = () => {
    setMode('replace_all');
  };

  const handleConfirmApply = async () => {
    if (!questionnaire || !effectiveShootId || !preview || isApplying) return;
    setIsApplying(true);
    setApplyError(null);

    try {
      const res = await syncQuestionnaireToShootTimelineAction({
        questionnaireId: questionnaire.id,
        shootId: effectiveShootId,
        mode,
      });

      if (!res.success) {
        setApplyError(res.error && res.error.length > 0 ? res.error : applyErrorFallback);
        return;
      }

      const shootObj = shoots.find((s) => s.id === effectiveShootId);
      const syncedItems = buildSyncedTimelineItemsFromPreview(
        preview,
        shootObj?.title ?? preview.shootTitle,
      );

      resetModalState();
      onSuccess(
        {
          questionnaireId: questionnaire.id,
          shootId: effectiveShootId,
          mode,
          syncedItems,
          timelineSyncedAt: res.data.timelineSyncedAt,
        },
        res.data,
      );
    } catch {
      setApplyError(applyErrorFallback);
    } finally {
      setIsApplying(false);
    }
  };

  const handleConfirmClick = () => {
    void handleConfirmApply();
  };

  return {
    selectedShootId: effectiveShootId,
    mode,
    preview,
    isLoadingPreview,
    previewError,
    isApplying,
    applyError,
    handleClose,
    handleOpenChange,
    handleCloseAutoFocus,
    handleShootChange,
    handleModeAppend,
    handleModeReplaceAll,
    handleConfirmClick,
  };
}

export type SyncTimelineModalController = ReturnType<typeof useSyncTimelineModalController>;
