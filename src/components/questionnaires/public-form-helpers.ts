import type * as React from 'react';
import type {
  QuestionnaireField,
  QuestionnaireFormSchema,
  QuestionnaireUploadMimeType,
} from '@/lib/questionnaires/schema';
import {
  FORBIDDEN_QUESTIONNAIRE_KEY_SET,
  isValidIsoCalendarDate,
} from '@/lib/questionnaires/schema';
import { formatDate, formatDateTime } from '@/lib/formatters';
import type {
  PublicQuestionnaireActionResult,
  SaveQuestionnaireDraftResult,
  SubmitQuestionnaireResult,
} from '@/server/questionnaires/public-actions';

export const AUTOSAVE_DEBOUNCE_MS = 1500;
const TIME_24H_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const OTHER_SENTINEL = '__other__';
const MAX_OTHER_TEXT_LENGTH = 500;

export type PublicTranslator = (key: string, params?: Record<string, string | number>) => string;

export interface PublicQuestionnaireDto {
  id: string;
  title: string;
  description: string | null;
  locale: 'en' | 'de';
  status: 'sent' | 'in_progress' | 'completed';
  schemaSnapshot: QuestionnaireFormSchema;
  dueAt: string | null;
  validUntil: string | null;
  submittedAt: string | null;
  draftRevision: number;
  draftSavedAt: string | null;
  draftAnswers: Record<string, unknown>;
  submittedAnswers: Record<string, unknown> | null;
}

export interface PublicQuestionnaireFileDto {
  id: string;
  fieldId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  exifStripped: boolean;
  createdAt: string;
}

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

export interface DraftConflictState {
  clientRevision: number;
  serverRevision: number;
}

export interface FormSectionGroup {
  id: string;
  title: string | null;
  description: string | null;
  fields: Exclude<QuestionnaireField, { type: 'section' }>[];
}

export type ClientValidationErrors = Record<string, string>;

export type SaveDraftFn = (payload: {
  token: string;
  answers: Record<string, unknown>;
  expectedRevision: number;
}) => Promise<PublicQuestionnaireActionResult<SaveQuestionnaireDraftResult>>;

export type SubmitQuestionnaireFn = (payload: {
  token: string;
  answers: Record<string, unknown>;
  expectedRevision: number;
}) => Promise<PublicQuestionnaireActionResult<SubmitQuestionnaireResult>>;

export function getLocalizedFieldText(en: string, de: string, locale: 'en' | 'de'): string {
  return locale === 'de' ? de : en;
}

