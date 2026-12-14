import type * as React from 'react';
import type { QuestionnaireStatus, QuestionnaireLocale } from '@/server/db/schema/questionnaires';
import {
  FORBIDDEN_QUESTIONNAIRE_KEY_SET,
  isValidIsoCalendarDate,
  type QuestionnaireField,
  type QuestionnaireFormSchema,
  type RepeatableSubField,
} from '@/lib/questionnaires/schema';
import { formatDate, formatDateTime } from '@/lib/formatters';
import type {
  QuestionnaireActionResult,
  sendQuestionnaireReminderAction,
  revokeQuestionnaireTokenAction,
  reopenQuestionnaireAction,
  archiveQuestionnaireAction,
  getQuestionnaireShareLinkAction,
} from '@/server/questionnaires/actions';

export const QUESTIONNAIRE_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface QuestionnaireOwnerView {
  id: string;
  projectId: string;
  clientId: string;
  templateId: string | null;
  templateVersion: number | null;
  title: string;
  description: string | null;
  locale: QuestionnaireLocale;
  status: QuestionnaireStatus;
  schemaSnapshot: QuestionnaireFormSchema;
  schemaSha256: string;
  dueAt: Date | string | null;
  validUntil: Date | string | null;
  tokenRevokedAt: Date | string | null;
  hasActiveToken: boolean;
  sentAt: Date | string | null;
  remindedAt: Date | string | null;
  startedAt: Date | string | null;
  submittedAt: Date | string | null;
  reopenedAt: Date | string | null;
  timelineSyncedAt: Date | string | null;
  reminderCount: number;
  internalNotes: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface QuestionnaireResponseSummary {
  id: string;
  draftAnswers: Record<string, unknown>;
  draftRevision: number;
  draftSavedAt: Date | string | null;
  submittedAnswers: Record<string, unknown> | null;
  submissionCount: number;
}

export interface QuestionnaireFileSummary {
  id: string;
  fieldId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  exifStripped: boolean;
  createdAt: Date | string;
}

export interface ViewerProjectInfo {
  id: string;
  title: string;
  projectTypeKey?: string | null;
}

export interface ViewerClientInfo {
  id: string;
  displayName: string;
  email?: string | null;
}

export interface ResolvedViewerAnswers {
  answers: Record<string, unknown>;
  source: 'submitted' | 'draft' | 'empty';
  hasPreviousSubmission: boolean;
}

export interface ProjectedAttachment {
  id: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  formattedSize: string;
  exifStripped: boolean;
  downloadUrl: string;
}

export interface ProjectedTableColumn {
  id: string;
  label: string;
}

export interface ProjectedAnswerItem {
  id: string;
  type: Exclude<QuestionnaireField['type'], 'section'>;
  label: string;
  help: string | null;
  required: boolean;
  displayValue: string | null;
  choiceLabels: string[];
  tableColumns: ProjectedTableColumn[];
  tableRows: string[][];
  files: ProjectedAttachment[];
  hasAnswer: boolean;
}

export interface ProjectedSection {
  id: string;
  title: string | null;
  description: string | null;
  items: ProjectedAnswerItem[];
}

export interface ReminderCooldownState {
  allowed: boolean;
  remainingMs: number;
  remainingHours: number;
  nextAllowedAt: Date | null;
}

export interface ViewerActionVisibility {
  isExpired: boolean;
  canCopyLink: boolean;
  canSendReminder: boolean;
  canRevokeLink: boolean;
  canReopen: boolean;
  canArchive: boolean;
  canExport: boolean;
  reminderCooldown: ReminderCooldownState;
}

function toSafeDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Resolves which answer snapshot (`submitted_answers` vs `draft_answers`) is primary for display,
 * while flagging if a reopened questionnaire still preserves a prior submission.
 */
export function resolveViewerAnswers(
  status: QuestionnaireStatus,
  response: QuestionnaireResponseSummary | null,
): ResolvedViewerAnswers {
  if (!response) {
    return {
      answers: {},
      source: 'empty',
      hasPreviousSubmission: false,
    };
  }

  const submitted = response.submittedAnswers;
  const draft = response.draftAnswers;
  const hasDraftKeys = Object.keys(draft).length > 0;
  const hasPreviousSubmission = submitted !== null;

  if (status === 'completed' && submitted !== null) {
    return {
      answers: submitted,
      source: 'submitted',
      hasPreviousSubmission: true,
    };
  }

  if (hasDraftKeys) {
    return {
      answers: draft,
      source: 'draft',
      hasPreviousSubmission,
    };
  }

  if (submitted !== null) {
    return {
      answers: submitted,
      source: 'submitted',
      hasPreviousSubmission: true,
    };
  }

  return {
    answers: {},
    source: 'empty',
    hasPreviousSubmission: false,
  };
}

/**
 * Formats byte size into human-readable B / KB / MB string.
 */
export function formatFileByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function toSafeEntryMap(raw: unknown): Map<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return new Map();
  }
  const map = new Map<string, unknown>();
  for (const [k, v] of Object.entries(raw)) {
    if (!FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(k)) {
      map.set(k, v);
    }
  }
  return map;
}

