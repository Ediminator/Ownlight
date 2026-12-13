import 'server-only';
import { createHash } from 'node:crypto';
import {
  questionnaireFormSchema,
  FORBIDDEN_QUESTIONNAIRE_KEY_SET,
  isValidIsoCalendarDate,
  type QuestionnaireField,
  type QuestionnaireFormSchema,
  type RepeatableSubField,
} from '@/lib/questionnaires/schema';

const TIME_24H_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OTHER_SENTINEL = '__other__';
const MAX_OTHER_TEXT_LENGTH = 500;

export type QuestionnaireValidationMode = 'draft' | 'submit';

export type QuestionnaireValidationIssueCode =
  | 'INVALID_SCHEMA'
  | 'INVALID_PAYLOAD'
  | 'PROTOTYPE_POLLUTION_KEY'
  | 'UNKNOWN_FIELD'
  | 'REQUIRED_FIELD'
  | 'INVALID_TYPE'
  | 'MAX_LENGTH_EXCEEDED'
  | 'INVALID_OPTION'
  | 'MIN_SELECTIONS'
  | 'MAX_SELECTIONS'
  | 'INVALID_DATE'
  | 'DATE_OUT_OF_RANGE'
  | 'INVALID_TIME'
  | 'MIN_ITEMS'
  | 'MAX_ITEMS'
  | 'MAX_FILES'
  | 'INVALID_FILE_ID';

export interface QuestionnaireValidationIssue {
  fieldId: string;
  code: QuestionnaireValidationIssueCode;
  message: string;
  path?: readonly (string | number)[];
}

export class QuestionnaireAnswerValidationError extends Error {
  public readonly code = 'QUESTIONNAIRE_VALIDATION_FAILED' as const;
  public readonly issues: readonly QuestionnaireValidationIssue[];
  public readonly missingFieldIds: readonly string[];

  constructor(issues: readonly QuestionnaireValidationIssue[], message?: string) {
    super(message ?? `Questionnaire answer validation failed (${String(issues.length)} issue(s))`);
    this.name = 'QuestionnaireAnswerValidationError';
    this.issues = issues;
    this.missingFieldIds = Array.from(
      new Set(
        issues.filter((issue) => issue.code === 'REQUIRED_FIELD').map((issue) => issue.fieldId),
      ),
    );
  }
}

export type ValidateQuestionnaireAnswersResult =
  | {
      valid: true;
      answers: Record<string, unknown>;
      missingFieldIds: readonly [];
      issues: readonly [];
    }
  | {
      valid: false;
      error: QuestionnaireAnswerValidationError;
      missingFieldIds: readonly string[];
      issues: readonly QuestionnaireValidationIssue[];
    };

export interface ValidateQuestionnaireAnswersOptions {
  validFileIds?: ReadonlySet<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively serializes JSON-compatible values with deterministically sorted object keys.
 */
function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  const sortedEntries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryVal]) => entryVal !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entryVal]) => [key, canonicalizeJsonValue(entryVal)] as const);

  return Object.fromEntries(sortedEntries);
}

/**
 * Computes deterministic SHA-256 hex digest of a canonicalized questionnaire schema snapshot.
 */
export function computeSchemaSha256(schema: QuestionnaireFormSchema): string {
  const parsed = questionnaireFormSchema.parse(schema);
  const canonical = JSON.stringify(canonicalizeJsonValue(parsed));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Recursively scans an arbitrary JSON payload for prototype-pollution keys
 * (`__proto__`, `constructor`, `prototype`) using `Object.getOwnPropertyNames` and `Object.entries`.
 */
function scanForForbiddenKeys(
  value: unknown,
  currentPath: readonly (string | number)[],
  issues: QuestionnaireValidationIssue[],
): void {
  if (value === null || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    for (const [idx, item] of value.entries()) {
      scanForForbiddenKeys(item, [...currentPath, idx], issues);
    }
    return;
  }

  const ownKeys = Object.getOwnPropertyNames(value);
  for (const key of ownKeys) {
    if (FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(key)) {
      const topFieldId = typeof currentPath.at(0) === 'string' ? String(currentPath.at(0)) : key;
      issues.push({
        fieldId: topFieldId,
        code: 'PROTOTYPE_POLLUTION_KEY',
        message: `Forbidden key "${key}" is not allowed in questionnaire answers`,
        path: [...currentPath, key],
      });
    }
  }

  for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
    scanForForbiddenKeys(entryVal, [...currentPath, key], issues);
  }
}