export function formatPublicDate(
  isoOrDate: string | null | undefined,
  locale: 'en' | 'de',
): string {
  if (!isoOrDate) return '';
  const dateObj = new Date(isoOrDate);
  if (Number.isNaN(dateObj.getTime())) return '';
  return formatDate(dateObj, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatPublicDateTime(
  isoOrDate: string | null | undefined,
  locale: 'en' | 'de',
): string {
  if (!isoOrDate) return '';
  const dateObj = new Date(isoOrDate);
  if (Number.isNaN(dateObj.getTime())) return '';
  return formatDateTime(dateObj, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatPublicTimeOnly(
  isoOrDate: string | null | undefined,
  locale: 'en' | 'de',
): string {
  if (!isoOrDate) return '';
  const dateObj = new Date(isoOrDate);
  if (Number.isNaN(dateObj.getTime())) return '';
  const formatted = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: locale === 'de' ? false : undefined,
  }).format(dateObj);
  return formatted.replace(/[\u00a0\u202F]/g, ' ');
}

export function formatPublicFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toSafeMap(raw: unknown): Map<string, unknown> {
  if (!isPlainRecord(raw)) return new Map();
  const result = new Map<string, unknown>();
  for (const [key, val] of Object.entries(raw)) {
    if (!FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(key)) {
      result.set(key, val);
    }
  }
  return result;
}

export function createEmptyRepeatableRow(
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
): Record<string, string> {
  const entries = field.subFields.map((sf) => [sf.id, ''] as const);
  return Object.fromEntries(entries);
}

export function addRepeatableRow(
  rows: readonly Record<string, string>[],
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
): Record<string, string>[] {
  if (rows.length >= field.maxItems) {
    return rows.map((r) => ({ ...r }));
  }
  return [...rows.map((r) => ({ ...r })), createEmptyRepeatableRow(field)];
}

export function removeRepeatableRow(
  rows: readonly Record<string, string>[],
  index: number,
  minItems: number,
): Record<string, string>[] {
  if (rows.length <= minItems || index < 0 || index >= rows.length) {
    return rows.map((r) => ({ ...r }));
  }
  return rows.filter((_, idx) => idx !== index).map((r) => ({ ...r }));
}

export function moveRepeatableRowUp(
  rows: readonly Record<string, string>[],
  index: number,
): Record<string, string>[] {
  if (index <= 0 || index >= rows.length) {
    return rows.map((r) => ({ ...r }));
  }
  const next = rows.map((r) => ({ ...r }));
  const prev = next.at(index - 1);
  const curr = next.at(index);
  if (!prev || !curr) return next;
  next.splice(index - 1, 2, curr, prev);
  return next;
}

export function moveRepeatableRowDown(
  rows: readonly Record<string, string>[],
  index: number,
): Record<string, string>[] {
  if (index < 0 || index >= rows.length - 1) {
    return rows.map((r) => ({ ...r }));
  }
  const next = rows.map((r) => ({ ...r }));
  const curr = next.at(index);
  const after = next.at(index + 1);
  if (!curr || !after) return next;
  next.splice(index, 2, after, curr);
  return next;
}

export function updateRepeatableRowCell(
  rows: readonly Record<string, string>[],
  rowIndex: number,
  subFieldId: string,
  value: string,
): Record<string, string>[] {
  if (FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(subFieldId)) {
    return rows.map((r) => ({ ...r }));
  }
  return rows.map((row, idx) => {
    if (idx !== rowIndex) return { ...row };
    const rowMap = new Map(Object.entries(row));
    rowMap.set(subFieldId, value);
    return Object.fromEntries(rowMap);
  });
}

function hydrateRepeatableRows(
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
  rawValue: unknown,
): Record<string, string>[] {
  const validSubIds = new Set(field.subFields.map((sf) => sf.id));
  if (Array.isArray(rawValue) && rawValue.length > 0) {
    return rawValue.slice(0, field.maxItems).map((item) => {
      const base = createEmptyRepeatableRow(field);
      const baseMap = new Map(Object.entries(base));
      if (isPlainRecord(item)) {
        for (const [k, v] of Object.entries(item)) {
          if (validSubIds.has(k) && typeof v === 'string') {
            baseMap.set(k, v);
          }
        }
      }
      return Object.fromEntries(baseMap);
    });
  }
  const rows: Record<string, string>[] = [];
  for (let i = 0; i < field.minItems; i += 1) {
    rows.push(createEmptyRepeatableRow(field));
  }
  return rows;
}

/**
 * Hydrates normalized answer map from `submittedAnswers` (if completed) or `draftAnswers`,
 * initializing safe defaults for every field and reconciling uploaded file IDs.
 */
export function hydrateInitialAnswers(
  schema: QuestionnaireFormSchema,
  status: 'sent' | 'in_progress' | 'completed',
  draftAnswers: Record<string, unknown>,
  submittedAnswers: Record<string, unknown> | null,
  initialFiles: readonly PublicQuestionnaireFileDto[] = [],
): Record<string, unknown> {
  const sourceRaw =
    status === 'completed' && submittedAnswers !== null ? submittedAnswers : draftAnswers;
  const sourceMap = toSafeMap(sourceRaw);
  const filesByField = new Map<string, string[]>();
  for (const file of initialFiles) {
    const existing = filesByField.get(file.fieldId) ?? [];
    existing.push(file.id);
    filesByField.set(file.fieldId, existing);
  }

  const hydratedEntries: [string, unknown][] = [];

  for (const field of schema.fields) {
    if (field.type === 'section') continue;
    const rawVal = sourceMap.get(field.id);

    if (
      field.type === 'short_text' ||
      field.type === 'long_text' ||
      field.type === 'date' ||
      field.type === 'time'
    ) {
      hydratedEntries.push([field.id, typeof rawVal === 'string' ? rawVal : '']);
      continue;
    }

    if (field.type === 'single_choice') {
      const valMap = toSafeMap(rawVal);
      const selected =
        typeof valMap.get('selected') === 'string' ? (valMap.get('selected') as string) : '';
      const otherText = valMap.get('otherText');
      hydratedEntries.push([
        field.id,
        typeof otherText === 'string' ? { selected, otherText } : { selected },
      ]);
      continue;
    }

    if (field.type === 'multi_choice') {
      const valMap = toSafeMap(rawVal);
      const selectedRaw = valMap.get('selected');
      const selected = Array.isArray(selectedRaw)
        ? selectedRaw.filter((item): item is string => typeof item === 'string')
        : [];
      const otherText = valMap.get('otherText');
      hydratedEntries.push([
        field.id,
        typeof otherText === 'string' ? { selected, otherText } : { selected },
      ]);
      continue;
    }

    if (field.type === 'repeatable_group') {
      hydratedEntries.push([field.id, hydrateRepeatableRows(field, rawVal)]);
      continue;
    }

    // file_upload
    const knownFieldFiles = filesByField.get(field.id);
    if (knownFieldFiles && knownFieldFiles.length > 0) {
      hydratedEntries.push([field.id, knownFieldFiles.slice(0, field.maxFiles)]);
    } else if (Array.isArray(rawVal)) {
      const validIds = rawVal.filter((id): id is string => typeof id === 'string');
      hydratedEntries.push([field.id, validIds]);
    } else {
      hydratedEntries.push([field.id, []]);
    }
  }

  return Object.fromEntries(hydratedEntries);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([k, v]) => !FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, canonicalizeValue(v)] as const);
  return Object.fromEntries(entries);
}

export function canonicalizeAnswersForComparison(answers: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(answers));
}

export function areAnswersEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return canonicalizeAnswersForComparison(a) === canonicalizeAnswersForComparison(b);
}

export function groupFieldsBySection(
  schema: QuestionnaireFormSchema,
  locale: 'en' | 'de',
): FormSectionGroup[] {
  const groups: FormSectionGroup[] = [];
  let current: FormSectionGroup = {
    id: '__intro__',
    title: null,
    description: null,
    fields: [],
  };

  for (const field of schema.fields) {
    if (field.type === 'section') {
      if (current.title !== null || current.fields.length > 0) {
        groups.push(current);
      }
      current = {
        id: field.id,
        title: getLocalizedFieldText(field.title_en, field.title_de, locale),
        description:
          field.description_en || field.description_de
            ? getLocalizedFieldText(
                field.description_en ?? '',
                field.description_de ?? '',
                locale,
              ) || null
            : null,
        fields: [],
      };
    } else {
      current.fields.push(field);
    }
  }

  if (current.title !== null || current.fields.length > 0 || groups.length === 0) {
    groups.push(current);
  }

  return groups;
}

export function getAnswerValue(answers: Record<string, unknown>, fieldId: string): unknown {
  return new Map(Object.entries(answers)).get(fieldId);
}

export function setAnswerValue(
  answers: Record<string, unknown>,
  fieldId: string,
  value: unknown,
): Record<string, unknown> {
  if (FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(fieldId)) {
    return answers;
  }
  const map = new Map(Object.entries(answers));
  map.set(fieldId, value);
  return Object.fromEntries(map);
}