function resolveOptionLabel(
  options: readonly { value: string; label_en: string; label_de: string }[],
  value: string,
  displayLocale: 'en' | 'de',
): string {
  const match = options.find((opt) => opt.value === value);
  if (!match) return value;
  return displayLocale === 'de' ? match.label_de : match.label_en;
}

function formatAnswerDate(rawValue: unknown, displayLocale: 'en' | 'de'): string | null {
  if (typeof rawValue !== 'string' || !rawValue.trim()) return null;
  const trimmed = rawValue.trim();
  if (!isValidIsoCalendarDate(trimmed)) return trimmed;
  const utcDate = new Date(`${trimmed}T12:00:00.000Z`);
  return formatDate(utcDate, displayLocale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatSubFieldCellValue(
  subField: RepeatableSubField,
  rawVal: unknown,
  displayLocale: 'en' | 'de',
): string {
  if (typeof rawVal !== 'string') return '';
  const trimmed = rawVal.trim();
  if (!trimmed) return '';
  if (subField.type === 'single_choice') {
    return resolveOptionLabel(subField.options, trimmed, displayLocale);
  }
  return trimmed;
}

function projectFieldItem(
  field: Exclude<QuestionnaireField, { type: 'section' }>,
  answersMap: ReadonlyMap<string, unknown>,
  filesById: ReadonlyMap<string, QuestionnaireFileSummary>,
  filesByFieldId: ReadonlyMap<string, QuestionnaireFileSummary[]>,
  questionnaireId: string,
  displayLocale: 'en' | 'de',
): ProjectedAnswerItem {
  const label = displayLocale === 'de' ? field.label_de : field.label_en;
  const helpText = displayLocale === 'de' ? field.help_de : field.help_en;
  const help = helpText?.trim() ? helpText.trim() : null;
  const rawValue = FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(field.id)
    ? undefined
    : answersMap.get(field.id);

  const base: Omit<
    ProjectedAnswerItem,
    'displayValue' | 'choiceLabels' | 'tableColumns' | 'tableRows' | 'files' | 'hasAnswer'
  > = {
    id: field.id,
    type: field.type,
    label,
    help,
    required: field.required,
  };

  if (field.type === 'short_text' || field.type === 'long_text' || field.type === 'time') {
    const text = typeof rawValue === 'string' && rawValue.trim() ? rawValue.trim() : null;
    return {
      ...base,
      displayValue: text,
      choiceLabels: [],
      tableColumns: [],
      tableRows: [],
      files: [],
      hasAnswer: text !== null,
    };
  }

  if (field.type === 'date') {
    const formatted = formatAnswerDate(rawValue, displayLocale);
    return {
      ...base,
      displayValue: formatted,
      choiceLabels: [],
      tableColumns: [],
      tableRows: [],
      files: [],
      hasAnswer: formatted !== null,
    };
  }

  if (field.type === 'single_choice') {
    let resolved: string | null = null;
    if (typeof rawValue === 'string' && rawValue.trim()) {
      resolved = resolveOptionLabel(field.options, rawValue.trim(), displayLocale);
    } else if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const objMap = toSafeEntryMap(rawValue);
      const selected = objMap.get('selected');
      const otherText = objMap.get('otherText');
      if (typeof selected === 'string' && selected.trim()) {
        if (selected === '__other__') {
          resolved =
            typeof otherText === 'string' && otherText.trim() ? otherText.trim() : '__other__';
        } else {
          resolved = resolveOptionLabel(field.options, selected.trim(), displayLocale);
        }
      }
    }
    return {
      ...base,
      displayValue: resolved,
      choiceLabels: resolved ? [resolved] : [],
      tableColumns: [],
      tableRows: [],
      files: [],
      hasAnswer: resolved !== null,
    };
  }

  if (field.type === 'multi_choice') {
    const labels: string[] = [];
    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        if (typeof item === 'string' && item.trim()) {
          labels.push(resolveOptionLabel(field.options, item.trim(), displayLocale));
        }
      }
    } else if (rawValue && typeof rawValue === 'object') {
      const objMap = toSafeEntryMap(rawValue);
      const selectedArr = objMap.get('selected');
      const otherText = objMap.get('otherText');
      if (Array.isArray(selectedArr)) {
        for (const item of selectedArr) {
          if (typeof item === 'string' && item.trim() && item !== '__other__') {
            labels.push(resolveOptionLabel(field.options, item.trim(), displayLocale));
          }
        }
      }
      if (typeof otherText === 'string' && otherText.trim()) {
        labels.push(otherText.trim());
      }
    }
    return {
      ...base,
      displayValue: labels.length > 0 ? labels.join(', ') : null,
      choiceLabels: labels,
      tableColumns: [],
      tableRows: [],
      files: [],
      hasAnswer: labels.length > 0,
    };
  }

  if (field.type === 'repeatable_group') {
    const columns: ProjectedTableColumn[] = field.subFields.map((sub) => ({
      id: sub.id,
      label: displayLocale === 'de' ? sub.label_de : sub.label_en,
    }));
    const tableRows: string[][] = [];
    if (Array.isArray(rawValue)) {
      for (const row of rawValue) {
        const rowMap = toSafeEntryMap(row);
        if (rowMap.size === 0) continue;
        const cells = field.subFields.map((sub) =>
          formatSubFieldCellValue(sub, rowMap.get(sub.id), displayLocale),
        );
        if (cells.some((c) => c.length > 0)) {
          tableRows.push(cells);
        }
      }
    }
    return {
      ...base,
      displayValue: null,
      choiceLabels: [],
      tableColumns: columns,
      tableRows,
      files: [],
      hasAnswer: tableRows.length > 0,
    };
  }

  // file_upload
  const matchedFiles: QuestionnaireFileSummary[] = [];
  const seenFileIds = new Set<string>();
  if (Array.isArray(rawValue)) {
    for (const idCandidate of rawValue) {
      if (typeof idCandidate === 'string') {
        const f = filesById.get(idCandidate);
        if (f?.fieldId === field.id && !seenFileIds.has(f.id)) {
          seenFileIds.add(f.id);
          matchedFiles.push(f);
        }
      }
    }
  }
  const fieldFiles = filesByFieldId.get(field.id) ?? [];
  for (const f of fieldFiles) {
    if (!seenFileIds.has(f.id)) {
      seenFileIds.add(f.id);
      matchedFiles.push(f);
    }
  }

  const projectedFiles: ProjectedAttachment[] = matchedFiles.map((f) => ({
    id: f.id,
    originalFilename: f.originalFilename,
    mimeType: f.mimeType,
    byteSize: f.byteSize,
    formattedSize: formatFileByteSize(f.byteSize),
    exifStripped: f.exifStripped,
    downloadUrl: `/api/questionnaires/${questionnaireId}/files/${f.id}`,
  }));

  return {
    ...base,
    displayValue: null,
    choiceLabels: [],
    tableColumns: [],
    tableRows: [],
    files: projectedFiles,
    hasAnswer: projectedFiles.length > 0,
  };
}