function validateTextAnswer(
  fieldId: string,
  rawValue: unknown,
  maxLength: number,
  required: boolean,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
  path: readonly (string | number)[],
): string | undefined {
  if (typeof rawValue !== 'string') {
    issues.push({
      fieldId,
      code: 'INVALID_TYPE',
      message: `Field "${fieldId}" expects a string value`,
      path,
    });
    return undefined;
  }
  if (rawValue.length > maxLength) {
    issues.push({
      fieldId,
      code: 'MAX_LENGTH_EXCEEDED',
      message: `Field "${fieldId}" exceeds maximum length of ${String(maxLength)}`,
      path,
    });
    return undefined;
  }
  if (mode === 'submit' && required && rawValue.trim().length === 0) {
    issues.push({
      fieldId,
      code: 'REQUIRED_FIELD',
      message: `Field "${fieldId}" is required`,
      path,
    });
    return undefined;
  }
  return rawValue;
}

function validateChoiceObjectKeys(
  fieldId: string,
  rawObj: Record<string, unknown>,
  issues: QuestionnaireValidationIssue[],
): boolean {
  for (const [key] of Object.entries(rawObj)) {
    if (key !== 'selected' && key !== 'otherText') {
      issues.push({
        fieldId,
        code: 'INVALID_TYPE',
        message: `Unexpected property "${key}" on choice answer "${fieldId}"`,
        path: [fieldId, key],
      });
      return false;
    }
  }
  return true;
}

function validateSingleChoiceAnswer(
  field: Extract<QuestionnaireField, { type: 'single_choice' }>,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
): { selected: string; otherText?: string } | undefined {
  if (!isPlainObject(rawValue)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}" expects an object { selected, otherText? }`,
      path: [field.id],
    });
    return undefined;
  }
  if (!validateChoiceObjectKeys(field.id, rawValue, issues)) {
    return undefined;
  }

  const rawEntries = new Map(Object.entries(rawValue));
  const selected = rawEntries.get('selected');
  const otherText = rawEntries.get('otherText');

  if (typeof selected !== 'string') {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}.selected" must be a string`,
      path: [field.id, 'selected'],
    });
    return undefined;
  }

  if (otherText !== undefined) {
    if (!field.allowOther) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_OPTION',
        message: `Field "${field.id}" does not allow custom otherText`,
        path: [field.id, 'otherText'],
      });
      return undefined;
    }
    if (typeof otherText !== 'string' || otherText.length > MAX_OTHER_TEXT_LENGTH) {
      issues.push({
        fieldId: field.id,
        code: 'MAX_LENGTH_EXCEEDED',
        message: `Field "${field.id}.otherText" must be a string up to ${String(MAX_OTHER_TEXT_LENGTH)} characters`,
        path: [field.id, 'otherText'],
      });
      return undefined;
    }
  }

  if (selected === '') {
    if (mode === 'submit' && field.required) {
      issues.push({
        fieldId: field.id,
        code: 'REQUIRED_FIELD',
        message: `Field "${field.id}" is required`,
        path: [field.id],
      });
      return undefined;
    }
    return { selected: '' };
  }

  const allowedValues = new Set(field.options.map((opt) => opt.value));
  const isOtherSelected = field.allowOther && selected === OTHER_SENTINEL;
  if (!allowedValues.has(selected) && !isOtherSelected) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_OPTION',
      message: `Selected option "${selected}" is not valid for field "${field.id}"`,
      path: [field.id, 'selected'],
    });
    return undefined;
  }

  if (
    mode === 'submit' &&
    isOtherSelected &&
    (typeof otherText !== 'string' || otherText.trim().length === 0)
  ) {
    issues.push({
      fieldId: field.id,
      code: 'REQUIRED_FIELD',
      message: `Field "${field.id}" requires otherText when "__other__" is selected`,
      path: [field.id, 'otherText'],
    });
    return undefined;
  }

  return otherText !== undefined ? { selected, otherText } : { selected };
}