export function validateAnswersForSubmit(
  schema: QuestionnaireFormSchema,
  answers: Record<string, unknown>,
  locale: 'en' | 'de',
  t: PublicTranslator,
): {
  valid: boolean;
  errors: ClientValidationErrors;
  firstErrorFieldId: string | null;
  firstErrorSectionIndex: number;
} {
  const sections = groupFieldsBySection(schema, locale);
  const errorEntries: [string, string][] = [];
  let firstErrorFieldId: string | null = null;
  let firstErrorSectionIndex = 0;

  const recordError = (key: string, message: string, sectionIdx: number) => {
    errorEntries.push([key, message]);
    if (firstErrorFieldId === null) {
      firstErrorFieldId = key;
      firstErrorSectionIndex = sectionIdx;
    }
  };

  for (const [sectionIdx, section] of sections.entries()) {
    for (const field of section.fields) {
      const val = getAnswerValue(answers, field.id);

      if (field.type === 'short_text' || field.type === 'long_text') {
        const text = typeof val === 'string' ? val : '';
        if (field.required && text.trim().length === 0) {
          recordError(field.id, t('validation.required'), sectionIdx);
        } else if (text.length > field.maxLength) {
          recordError(field.id, t('validation.maxLength', { max: field.maxLength }), sectionIdx);
        }
      } else if (field.type === 'single_choice') {
        const valMap = toSafeMap(val);
        const selected =
          typeof valMap.get('selected') === 'string' ? (valMap.get('selected') as string) : '';
        const otherText =
          typeof valMap.get('otherText') === 'string' ? (valMap.get('otherText') as string) : '';
        if (field.required && selected === '') {
          recordError(field.id, t('validation.required'), sectionIdx);
        } else if (
          field.allowOther &&
          selected === OTHER_SENTINEL &&
          otherText.trim().length === 0
        ) {
          recordError(field.id, t('validation.otherRequired'), sectionIdx);
        } else if (otherText.length > MAX_OTHER_TEXT_LENGTH) {
          recordError(
            field.id,
            t('validation.maxLength', { max: MAX_OTHER_TEXT_LENGTH }),
            sectionIdx,
          );
        }
      } else if (field.type === 'multi_choice') {
        const valMap = toSafeMap(val);
        const selectedRaw = valMap.get('selected');
        const selected = Array.isArray(selectedRaw)
          ? selectedRaw.filter((item): item is string => typeof item === 'string')
          : [];
        const otherText =
          typeof valMap.get('otherText') === 'string' ? (valMap.get('otherText') as string) : '';
        if (field.required && selected.length === 0) {
          recordError(field.id, t('validation.required'), sectionIdx);
        } else if (field.minSelections !== undefined && selected.length < field.minSelections) {
          recordError(
            field.id,
            t('validation.minSelections', { min: field.minSelections }),
            sectionIdx,
          );
        } else if (field.maxSelections !== undefined && selected.length > field.maxSelections) {
          recordError(
            field.id,
            t('validation.maxSelections', { max: field.maxSelections }),
            sectionIdx,
          );
        } else if (
          field.allowOther &&
          selected.includes(OTHER_SENTINEL) &&
          otherText.trim().length === 0
        ) {
          recordError(field.id, t('validation.otherRequired'), sectionIdx);
        }
      } else if (field.type === 'date') {
        const dateStr = typeof val === 'string' ? val : '';
        if (dateStr === '') {
          if (field.required) {
            recordError(field.id, t('validation.required'), sectionIdx);
          }
        } else if (!isValidIsoCalendarDate(dateStr)) {
          recordError(field.id, t('validation.invalidDate'), sectionIdx);
        } else if (field.minDate && dateStr < field.minDate) {
          recordError(
            field.id,
            t('validation.dateTooEarly', { minDate: field.minDate }),
            sectionIdx,
          );
        } else if (field.maxDate && dateStr > field.maxDate) {
          recordError(
            field.id,
            t('validation.dateTooLate', { maxDate: field.maxDate }),
            sectionIdx,
          );
        }
      } else if (field.type === 'time') {
        const timeStr = typeof val === 'string' ? val : '';
        if (timeStr === '') {
          if (field.required) {
            recordError(field.id, t('validation.required'), sectionIdx);
          }
        } else if (!TIME_24H_PATTERN.test(timeStr)) {
          recordError(field.id, t('validation.invalidTime'), sectionIdx);
        }
      } else if (field.type === 'repeatable_group') {
        const rows = Array.isArray(val) ? (val as Record<string, string>[]) : [];
        const effectiveMin = field.required ? Math.max(1, field.minItems) : field.minItems;
        if (rows.length < effectiveMin && (field.required || rows.length > 0)) {
          recordError(field.id, t('validation.minItems', { min: effectiveMin }), sectionIdx);
        }
        for (const [rowIdx, row] of rows.entries()) {
          const rowMap = toSafeMap(row);
          for (const sub of field.subFields) {
            const rawSub = rowMap.get(sub.id);
            const subVal = typeof rawSub === 'string' ? rawSub : '';
            const subKey = `${field.id}.${String(rowIdx)}.${sub.id}`;
            if (sub.required && subVal.trim().length === 0) {
              recordError(subKey, t('validation.required'), sectionIdx);
            } else if (sub.type === 'time' && subVal !== '' && !TIME_24H_PATTERN.test(subVal)) {
              recordError(subKey, t('validation.invalidTime'), sectionIdx);
            } else if (
              (sub.type === 'short_text' || sub.type === 'long_text') &&
              subVal.length > sub.maxLength
            ) {
              recordError(subKey, t('validation.maxLength', { max: sub.maxLength }), sectionIdx);
            }
          }
        }
      } else {
        const fileIds = Array.isArray(val) ? val : [];
        if (field.required && fileIds.length === 0) {
          recordError(field.id, t('validation.requiredFiles'), sectionIdx);
        }
      }
    }
  }

  return {
    valid: errorEntries.length === 0,
    errors: Object.fromEntries(errorEntries),
    firstErrorFieldId,
    firstErrorSectionIndex,
  };
}