/**
 * Projects `schemaSnapshot` fields + answer payloads + uploaded files into localized sections
 * for display in `QuestionnaireResponseViewer` across all 9 field types (AC-3).
 */
export function projectQuestionnaireAnswers(
  schemaSnapshot: QuestionnaireFormSchema,
  answers: Record<string, unknown>,
  files: readonly QuestionnaireFileSummary[],
  questionnaireId: string,
  displayLocale: 'en' | 'de',
): ProjectedSection[] {
  const answersMap = toSafeEntryMap(answers);
  const filesById = new Map<string, QuestionnaireFileSummary>(files.map((f) => [f.id, f]));
  const filesByFieldId = new Map<string, QuestionnaireFileSummary[]>();
  for (const f of files) {
    const existing = filesByFieldId.get(f.fieldId) ?? [];
    existing.push(f);
    filesByFieldId.set(f.fieldId, existing);
  }

  const sections: ProjectedSection[] = [];
  let currentSection: ProjectedSection | null = null;

  for (const field of schemaSnapshot.fields) {
    if (field.type === 'section') {
      const title = displayLocale === 'de' ? field.title_de : field.title_en;
      const descRaw = displayLocale === 'de' ? field.description_de : field.description_en;
      currentSection = {
        id: field.id,
        title,
        description: descRaw?.trim() ? descRaw.trim() : null,
        items: [],
      };
      sections.push(currentSection);
      continue;
    }

    if (!currentSection) {
      currentSection = {
        id: '__default_section__',
        title: null,
        description: null,
        items: [],
      };
      sections.push(currentSection);
    }

    currentSection.items.push(
      projectFieldItem(
        field,
        answersMap,
        filesById,
        filesByFieldId,
        questionnaireId,
        displayLocale,
      ),
    );
  }

  return sections;
}