function validateMultiChoiceAnswer(
  field: Extract<QuestionnaireField, { type: 'multi_choice' }>,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
): { selected: string[]; otherText?: string } | undefined {
  if (!isPlainObject(rawValue)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}" expects an object { selected, otherText? }`,
      path: [field.id],
    });
    return undefined;
  }
  if (!validateChoiceObjectKeys(field.id, rawValue, issues)) {
    return undefined;
  }

  const rawEntries = new Map(Object.entries(rawValue));
  const selectedRaw = rawEntries.get('selected');
  const otherText = rawEntries.get('otherText');

  if (!Array.isArray(selectedRaw)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}.selected" must be an array of option strings`,
      path: [field.id, 'selected'],
    });
    return undefined;
  }

  if (otherText !== undefined) {
    if (!field.allowOther) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_OPTION',
        message: `Field "${field.id}" does not allow custom otherText`,
        path: [field.id, 'otherText'],
      });
      return undefined;
    }
    if (typeof otherText !== 'string' || otherText.length > MAX_OTHER_TEXT_LENGTH) {
      issues.push({
        fieldId: field.id,
        code: 'MAX_LENGTH_EXCEEDED',
        message: `Field "${field.id}.otherText" must be a string up to ${String(MAX_OTHER_TEXT_LENGTH)} characters`,
        path: [field.id, 'otherText'],
      });
      return undefined;
    }
  }

  const allowedValues = new Set(field.options.map((opt) => opt.value));
  const uniqueSelected: string[] = [];
  const seen = new Set<string>();

  for (const [idx, item] of selectedRaw.entries()) {
    if (typeof item !== 'string') {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_TYPE',
        message: `Field "${field.id}" selected item at index ${String(idx)} must be a string`,
        path: [field.id, 'selected', idx],
      });
      return undefined;
    }
    const isOther = field.allowOther && item === OTHER_SENTINEL;
    if (!allowedValues.has(item) && !isOther) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_OPTION',
        message: `Option "${item}" is not valid for field "${field.id}"`,
        path: [field.id, 'selected', idx],
      });
      return undefined;
    }
    if (!seen.has(item)) {
      seen.add(item);
      uniqueSelected.push(item);
    }
  }

  if (field.maxSelections !== undefined && uniqueSelected.length > field.maxSelections) {
    issues.push({
      fieldId: field.id,
      code: 'MAX_SELECTIONS',
      message: `Field "${field.id}" allows at most ${String(field.maxSelections)} selection(s)`,
      path: [field.id, 'selected'],
    });
    return undefined;
  }

  if (mode === 'submit') {
    if (field.required && uniqueSelected.length === 0) {
      issues.push({
        fieldId: field.id,
        code: 'REQUIRED_FIELD',
        message: `Field "${field.id}" is required`,
        path: [field.id],
      });
      return undefined;
    }
    if (field.minSelections !== undefined && uniqueSelected.length < field.minSelections) {
      issues.push({
        fieldId: field.id,
        code: 'MIN_SELECTIONS',
        message: `Field "${field.id}" requires at least ${String(field.minSelections)} selection(s)`,
        path: [field.id, 'selected'],
      });
      return undefined;
    }
    if (
      seen.has(OTHER_SENTINEL) &&
      (typeof otherText !== 'string' || otherText.trim().length === 0)
    ) {
      issues.push({
        fieldId: field.id,
        code: 'REQUIRED_FIELD',
        message: `Field "${field.id}" requires otherText when "__other__" is selected`,
        path: [field.id, 'otherText'],
      });
      return undefined;
    }
  }

  return otherText !== undefined
    ? { selected: uniqueSelected, otherText }
    : { selected: uniqueSelected };
}

function validateDateAnswer(
  field: Extract<QuestionnaireField, { type: 'date' }>,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
): string | undefined {
  if (typeof rawValue !== 'string') {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}" expects a YYYY-MM-DD date string`,
      path: [field.id],
    });
    return undefined;
  }
  if (rawValue === '') {
    if (mode === 'submit' && field.required) {
      issues.push({
        fieldId: field.id,
        code: 'REQUIRED_FIELD',
        message: `Field "${field.id}" is required`,
        path: [field.id],
      });
      return undefined;
    }
    return '';
  }
  if (!isValidIsoCalendarDate(rawValue)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_DATE',
      message: `Field "${field.id}" must be a valid YYYY-MM-DD calendar date`,
      path: [field.id],
    });
    return undefined;
  }
  if (field.minDate && rawValue < field.minDate) {
    issues.push({
      fieldId: field.id,
      code: 'DATE_OUT_OF_RANGE',
      message: `Field "${field.id}" must not be earlier than ${field.minDate}`,
      path: [field.id],
    });
    return undefined;
  }
  if (field.maxDate && rawValue > field.maxDate) {
    issues.push({
      fieldId: field.id,
      code: 'DATE_OUT_OF_RANGE',
      message: `Field "${field.id}" must not be later than ${field.maxDate}`,
      path: [field.id],
    });
    return undefined;
  }
  return rawValue;
}