const MIME_LABEL_MAP = new Map<QuestionnaireUploadMimeType, string>([
  ['image/jpeg', 'JPEG'],
  ['image/png', 'PNG'],
  ['image/webp', 'WebP'],
  ['application/pdf', 'PDF'],
]);

export function getAcceptAttribute(
  allowedMimeTypes: readonly QuestionnaireUploadMimeType[],
): string {
  return allowedMimeTypes.join(',');
}

export function formatAllowedTypesHint(
  allowedMimeTypes: readonly QuestionnaireUploadMimeType[],
): string {
  return allowedMimeTypes.map((mime) => MIME_LABEL_MAP.get(mime) ?? mime).join(', ');
}

export function validateFileBeforeUpload(
  file: { name: string; type: string; size: number },
  field: Extract<QuestionnaireField, { type: 'file_upload' }>,
  existingCount: number,
  t: PublicTranslator,
): string | null {
  if (existingCount >= field.maxFiles) {
    return t('fileUpload.maxFilesReached', { maxFiles: field.maxFiles });
  }
  const maxBytes = field.maxFileSizeMb * 1024 * 1024;
  if (file.size <= 0 || file.size > maxBytes) {
    return t('fileUpload.fileTooLarge', { maxSizeMb: field.maxFileSizeMb });
  }
  if (file.type && !field.allowedMimeTypes.includes(file.type as QuestionnaireUploadMimeType)) {
    return t('fileUpload.unsupportedType', {
      types: formatAllowedTypesHint(field.allowedMimeTypes),
    });
  }
  return null;
}

export function mapPublicQuestionnaireError(code: string, t: PublicTranslator): string {
  switch (code) {
    case 'CONFLICT':
      return t('errors.CONFLICT');
    case 'ALREADY_COMPLETED':
      return t('errors.ALREADY_COMPLETED');
    case 'REVOKED':
      return t('errors.REVOKED');
    case 'EXPIRED':
      return t('errors.EXPIRED');
    case 'RATE_LIMITED':
      return t('errors.RATE_LIMITED');
    case 'SERVICE_UNAVAILABLE':
      return t('errors.SERVICE_UNAVAILABLE');
    case 'VALIDATION_FAILED':
      return t('errors.VALIDATION_FAILED');
    default:
      return t('errors.GENERIC');
  }
}

export function resolvePublicUploadBasePath(token: string, uploadBasePath?: string): string {
  if (uploadBasePath?.trim()) {
    return uploadBasePath.trim().replaceAll(/\/+$/g, '');
  }
  return `/api/public/q/${encodeURIComponent(token)}/files`;
}

export function buildReadOnlyAnswerSummary(
  field: Exclude<QuestionnaireField, { type: 'section' }>,
  value: unknown,
  allFiles: readonly PublicQuestionnaireFileDto[],
  locale: 'en' | 'de',
): {
  text: string | null;
  rows: Record<string, string>[];
  files: PublicQuestionnaireFileDto[];
} {
  if (field.type === 'repeatable_group') {
    const rawArr: unknown[] = Array.isArray(value) ? (value as unknown[]) : [];
    const rows: Record<string, string>[] = rawArr.filter(isPlainRecord).map((r) => {
      const entries: [string, string][] = Object.entries(r).map(([k, v]) => [
        k,
        typeof v === 'string' ? v : '',
      ]);
      return Object.fromEntries(entries);
    });
    return { text: null, rows, files: [] };
  }

  if (field.type === 'file_upload') {
    const fieldFiles = allFiles.filter((f) => f.fieldId === field.id);
    return { text: null, rows: [], files: fieldFiles };
  }

  if (field.type === 'single_choice') {
    const valMap = toSafeMap(value);
    const selected =
      typeof valMap.get('selected') === 'string' ? (valMap.get('selected') as string) : '';
    const otherText =
      typeof valMap.get('otherText') === 'string' ? (valMap.get('otherText') as string) : '';
    if (!selected) return { text: null, rows: [], files: [] };
    if (selected === OTHER_SENTINEL) {
      return { text: otherText.trim() || null, rows: [], files: [] };
    }
    const opt = field.options.find((o) => o.value === selected);
    return {
      text: opt ? getLocalizedFieldText(opt.label_en, opt.label_de, locale) : selected,
      rows: [],
      files: [],
    };
  }

  if (field.type === 'multi_choice') {
    const valMap = toSafeMap(value);
    const selectedRaw = valMap.get('selected');
    const selected = Array.isArray(selectedRaw)
      ? selectedRaw.filter((item): item is string => typeof item === 'string')
      : [];
    const otherText =
      typeof valMap.get('otherText') === 'string' ? (valMap.get('otherText') as string) : '';
    const labels = selected
      .map((val) => {
        if (val === OTHER_SENTINEL) return otherText.trim();
        const opt = field.options.find((o) => o.value === val);
        return opt ? getLocalizedFieldText(opt.label_en, opt.label_de, locale) : val;
      })
      .filter((s) => s.length > 0);
    return {
      text: labels.length > 0 ? labels.join(', ') : null,
      rows: [],
      files: [],
    };
  }

  if (field.type === 'date') {
    if (typeof value !== 'string' || !value.trim()) {
      return { text: null, rows: [], files: [] };
    }
    if (isValidIsoCalendarDate(value.trim())) {
      return {
        text: formatPublicDate(`${value.trim()}T12:00:00.000Z`, locale),
        rows: [],
        files: [],
      };
    }
    return { text: value.trim(), rows: [], files: [] };
  }

  const str = typeof value === 'string' ? value.trim() : '';
  return { text: str.length > 0 ? str : null, rows: [], files: [] };
}