/**
 * Evaluates 24-hour reminder cooldown state cleanly on the client (AC-4).
 */
export function getReminderCooldownState(
  remindedAt: Date | string | null | undefined,
  now: Date = new Date(),
): ReminderCooldownState {
  const parsed = toSafeDate(remindedAt);
  if (!parsed) {
    return {
      allowed: true,
      remainingMs: 0,
      remainingHours: 0,
      nextAllowedAt: null,
    };
  }
  const elapsedMs = now.getTime() - parsed.getTime();
  if (elapsedMs >= QUESTIONNAIRE_REMINDER_COOLDOWN_MS) {
    return {
      allowed: true,
      remainingMs: 0,
      remainingHours: 0,
      nextAllowedAt: null,
    };
  }
  const remainingMs = QUESTIONNAIRE_REMINDER_COOLDOWN_MS - Math.max(0, elapsedMs);
  return {
    allowed: false,
    remainingMs,
    remainingHours: Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000))),
    nextAllowedAt: new Date(parsed.getTime() + QUESTIONNAIRE_REMINDER_COOLDOWN_MS),
  };
}

/**
 * Computes status-based action visibility flags for `QuestionnaireResponseViewer` (AC-3, AC-4).
 */
export function getViewerActionVisibility(
  questionnaire: Pick<
    QuestionnaireOwnerView,
    'status' | 'hasActiveToken' | 'validUntil' | 'remindedAt'
  >,
  now: Date = new Date(),
): ViewerActionVisibility {
  const validUntilDate = toSafeDate(questionnaire.validUntil);
  const isDateExpired = validUntilDate !== null && validUntilDate.getTime() <= now.getTime();
  const isExpired = questionnaire.status === 'expired' || isDateExpired;
  const isActive =
    (questionnaire.status === 'sent' || questionnaire.status === 'in_progress') &&
    questionnaire.hasActiveToken &&
    !isExpired;

  return {
    isExpired,
    canCopyLink: isActive,
    canSendReminder: isActive,
    canRevokeLink:
      (questionnaire.status === 'sent' || questionnaire.status === 'in_progress') &&
      questionnaire.hasActiveToken,
    canReopen: questionnaire.status === 'completed',
    canArchive: questionnaire.status !== 'archived',
    canExport: questionnaire.status !== 'draft',
    reminderCooldown: getReminderCooldownState(questionnaire.remindedAt, now),
  };
}