function validateTimeAnswer(
  fieldId: string,
  required: boolean,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
  path: readonly (string | number)[],
): string | undefined {
  if (typeof rawValue !== 'string') {
    issues.push({
      fieldId,
      code: 'INVALID_TYPE',
      message: `Field "${fieldId}" expects an HH:MM time string`,
      path,
    });
    return undefined;
  }
  if (rawValue === '') {
    if (mode === 'submit' && required) {
      issues.push({
        fieldId,
        code: 'REQUIRED_FIELD',
        message: `Field "${fieldId}" is required`,
        path,
      });
      return undefined;
    }
    return '';
  }
  if (!TIME_24H_PATTERN.test(rawValue)) {
    issues.push({
      fieldId,
      code: 'INVALID_TIME',
      message: `Field "${fieldId}" must be a valid 24-hour HH:MM time`,
      path,
    });
    return undefined;
  }
  return rawValue;
}

function validateRepeatableSubField(
  parentFieldId: string,
  itemIdx: number,
  subField: RepeatableSubField,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
): string | undefined {
  const path = [parentFieldId, itemIdx, subField.id] as const;

  if (subField.type === 'short_text' || subField.type === 'long_text') {
    return validateTextAnswer(
      parentFieldId,
      rawValue,
      subField.maxLength,
      subField.required,
      mode,
      issues,
      path,
    );
  }

  if (subField.type === 'time') {
    return validateTimeAnswer(parentFieldId, subField.required, rawValue, mode, issues, path);
  }

  // single_choice sub-field stores a flat string option value
  if (typeof rawValue !== 'string') {
    issues.push({
      fieldId: parentFieldId,
      code: 'INVALID_TYPE',
      message: `Sub-field "${subField.id}" expects a string option value`,
      path,
    });
    return undefined;
  }
  if (rawValue === '') {
    if (mode === 'submit' && subField.required) {
      issues.push({
        fieldId: parentFieldId,
        code: 'REQUIRED_FIELD',
        message: `Sub-field "${subField.id}" in "${parentFieldId}" is required`,
        path,
      });
      return undefined;
    }
    return '';
  }
  const allowedSubValues = new Set(subField.options.map((opt) => opt.value));
  if (!allowedSubValues.has(rawValue)) {
    issues.push({
      fieldId: parentFieldId,
      code: 'INVALID_OPTION',
      message: `Invalid option "${rawValue}" in sub-field "${subField.id}"`,
      path,
    });
    return undefined;
  }
  return rawValue;
}