export interface CreatePublicQuestionnaireControllerParams {
  token: string;
  schema: QuestionnaireFormSchema;
  locale: 'en' | 'de';
  t: PublicTranslator;
  getAnswers: () => Record<string, unknown>;
  getStatus: () => 'sent' | 'in_progress' | 'completed';
  getRevision: () => number;
  getIsDirty: () => boolean;
  setAnswers: (next: Record<string, unknown>) => void;
  setSavedSnapshot: (snapshot: Record<string, unknown>) => void;
  setRevision: (rev: number) => void;
  setStatus: (status: 'sent' | 'in_progress' | 'completed') => void;
  setSubmittedAt: (iso: string | null) => void;
  setLastSavedAt: (iso: string | null) => void;
  setAutosaveStatus: (status: AutosaveStatus) => void;
  setAutosaveMessage: (msg: string | null) => void;
  setConflict: (conflict: DraftConflictState | null) => void;
  setErrors: (errors: ClientValidationErrors) => void;
  setSectionIndex: (index: number) => void;
  setIsSubmitting: (submitting: boolean) => void;
  setSubmitError: (msg: string | null) => void;
  onSaveDraft: SaveDraftFn;
  onSubmit: SubmitQuestionnaireFn;
}

export function createPublicQuestionnaireController(
  params: CreatePublicQuestionnaireControllerParams,
) {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightSave = false;

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const saveDraftNow = async (overrideAnswers?: Record<string, unknown>): Promise<boolean> => {
    clearDebounce();
    if (params.getStatus() === 'completed' || inFlightSave) {
      return false;
    }
    inFlightSave = true;
    params.setAutosaveStatus('saving');
    params.setAutosaveMessage(params.t('autosave.saving'));

    const snapshotToSave = overrideAnswers ?? params.getAnswers();
    const expectedRevision = params.getRevision();

    try {
      const result = await params.onSaveDraft({
        token: params.token,
        answers: snapshotToSave,
        expectedRevision,
      });

      if (result.success) {
        params.setRevision(result.data.draftRevision);
        params.setStatus('in_progress');
        params.setLastSavedAt(result.data.draftSavedAt);
        params.setSavedSnapshot(snapshotToSave);
        params.setConflict(null);
        params.setAutosaveStatus('saved');
        params.setAutosaveMessage(
          params.t('autosave.savedAt', {
            time: formatPublicTimeOnly(result.data.draftSavedAt, params.locale),
          }),
        );
        return true;
      }

      if (result.code === 'CONFLICT') {
        params.setAutosaveStatus('conflict');
        params.setAutosaveMessage(params.t('autosave.conflict'));
        params.setConflict({
          clientRevision: expectedRevision,
          serverRevision: result.serverRevision ?? expectedRevision + 1,
        });
        return false;
      }

      params.setAutosaveStatus('error');
      params.setAutosaveMessage(mapPublicQuestionnaireError(result.code, params.t));
      return false;
    } catch {
      params.setAutosaveStatus('error');
      params.setAutosaveMessage(params.t('autosave.error'));
      return false;
    } finally {
      inFlightSave = false;
    }
  };

  const scheduleDebouncedSave = (nextAnswers: Record<string, unknown>) => {
    clearDebounce();
    if (params.getStatus() === 'completed') return;
    debounceTimer = setTimeout(() => {
      void saveDraftNow(nextAnswers);
    }, AUTOSAVE_DEBOUNCE_MS);
  };

  const updateFieldAnswer = (fieldId: string, value: unknown, immediateSave = false) => {
    if (params.getStatus() === 'completed') return;
    const nextAnswers = setAnswerValue(params.getAnswers(), fieldId, value);
    params.setAnswers(nextAnswers);
    params.setSubmitError(null);
    if (immediateSave) {
      void saveDraftNow(nextAnswers);
    } else {
      scheduleDebouncedSave(nextAnswers);
    }
  };

  const switchSection = async (nextIndex: number) => {
    if (params.getIsDirty() && params.getStatus() !== 'completed') {
      await saveDraftNow();
    }
    params.setSectionIndex(nextIndex);
  };

  const submitForm = async () => {
    if (params.getStatus() === 'completed') return;
    clearDebounce();
    params.setSubmitError(null);

    const currentAnswers = params.getAnswers();
    const validation = validateAnswersForSubmit(
      params.schema,
      currentAnswers,
      params.locale,
      params.t,
    );
    params.setErrors(validation.errors);

    if (!validation.valid) {
      params.setSectionIndex(validation.firstErrorSectionIndex);
      params.setSubmitError(params.t('validation.summaryError'));
      return;
    }

    params.setIsSubmitting(true);
    try {
      const expectedRevision = params.getRevision();
      const result = await params.onSubmit({
        token: params.token,
        answers: currentAnswers,
        expectedRevision,
      });

      if (result.success) {
        params.setSavedSnapshot(currentAnswers);
        params.setStatus('completed');
        params.setSubmittedAt(result.data.submittedAt);
        params.setConflict(null);
        params.setAutosaveStatus('saved');
        params.setAutosaveMessage(params.t('autosave.saved'));
        return;
      }

      if (result.code === 'CONFLICT') {
        params.setAutosaveStatus('conflict');
        params.setAutosaveMessage(params.t('autosave.conflict'));
        params.setConflict({
          clientRevision: expectedRevision,
          serverRevision: result.serverRevision ?? expectedRevision + 1,
        });
        return;
      }

      if (result.code === 'VALIDATION_FAILED' && result.missingFieldIds?.length) {
        const missingEntries = result.missingFieldIds.map(
          (id) => [id, params.t('validation.required')] as const,
        );
        params.setErrors(Object.fromEntries(missingEntries));
      }
      params.setSubmitError(mapPublicQuestionnaireError(result.code, params.t));
    } catch {
      params.setSubmitError(params.t('errors.GENERIC'));
    } finally {
      params.setIsSubmitting(false);
    }
  };

  return {
    updateFieldAnswer,
    saveDraftNow,
    switchSection,
    submitForm,
    dispose: clearDebounce,
  };
}