const STATUS_BADGE_MAP = new Map<QuestionnaireStatus, string>([
  ['draft', 'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300'],
  ['sent', 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'],
  ['in_progress', 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'],
  ['completed', 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'],
  ['expired', 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'],
  ['archived', 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400'],
]);

export function getQuestionnaireStatusBadgeClass(status: QuestionnaireStatus): string {
  return (
    STATUS_BADGE_MAP.get(status) ??
    'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300'
  );
}

export function formatViewerDateTime(
  value: Date | string | null | undefined,
  locale: string,
  timeZone: string,
): string | null {
  const d = toSafeDate(value);
  if (!d) return null;
  return formatDateTime(d, locale, { timeZone });
}

export function formatViewerDateOnly(
  value: Date | string | null | undefined,
  locale: string,
): string | null {
  const d = toSafeDate(value);
  if (!d) return null;
  return formatDate(d, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// --- Viewer Controller ---

export type ViewerBusyAction = 'copy' | 'remind' | 'revoke' | 'reopen' | 'archive' | null;

export interface QuestionnaireViewerControllerParams {
  questionnaire: QuestionnaireOwnerView;
  setQuestionnaire: React.Dispatch<React.SetStateAction<QuestionnaireOwnerView>>;
  setShareUrl: (url: string | null) => void;
  setCopiedLink: (val: boolean) => void;
  setActionError: (msg: string | null) => void;
  setActionSuccess: (msg: string | null) => void;
  setBusyAction: (action: ViewerBusyAction) => void;
  setReopenDialogOpen: (open: boolean) => void;
  setRevokeDialogOpen: (open: boolean) => void;
  setArchiveDialogOpen: (open: boolean) => void;
  copyShareLinkAction: typeof getQuestionnaireShareLinkAction;
  sendReminderAction: typeof sendQuestionnaireReminderAction;
  revokeTokenAction: typeof revokeQuestionnaireTokenAction;
  reopenAction: typeof reopenQuestionnaireAction;
  archiveAction: typeof archiveQuestionnaireAction;
  router: { refresh: () => void; push: (url: string) => void };
  t: (key: string, values?: Record<string, string | number | Date>) => string;
}

function mapActionErrorMessage(
  res: Extract<QuestionnaireActionResult, { success: false }>,
  t: (key: string) => string,
): string {
  if (res.code === 'RATE_LIMITED') return t('errors.reminderRateLimited');
  if (res.code === 'EXPIRED') return t('errors.linkExpired');
  if (res.code === 'INVALID_TRANSITION') return t('errors.invalidTransition');
  return res.error || t('errors.generic');
}

export function createQuestionnaireViewerController(params: QuestionnaireViewerControllerParams) {
  const {
    questionnaire,
    setQuestionnaire,
    setShareUrl,
    setCopiedLink,
    setActionError,
    setActionSuccess,
    setBusyAction,
    setReopenDialogOpen,
    setRevokeDialogOpen,
    setArchiveDialogOpen,
    copyShareLinkAction,
    sendReminderAction,
    revokeTokenAction,
    reopenAction,
    archiveAction,
    router,
    t,
  } = params;

  const restoreFocusByTestId = (testId: string) => (e: Event) => {
    e.preventDefault();
    if (typeof document !== 'undefined') {
      document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus();
    }
  };

  const handleCopyLink = () => {
    void (async () => {
      setActionError(null);
      setActionSuccess(null);
      setCopiedLink(false);
      setBusyAction('copy');
      try {
        const res = await copyShareLinkAction({ questionnaireId: questionnaire.id });
        if (!res.success) {
          setActionError(mapActionErrorMessage(res, t));
          return;
        }
        const fullUrl =
          typeof window !== 'undefined' && window.location.origin
            ? `${window.location.origin}${res.data.tokenUrl}`
            : res.data.tokenUrl;
        setShareUrl(fullUrl);
        if (typeof navigator !== 'undefined' && 'clipboard' in navigator) {
          try {
            await navigator.clipboard.writeText(fullUrl);
            setCopiedLink(true);
          } catch {
            // Clipboard write permission optional; URL is visible in share input
          }
        }
        setActionSuccess(t('actions.linkReady'));
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const handleSendReminder = () => {
    void (async () => {
      setActionError(null);
      setActionSuccess(null);
      setBusyAction('remind');
      try {
        const res = await sendReminderAction({ questionnaireId: questionnaire.id });
        if (!res.success) {
          setActionError(mapActionErrorMessage(res, t));
          return;
        }
        setQuestionnaire((prev) => ({
          ...prev,
          remindedAt: res.data.remindedAt,
          reminderCount: res.data.reminderCount,
        }));
        setActionSuccess(t('actions.reminderSentSuccess'));
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const handleOpenReopenDialog = () => {
    setActionError(null);
    setReopenDialogOpen(true);
  };

  const handleCloseReopenDialog = () => {
    setReopenDialogOpen(false);
  };

  const handleReopenOpenChange = (open: boolean) => {
    if (!open) setReopenDialogOpen(false);
  };

  const handleConfirmReopen = () => {
    void (async () => {
      setActionError(null);
      setActionSuccess(null);
      setBusyAction('reopen');
      try {
        const res = await reopenAction({ questionnaireId: questionnaire.id });
        if (!res.success) {
          setActionError(mapActionErrorMessage(res, t));
          return;
        }
        setQuestionnaire((prev) => ({
          ...prev,
          status: res.data.status,
          reopenedAt: res.data.reopenedAt,
        }));
        setReopenDialogOpen(false);
        setActionSuccess(t('actions.reopenSuccess'));
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const handleOpenRevokeDialog = () => {
    setActionError(null);
    setRevokeDialogOpen(true);
  };

  const handleCloseRevokeDialog = () => {
    setRevokeDialogOpen(false);
  };

  const handleRevokeOpenChange = (open: boolean) => {
    if (!open) setRevokeDialogOpen(false);
  };

  const handleConfirmRevoke = () => {
    void (async () => {
      setActionError(null);
      setActionSuccess(null);
      setBusyAction('revoke');
      try {
        const res = await revokeTokenAction({ questionnaireId: questionnaire.id });
        if (!res.success) {
          setActionError(mapActionErrorMessage(res, t));
          return;
        }
        setQuestionnaire((prev) => ({
          ...prev,
          tokenRevokedAt: res.data.tokenRevokedAt,
          hasActiveToken: false,
        }));
        setShareUrl(null);
        setRevokeDialogOpen(false);
        setActionSuccess(t('actions.revokeSuccess'));
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const handleOpenArchiveDialog = () => {
    setActionError(null);
    setArchiveDialogOpen(true);
  };

  const handleCloseArchiveDialog = () => {
    setArchiveDialogOpen(false);
  };

  const handleArchiveOpenChange = (open: boolean) => {
    if (!open) setArchiveDialogOpen(false);
  };

  const handleConfirmArchive = () => {
    void (async () => {
      setActionError(null);
      setActionSuccess(null);
      setBusyAction('archive');
      try {
        const res = await archiveAction({ questionnaireId: questionnaire.id });
        if (!res.success) {
          setActionError(mapActionErrorMessage(res, t));
          return;
        }
        setQuestionnaire((prev) => ({
          ...prev,
          status: res.data.status,
          tokenRevokedAt: res.data.tokenRevokedAt,
          hasActiveToken: false,
        }));
        setShareUrl(null);
        setArchiveDialogOpen(false);
        setActionSuccess(t('actions.archiveSuccess'));
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    })();
  };

  return {
    handleCopyLink,
    handleSendReminder,
    handleOpenReopenDialog,
    handleCloseReopenDialog,
    handleReopenOpenChange,
    handleReopenCloseAutoFocus: restoreFocusByTestId('reopen-questionnaire-btn'),
    handleConfirmReopen,
    handleOpenRevokeDialog,
    handleCloseRevokeDialog,
    handleRevokeOpenChange,
    handleRevokeCloseAutoFocus: restoreFocusByTestId('revoke-link-btn'),
    handleConfirmRevoke,
    handleOpenArchiveDialog,
    handleCloseArchiveDialog,
    handleArchiveOpenChange,
    handleArchiveCloseAutoFocus: restoreFocusByTestId('archive-questionnaire-btn'),
    handleConfirmArchive,
  };
}