function validateRepeatableGroupAnswer(
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  issues: QuestionnaireValidationIssue[],
): Record<string, string>[] | undefined {
  if (!Array.isArray(rawValue)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}" expects an array of items`,
      path: [field.id],
    });
    return undefined;
  }

  if (rawValue.length > field.maxItems) {
    issues.push({
      fieldId: field.id,
      code: 'MAX_ITEMS',
      message: `Field "${field.id}" exceeds maximum item count of ${String(field.maxItems)}`,
      path: [field.id],
    });
    return undefined;
  }

  if (mode === 'submit') {
    if (field.required && rawValue.length === 0) {
      issues.push({
        fieldId: field.id,
        code: 'REQUIRED_FIELD',
        message: `Field "${field.id}" requires at least one item`,
        path: [field.id],
      });
      return undefined;
    }
    const effectiveMin = field.required ? Math.max(1, field.minItems) : field.minItems;
    if (rawValue.length < effectiveMin && (field.required || rawValue.length > 0)) {
      issues.push({
        fieldId: field.id,
        code: 'MIN_ITEMS',
        message: `Field "${field.id}" requires at least ${String(effectiveMin)} item(s)`,
        path: [field.id],
      });
      return undefined;
    }
  }

  const subFieldMap = new Map<string, RepeatableSubField>(field.subFields.map((sf) => [sf.id, sf]));
  const cleanedRows: Record<string, string>[] = [];

  for (const [itemIdx, item] of rawValue.entries()) {
    if (!isPlainObject(item)) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_TYPE',
        message: `Item ${String(itemIdx)} of "${field.id}" must be a plain object`,
        path: [field.id, itemIdx],
      });
      continue;
    }

    const rowMap = new Map<string, string>();
    for (const [subKey, subRawVal] of Object.entries(item)) {
      const subField = subFieldMap.get(subKey);
      if (!subField) {
        issues.push({
          fieldId: field.id,
          code: 'UNKNOWN_FIELD',
          message: `Unknown sub-field "${subKey}" in "${field.id}"`,
          path: [field.id, itemIdx, subKey],
        });
        continue;
      }
      if (subRawVal === undefined || subRawVal === null) {
        continue;
      }
      const validatedSub = validateRepeatableSubField(
        field.id,
        itemIdx,
        subField,
        subRawVal,
        mode,
        issues,
      );
      if (validatedSub !== undefined) {
        rowMap.set(subKey, validatedSub);
      }
    }

    if (mode === 'submit') {
      for (const [subId, subField] of subFieldMap.entries()) {
        if (subField.required && !rowMap.has(subId)) {
          issues.push({
            fieldId: field.id,
            code: 'REQUIRED_FIELD',
            message: `Required sub-field "${subId}" missing in "${field.id}" item ${String(itemIdx)}`,
            path: [field.id, itemIdx, subId],
          });
        }
      }
    }

    cleanedRows.push(Object.fromEntries(rowMap));
  }

  return cleanedRows;
}

function validateFileUploadAnswer(
  field: Extract<QuestionnaireField, { type: 'file_upload' }>,
  rawValue: unknown,
  mode: QuestionnaireValidationMode,
  options: ValidateQuestionnaireAnswersOptions | undefined,
  issues: QuestionnaireValidationIssue[],
): string[] | undefined {
  if (!Array.isArray(rawValue)) {
    issues.push({
      fieldId: field.id,
      code: 'INVALID_TYPE',
      message: `Field "${field.id}" expects an array of file IDs`,
      path: [field.id],
    });
    return undefined;
  }

  if (rawValue.length > field.maxFiles) {
    issues.push({
      fieldId: field.id,
      code: 'MAX_FILES',
      message: `Field "${field.id}" allows at most ${String(field.maxFiles)} file(s)`,
      path: [field.id],
    });
    return undefined;
  }

  if (mode === 'submit' && field.required && rawValue.length === 0) {
    issues.push({
      fieldId: field.id,
      code: 'REQUIRED_FIELD',
      message: `Field "${field.id}" requires at least one uploaded file`,
      path: [field.id],
    });
    return undefined;
  }

  const seen = new Set<string>();
  const validIds: string[] = [];

  for (const [idx, item] of rawValue.entries()) {
    if (typeof item !== 'string' || !UUID_PATTERN.test(item)) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_FILE_ID',
        message: `Field "${field.id}" file entry at index ${String(idx)} must be a valid file UUID`,
        path: [field.id, idx],
      });
      return undefined;
    }
    if (seen.has(item)) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_FILE_ID',
        message: `Duplicate file ID "${item}" in field "${field.id}"`,
        path: [field.id, idx],
      });
      return undefined;
    }
    if (options?.validFileIds && !options.validFileIds.has(item)) {
      issues.push({
        fieldId: field.id,
        code: 'INVALID_FILE_ID',
        message: `File ID "${item}" is not owned by this questionnaire`,
        path: [field.id, idx],
      });
      return undefined;
    }
    seen.add(item);
    validIds.push(item);
  }

  return validIds;
}

/**
 * Validates raw questionnaire answers against a frozen `schema_snapshot` without dynamic
 * property indexing and with strict prototype-pollution defense.
 */