export function createRepeatableGroupController(params: {
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>;
  getRows: () => readonly Record<string, string>[];
  onChange: (nextRows: Record<string, string>[]) => void;
}) {
  return {
    handleAdd: () => {
      params.onChange(addRepeatableRow(params.getRows(), params.field));
    },
    handleRemove: (index: number) => {
      params.onChange(removeRepeatableRow(params.getRows(), index, params.field.minItems));
    },
    handleMoveUp: (index: number) => {
      params.onChange(moveRepeatableRowUp(params.getRows(), index));
    },
    handleMoveDown: (index: number) => {
      params.onChange(moveRepeatableRowDown(params.getRows(), index));
    },
    handleUpdateCell: (rowIndex: number, subFieldId: string, value: string) => {
      params.onChange(updateRepeatableRowCell(params.getRows(), rowIndex, subFieldId, value));
    },
  };
}

export function createRepeatableDomHandlers(
  controller: ReturnType<typeof createRepeatableGroupController>,
) {
  return {
    handleRowButtonClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      const idx = Number(e.currentTarget.dataset.rowIndex);
      const action = e.currentTarget.dataset.rowAction;
      if (!Number.isInteger(idx)) return;
      if (action === 'up') controller.handleMoveUp(idx);
      else if (action === 'down') controller.handleMoveDown(idx);
      else if (action === 'remove') controller.handleRemove(idx);
    },
    handleSubFieldChange: (
      e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
    ) => {
      const idx = Number(e.currentTarget.dataset.rowIndex);
      const subId = e.currentTarget.dataset.subfieldId;
      if (!Number.isInteger(idx) || !subId) return;
      controller.handleUpdateCell(idx, subId, e.currentTarget.value);
    },
    handleAddClick: () => {
      controller.handleAdd();
    },
  };
}

export function createRepeatableDomHandlersFromValues(
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
  rows: readonly Record<string, string>[],
  onChange: (nextRows: Record<string, string>[], fieldId?: string) => void,
) {
  const controller = createRepeatableGroupController({
    field,
    getRows: () => rows,
    onChange: (nextRows) => {
      onChange(nextRows, field.id);
    },
  });
  return createRepeatableDomHandlers(controller);
}

export function createFileUploadDomHandlers(
  controller: ReturnType<typeof createFileUploadController>,
) {
  return {
    handleFileInputChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const selected = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (!selected) return;
      void controller.uploadFile(selected);
    },
    handleDeleteClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      const fileId = e.currentTarget.dataset.fileId;
      if (!fileId) return;
      void controller.deleteFile(fileId);
    },
  };
}

export function createFileUploadDomHandlersFromProps(params: {
  field: Extract<QuestionnaireField, { type: 'file_upload' }>;
  token: string;
  uploadBasePath?: string;
  t: PublicTranslator;
  files: readonly PublicQuestionnaireFileDto[];
  selectedFileIds: readonly string[];
  setIsUploading: (busy: boolean) => void;
  setDeletingId: (id: string | null) => void;
  setLocalError: (msg: string | null) => void;
  onFilesChanged: (
    nextFileIds: string[],
    nextAllFiles: PublicQuestionnaireFileDto[],
    fieldId?: string,
  ) => void;
}) {
  const controller = createFileUploadController({
    field: params.field,
    token: params.token,
    uploadBasePath: params.uploadBasePath,
    t: params.t,
    getFiles: () => params.files,
    getSelectedIds: () => params.selectedFileIds,
    setIsUploading: params.setIsUploading,
    setDeletingId: params.setDeletingId,
    setLocalError: params.setLocalError,
    onFilesChanged: (nextIds, nextAll) => {
      params.onFilesChanged(nextIds, nextAll, params.field.id);
    },
  });
  return createFileUploadDomHandlers(controller);
}

export interface PublicQuestionnaireRuntimeState {
  answers: Record<string, unknown>;
  status: 'sent' | 'in_progress' | 'completed';
  revision: number;
  isDirty: boolean;
}

export function createPublicQuestionnaireRuntime(
  initial: PublicQuestionnaireRuntimeState,
): PublicQuestionnaireRuntimeState {
  return {
    answers: initial.answers,
    status: initial.status,
    revision: initial.revision,
    isDirty: initial.isDirty,
  };
}

export function syncPublicQuestionnaireRuntime(
  runtime: PublicQuestionnaireRuntimeState,
  next: PublicQuestionnaireRuntimeState,
): void {
  runtime.answers = next.answers;
  runtime.status = next.status;
  runtime.revision = next.revision;
  runtime.isDirty = next.isDirty;
}

export function createPublicQuestionnaireDomHandlers(params: {
  getController: () => ReturnType<typeof createPublicQuestionnaireController>;
  getAnswers: () => Record<string, unknown>;
  sectionCount: number;
  onFilesUpdated: (nextAllFiles: PublicQuestionnaireFileDto[]) => void;
}) {
  return {
    handleTextChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId) return;
      params.getController().updateFieldAnswer(fieldId, e.currentTarget.value);
    },
    handleSingleChoiceChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId) return;
      const current = getAnswerValue(params.getAnswers(), fieldId) as
        { selected?: string; otherText?: string } | undefined;
      const selected = e.currentTarget.value;
      const next =
        selected === OTHER_SENTINEL
          ? { selected, otherText: current?.otherText ?? '' }
          : { selected };
      params.getController().updateFieldAnswer(fieldId, next);
    },
    handleSingleOtherTextChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId) return;
      params.getController().updateFieldAnswer(fieldId, {
        selected: OTHER_SENTINEL,
        otherText: e.currentTarget.value,
      });
    },
    handleMultiChoiceChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId) return;
      const optionValue = e.currentTarget.value;
      const checked = e.currentTarget.checked;
      const current = getAnswerValue(params.getAnswers(), fieldId) as
        { selected?: string[]; otherText?: string } | undefined;
      const existing = Array.isArray(current?.selected) ? current.selected : [];
      const nextSelected = checked
        ? Array.from(new Set([...existing, optionValue]))
        : existing.filter((v) => v !== optionValue);
      const next =
        nextSelected.includes(OTHER_SENTINEL) && typeof current?.otherText === 'string'
          ? { selected: nextSelected, otherText: current.otherText }
          : { selected: nextSelected };
      params.getController().updateFieldAnswer(fieldId, next);
    },
    handleMultiOtherTextChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId) return;
      const current = getAnswerValue(params.getAnswers(), fieldId) as
        { selected?: string[] } | undefined;
      const existing = Array.isArray(current?.selected) ? current.selected : [];
      const nextSelected = existing.includes(OTHER_SENTINEL)
        ? existing
        : [...existing, OTHER_SENTINEL];
      params.getController().updateFieldAnswer(fieldId, {
        selected: nextSelected,
        otherText: e.currentTarget.value,
      });
    },
    handleRepeatableChange: (fieldId: string, rows: Record<string, string>[]) => {
      params.getController().updateFieldAnswer(fieldId, rows);
    },
    handleFilesChange: (
      fieldId: string,
      nextIds: string[],
      nextAllFiles: PublicQuestionnaireFileDto[],
    ) => {
      params.onFilesUpdated(nextAllFiles);
      params.getController().updateFieldAnswer(fieldId, nextIds, true);
    },
    handleSectionButtonClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      const idx = Number(e.currentTarget.dataset.sectionIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < params.sectionCount) {
        void params.getController().switchSection(idx);
      }
    },
    handleSaveDraftClick: () => {
      void params.getController().saveDraftNow();
    },
    handleReloadPage: () => {
      window.location.reload();
    },
    handleFormSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => {
      e.preventDefault();
      void params.getController().submitForm();
    },
    handleFieldEvent: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const kind = e.currentTarget.dataset.handlerKind;
      const fieldId = e.currentTarget.dataset.fieldId;
      if (!fieldId || !kind) return;
      if (kind === 'text') {
        params.getController().updateFieldAnswer(fieldId, e.currentTarget.value);
      } else if (kind === 'single') {
        const current = getAnswerValue(params.getAnswers(), fieldId) as
          { selected?: string; otherText?: string } | undefined;
        const selected = e.currentTarget.value;
        const next =
          selected === OTHER_SENTINEL
            ? { selected, otherText: current?.otherText ?? '' }
            : { selected };
        params.getController().updateFieldAnswer(fieldId, next);
      } else if (kind === 'single_other') {
        params.getController().updateFieldAnswer(fieldId, {
          selected: OTHER_SENTINEL,
          otherText: e.currentTarget.value,
        });
      } else if (kind === 'multi') {
        const inputEl = e.currentTarget as HTMLInputElement;
        const optionValue = inputEl.value;
        const checked = inputEl.checked;
        const current = getAnswerValue(params.getAnswers(), fieldId) as
          { selected?: string[]; otherText?: string } | undefined;
        const existing = Array.isArray(current?.selected) ? current.selected : [];
        const nextSelected = checked
          ? Array.from(new Set([...existing, optionValue]))
          : existing.filter((v) => v !== optionValue);
        const next =
          nextSelected.includes(OTHER_SENTINEL) && typeof current?.otherText === 'string'
            ? { selected: nextSelected, otherText: current.otherText }
            : { selected: nextSelected };
        params.getController().updateFieldAnswer(fieldId, next);
      } else if (kind === 'multi_other') {
        const current = getAnswerValue(params.getAnswers(), fieldId) as
          { selected?: string[] } | undefined;
        const existing = Array.isArray(current?.selected) ? current.selected : [];
        const nextSelected = existing.includes(OTHER_SENTINEL)
          ? existing
          : [...existing, OTHER_SENTINEL];
        params.getController().updateFieldAnswer(fieldId, {
          selected: nextSelected,
          otherText: e.currentTarget.value,
        });
      }
    },
    handleActionClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      const action = e.currentTarget.dataset.actionKind;
      if (action === 'save') {
        void params.getController().saveDraftNow();
      } else if (action === 'reload') {
        window.location.reload();
      } else if (action === 'section') {
        const idx = Number(e.currentTarget.dataset.sectionIndex);
        if (Number.isInteger(idx) && idx >= 0 && idx < params.sectionCount) {
          void params.getController().switchSection(idx);
        }
      }
    },
  };
}