export function validateQuestionnaireAnswers(
  schemaSnapshot: unknown,
  rawAnswers: unknown,
  mode: QuestionnaireValidationMode,
  options?: ValidateQuestionnaireAnswersOptions,
): ValidateQuestionnaireAnswersResult {
  const parsedSchema = questionnaireFormSchema.safeParse(schemaSnapshot);
  if (!parsedSchema.success) {
    const issues: QuestionnaireValidationIssue[] = [
      {
        fieldId: '_schema',
        code: 'INVALID_SCHEMA',
        message: 'Questionnaire schema snapshot is invalid',
      },
    ];
    const error = new QuestionnaireAnswerValidationError(issues);
    return { valid: false, error, missingFieldIds: [], issues };
  }

  if (!isPlainObject(rawAnswers)) {
    const issues: QuestionnaireValidationIssue[] = [
      {
        fieldId: '_root',
        code: 'INVALID_PAYLOAD',
        message: 'Questionnaire answers payload must be a plain JSON object',
      },
    ];
    const error = new QuestionnaireAnswerValidationError(issues);
    return { valid: false, error, missingFieldIds: [], issues };
  }

  const issues: QuestionnaireValidationIssue[] = [];
  scanForForbiddenKeys(rawAnswers, [], issues);
  if (issues.length > 0) {
    const error = new QuestionnaireAnswerValidationError(issues);
    return {
      valid: false,
      error,
      missingFieldIds: error.missingFieldIds,
      issues,
    };
  }

  const answerableFieldMap = new Map<string, Exclude<QuestionnaireField, { type: 'section' }>>();
  for (const field of parsedSchema.data.fields) {
    if (field.type !== 'section') {
      answerableFieldMap.set(field.id, field);
    }
  }

  const validatedAnswers = new Map<string, unknown>();

  for (const [fieldId, rawValue] of Object.entries(rawAnswers)) {
    const field = answerableFieldMap.get(fieldId);
    if (!field) {
      issues.push({
        fieldId,
        code: 'UNKNOWN_FIELD',
        message: `Unknown questionnaire field "${fieldId}"`,
        path: [fieldId],
      });
      continue;
    }

    if (rawValue === undefined || rawValue === null) {
      continue;
    }

    let cleanedValue: unknown;
    switch (field.type) {
      case 'short_text':
      case 'long_text':
        cleanedValue = validateTextAnswer(
          field.id,
          rawValue,
          field.maxLength,
          field.required,
          mode,
          issues,
          [field.id],
        );
        break;
      case 'single_choice':
        cleanedValue = validateSingleChoiceAnswer(field, rawValue, mode, issues);
        break;
      case 'multi_choice':
        cleanedValue = validateMultiChoiceAnswer(field, rawValue, mode, issues);
        break;
      case 'date':
        cleanedValue = validateDateAnswer(field, rawValue, mode, issues);
        break;
      case 'time':
        cleanedValue = validateTimeAnswer(field.id, field.required, rawValue, mode, issues, [
          field.id,
        ]);
        break;
      case 'repeatable_group':
        cleanedValue = validateRepeatableGroupAnswer(field, rawValue, mode, issues);
        break;
      case 'file_upload':
        cleanedValue = validateFileUploadAnswer(field, rawValue, mode, options, issues);
        break;
    }

    if (cleanedValue !== undefined) {
      validatedAnswers.set(fieldId, cleanedValue);
    }
  }

  if (mode === 'submit') {
    for (const [fieldId, field] of answerableFieldMap.entries()) {
      if (field.required && !validatedAnswers.has(fieldId)) {
        const alreadyReported = issues.some(
          (issue) => issue.fieldId === fieldId && issue.code === 'REQUIRED_FIELD',
        );
        if (!alreadyReported) {
          issues.push({
            fieldId,
            code: 'REQUIRED_FIELD',
            message: `Required field "${fieldId}" is missing`,
            path: [fieldId],
          });
        }
      }
    }
  }

  if (issues.length > 0) {
    const error = new QuestionnaireAnswerValidationError(issues);
    return {
      valid: false,
      error,
      missingFieldIds: error.missingFieldIds,
      issues,
    };
  }

  return {
    valid: true,
    answers: Object.fromEntries(validatedAnswers),
    missingFieldIds: [],
    issues: [],
  };
}

/**
 * Convenience wrapper that returns sanitized answers or throws `QuestionnaireAnswerValidationError`.
 */
export function assertValidQuestionnaireAnswers(
  schemaSnapshot: unknown,
  rawAnswers: unknown,
  mode: QuestionnaireValidationMode,
  options?: ValidateQuestionnaireAnswersOptions,
): Record<string, unknown> {
  const result = validateQuestionnaireAnswers(schemaSnapshot, rawAnswers, mode, options);
  if (!result.valid) {
    throw result.error;
  }
  return result.answers;
}