export function createPublicQuestionnaireHandlersBundle(params: {
  token: string;
  schema: QuestionnaireFormSchema;
  locale: 'en' | 'de';
  t: PublicTranslator;
  runtime: PublicQuestionnaireRuntimeState;
  sectionCount: number;
  setAnswers: (next: Record<string, unknown>) => void;
  setSavedSnapshot: (snapshot: Record<string, unknown>) => void;
  setRevision: (rev: number) => void;
  setStatus: (status: 'sent' | 'in_progress' | 'completed') => void;
  setSubmittedAt: (iso: string | null) => void;
  setLastSavedAt: (iso: string | null) => void;
  setAutosaveStatus: (status: AutosaveStatus) => void;
  setAutosaveMessage: (msg: string | null) => void;
  setConflict: (conflict: DraftConflictState | null) => void;
  setErrors: (errors: ClientValidationErrors) => void;
  setSectionIndex: (index: number) => void;
  setIsSubmitting: (submitting: boolean) => void;
  setSubmitError: (msg: string | null) => void;
  onFilesUpdated: (nextAllFiles: PublicQuestionnaireFileDto[]) => void;
  onSaveDraft: SaveDraftFn;
  onSubmit: SubmitQuestionnaireFn;
}) {
  const controller = createPublicQuestionnaireController({
    token: params.token,
    schema: params.schema,
    locale: params.locale,
    t: params.t,
    getAnswers: () => params.runtime.answers,
    getStatus: () => params.runtime.status,
    getRevision: () => params.runtime.revision,
    getIsDirty: () => params.runtime.isDirty,
    setAnswers: (next) => {
      params.runtime.answers = next;
      params.setAnswers(next);
    },
    setSavedSnapshot: params.setSavedSnapshot,
    setRevision: (rev) => {
      params.runtime.revision = rev;
      params.setRevision(rev);
    },
    setStatus: (st) => {
      params.runtime.status = st;
      params.setStatus(st);
    },
    setSubmittedAt: params.setSubmittedAt,
    setLastSavedAt: params.setLastSavedAt,
    setAutosaveStatus: params.setAutosaveStatus,
    setAutosaveMessage: params.setAutosaveMessage,
    setConflict: params.setConflict,
    setErrors: params.setErrors,
    setSectionIndex: params.setSectionIndex,
    setIsSubmitting: params.setIsSubmitting,
    setSubmitError: params.setSubmitError,
    onSaveDraft: params.onSaveDraft,
    onSubmit: params.onSubmit,
  });

  const domHandlers = createPublicQuestionnaireDomHandlers({
    getController: () => controller,
    getAnswers: () => params.runtime.answers,
    sectionCount: params.sectionCount,
    onFilesUpdated: params.onFilesUpdated,
  });

  return {
    controller,
    ...domHandlers,
    handleRepeatableFieldChange: (nextRows: Record<string, string>[], fieldId?: string) => {
      if (!fieldId) return;
      domHandlers.handleRepeatableChange(fieldId, nextRows);
    },
    handleFieldFilesChange: (
      nextIds: string[],
      nextAllFiles: PublicQuestionnaireFileDto[],
      fieldId?: string,
    ) => {
      if (!fieldId) return;
      domHandlers.handleFilesChange(fieldId, nextIds, nextAllFiles);
    },
  };
}

export function createFileUploadController(params: {
  field: Extract<QuestionnaireField, { type: 'file_upload' }>;
  token: string;
  uploadBasePath?: string;
  t: PublicTranslator;
  getFiles: () => readonly PublicQuestionnaireFileDto[];
  getSelectedIds: () => readonly string[];
  setIsUploading: (busy: boolean) => void;
  setDeletingId: (id: string | null) => void;
  setLocalError: (msg: string | null) => void;
  onFilesChanged: (nextFileIds: string[], nextAllFiles: PublicQuestionnaireFileDto[]) => void;
}) {
  const basePath = resolvePublicUploadBasePath(params.token, params.uploadBasePath);

  const uploadFile = async (file: File): Promise<void> => {
    params.setLocalError(null);
    const currentFiles = params.getFiles();
    const fieldFiles = currentFiles.filter((f) => f.fieldId === params.field.id);
    const preErr = validateFileBeforeUpload(
      { name: file.name, type: file.type, size: file.size },
      params.field,
      fieldFiles.length,
      params.t,
    );
    if (preErr) {
      params.setLocalError(preErr);
      return;
    }

    params.setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append('fieldId', params.field.id);
      formData.append('file', file);

      const response = await fetch(basePath, {
        method: 'POST',
        body: formData,
      });

      const body = (await response.json().catch(() => null)) as
        PublicQuestionnaireFileDto | { code?: string; message?: string } | null;

      if (!response.ok || !body || !('id' in body)) {
        const errCode = body && 'code' in body && typeof body.code === 'string' ? body.code : '';
        if (errCode === 'FILE_TOO_LARGE' || response.status === 413) {
          params.setLocalError(
            params.t('fileUpload.fileTooLarge', { maxSizeMb: params.field.maxFileSizeMb }),
          );
        } else if (errCode === 'UNSUPPORTED_UPLOAD_TYPE') {
          params.setLocalError(
            params.t('fileUpload.unsupportedType', {
              types: formatAllowedTypesHint(params.field.allowedMimeTypes),
            }),
          );
        } else if (errCode === 'MAX_FILES_EXCEEDED') {
          params.setLocalError(
            params.t('fileUpload.maxFilesReached', { maxFiles: params.field.maxFiles }),
          );
        } else {
          params.setLocalError(params.t('fileUpload.uploadFailed'));
        }
        return;
      }

      const nextAllFiles = [...params.getFiles(), body];
      const nextSelectedIds = Array.from(new Set([...params.getSelectedIds(), body.id]));
      params.onFilesChanged(nextSelectedIds, nextAllFiles);
    } catch {
      params.setLocalError(params.t('fileUpload.uploadFailed'));
    } finally {
      params.setIsUploading(false);
    }
  };

  const deleteFile = async (fileId: string): Promise<void> => {
    params.setLocalError(null);
    params.setDeletingId(fileId);
    try {
      const response = await fetch(`${basePath}/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        params.setLocalError(params.t('fileUpload.deleteFailed'));
        return;
      }
      const nextAllFiles = params.getFiles().filter((f) => f.id !== fileId);
      const nextSelectedIds = params.getSelectedIds().filter((id) => id !== fileId);
      params.onFilesChanged(nextSelectedIds, nextAllFiles);
    } catch {
      params.setLocalError(params.t('fileUpload.deleteFailed'));
    } finally {
      params.setDeletingId(null);
    }
  };

  return {
    basePath,
    uploadFile,
    deleteFile,
  };
}
