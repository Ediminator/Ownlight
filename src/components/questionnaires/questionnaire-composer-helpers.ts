import type * as React from 'react';
import type { QuestionnaireLocale, QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import {
  ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES,
  FORBIDDEN_QUESTIONNAIRE_KEY_SET,
  isValidIsoCalendarDate,
  type QuestionnaireChoiceOption,
  type QuestionnaireField,
  type QuestionnaireFormSchema,
  type QuestionnaireUploadMimeType,
  type RepeatableGroupPresetKind,
} from '@/lib/questionnaires/schema';
import type {
  createQuestionnaireAction,
  updateQuestionnaireAction,
  sendQuestionnaireAction,
} from '@/server/questionnaires/actions';
import {
  createDefaultField,
  createDefaultOption,
  createDefaultSubField,
  getPresetSubFields,
  insertArrayItem,
  moveArrayItem,
  removeArrayItem,
  sanitizeSchemaForPersistence,
  updateArrayItem,
  type QuestionnaireFieldType,
  type RepeatableSubFieldType,
} from '@/components/settings/questionnaires-helpers';
import type { QuestionnaireOwnerView } from './questionnaire-viewer-helpers';

export type SendValidityPreset = '14d' | '30d' | '60d' | 'custom';

export const SEND_VALIDITY_PRESETS: readonly SendValidityPreset[] = [
  '14d',
  '30d',
  '60d',
  'custom',
] as const;

export const COMPOSER_MIME_TYPE_OPTIONS: readonly {
  mime: QuestionnaireUploadMimeType;
  labelKey: string;
  shortLabel: string;
}[] = [
  { mime: 'image/jpeg', labelKey: 'mimeTypes.jpeg', shortLabel: 'JPEG' },
  { mime: 'image/png', labelKey: 'mimeTypes.png', shortLabel: 'PNG' },
  { mime: 'image/webp', labelKey: 'mimeTypes.webp', shortLabel: 'WebP' },
  { mime: 'application/pdf', labelKey: 'mimeTypes.pdf', shortLabel: 'PDF' },
] as const;

const COMPOSER_FIELD_TYPE_LABELS = new Map<QuestionnaireFieldType, string>([
  ['section', 'fieldTypes.section'],
  ['short_text', 'fieldTypes.short_text'],
  ['long_text', 'fieldTypes.long_text'],
  ['single_choice', 'fieldTypes.single_choice'],
  ['multi_choice', 'fieldTypes.multi_choice'],
  ['date', 'fieldTypes.date'],
  ['time', 'fieldTypes.time'],
  ['repeatable_group', 'fieldTypes.repeatable_group'],
  ['file_upload', 'fieldTypes.file_upload'],
]);

const COMPOSER_PRESET_LABELS = new Map<RepeatableGroupPresetKind, string>([
  ['timeline', 'presets.timeline'],
  ['shot_list', 'presets.shot_list'],
  ['custom', 'presets.custom'],
]);

export function getComposerFieldTypeLabelKey(type: QuestionnaireFieldType): string {
  return COMPOSER_FIELD_TYPE_LABELS.get(type) ?? 'fieldTypes.short_text';
}

export function getComposerPresetLabelKey(kind: RepeatableGroupPresetKind): string {
  return COMPOSER_PRESET_LABELS.get(kind) ?? 'presets.custom';
}

export interface QuestionnaireComposerProject {
  id: string;
  title: string;
  projectTypeKey?: string | null;
}

export interface QuestionnaireComposerClient {
  id: string;
  displayName: string;
  email?: string | null;
  preferredLocale?: string | null;
}

export interface PrioritizedTemplate {
  template: QuestionnaireTemplate;
  isRecommended: boolean;
}

export interface QuestionnaireComposerState {
  questionnaireId: string | null;
  templateId: string | null;
  title: string;
  description: string;
  locale: QuestionnaireLocale;
  dueAt: string;
  validUntil: string;
  internalNotes: string;
  schemaSnapshot: QuestionnaireFormSchema;
  newFieldType: QuestionnaireFieldType;
  isSaving: boolean;
  isSending: boolean;
  saveSuccess: boolean;
  generalError: string | null;
  sendModalOpen: boolean;
  sendValidityPreset: SendValidityPreset;
  sendValidUntil: string;
  sentTokenUrl: string | null;
}

export type QuestionnaireComposerErrors = Record<string, string>;

const FIELD_ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;

export function buildBlankComposerSchema(): QuestionnaireFormSchema {
  return {
    version: 1,
    fields: [
      {
        id: 'sec_general',
        type: 'section',
        title_en: 'Session Details',
        title_de: 'Shooting-Details',
        description_en: '',
        description_de: '',
      },
      {
        id: 'notes',
        type: 'long_text',
        label_en: 'Notes & Preferences',
        label_de: 'Hinweise & Wünsche',
        required: false,
        maxLength: 2000,
      },
    ],
  };
}

/**
 * Prioritizes active templates matching `projectTypeKey` first, preserving alphabetical order.
 */
export function prioritizeTemplatesForProject(
  templates: readonly QuestionnaireTemplate[],
  projectTypeKey?: string | null,
): PrioritizedTemplate[] {
  const normalizedType = projectTypeKey?.trim().toLowerCase() ?? '';
  const matching: PrioritizedTemplate[] = [];
  const other: PrioritizedTemplate[] = [];

  const sorted = [...templates].sort((a, b) => a.name.localeCompare(b.name));
  for (const template of sorted) {
    const tplType = template.projectTypeKey?.trim().toLowerCase() ?? '';
    if (normalizedType && tplType === normalizedType) {
      matching.push({ template, isRecommended: true });
    } else {
      other.push({ template, isRecommended: false });
    }
  }

  return [...matching, ...other];
}

export function computeValidUntilDateFromPreset(
  preset: Exclude<SendValidityPreset, 'custom'>,
  now: Date = new Date(),
): string {
  const days = preset === '14d' ? 14 : preset === '60d' ? 60 : 30;
  const target = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return target.toISOString().slice(0, 10);
}

function toDateInputString(value: Date | string | null | undefined): string {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function formatTitleFromTemplate(
  projectTitle: string,
  template: QuestionnaireTemplate,
  locale: QuestionnaireLocale,
): string {
  const tplTitle = locale === 'de' ? template.titleDe : template.titleEn;
  return `${projectTitle} — ${tplTitle}`.slice(0, 200);
}

/**
 * Initializes `QuestionnaireComposer` state from either an existing `'draft'` questionnaire
 * or the top matching template for a new project questionnaire.
 */
export function createInitialComposerState(
  project: QuestionnaireComposerProject,
  client: QuestionnaireComposerClient,
  templates: readonly QuestionnaireTemplate[],
  initialQuestionnaire: QuestionnaireOwnerView | null,
  routeLocale: string,
): QuestionnaireComposerState {
  const defaultLocale: QuestionnaireLocale =
    initialQuestionnaire?.locale ??
    (client.preferredLocale === 'de' ? 'de' : routeLocale === 'de' ? 'de' : 'en');

  if (initialQuestionnaire) {
    const validUntilStr = toDateInputString(initialQuestionnaire.validUntil);
    return {
      questionnaireId: initialQuestionnaire.id,
      templateId: initialQuestionnaire.templateId,
      title: initialQuestionnaire.title,
      description: initialQuestionnaire.description ?? '',
      locale: initialQuestionnaire.locale,
      dueAt: toDateInputString(initialQuestionnaire.dueAt),
      validUntil: validUntilStr,
      internalNotes: initialQuestionnaire.internalNotes ?? '',
      schemaSnapshot: structuredClone(initialQuestionnaire.schemaSnapshot),
      newFieldType: 'short_text',
      isSaving: false,
      isSending: false,
      saveSuccess: false,
      generalError: null,
      sendModalOpen: false,
      sendValidityPreset: validUntilStr ? 'custom' : '30d',
      sendValidUntil: validUntilStr || computeValidUntilDateFromPreset('30d'),
      sentTokenUrl: null,
    };
  }

  const prioritized = prioritizeTemplatesForProject(templates, project.projectTypeKey);
  const topTemplate = prioritized[0]?.template ?? null;

  const title = topTemplate
    ? formatTitleFromTemplate(project.title, topTemplate, defaultLocale)
    : `${project.title} — ${defaultLocale === 'de' ? 'Fragebogen' : 'Questionnaire'}`.slice(0, 200);
  const description = topTemplate
    ? ((defaultLocale === 'de' ? topTemplate.descriptionDe : topTemplate.descriptionEn) ?? '')
    : '';
  const schemaSnapshot = topTemplate
    ? structuredClone(topTemplate.schemaJson)
    : buildBlankComposerSchema();

  return {
    questionnaireId: null,
    templateId: topTemplate?.id ?? null,
    title,
    description,
    locale: defaultLocale,
    dueAt: '',
    validUntil: '',
    internalNotes: '',
    schemaSnapshot,
    newFieldType: 'short_text',
    isSaving: false,
    isSending: false,
    saveSuccess: false,
    generalError: null,
    sendModalOpen: false,
    sendValidityPreset: '30d',
    sendValidUntil: computeValidUntilDateFromPreset('30d'),
    sentTokenUrl: null,
  };
}

export type QuestionnaireComposerAction =
  | { type: 'SELECT_TEMPLATE'; template: QuestionnaireTemplate | null; projectTitle: string }
  | { type: 'SET_TITLE'; title: string }
  | { type: 'SET_DESCRIPTION'; description: string }
  | { type: 'SET_LOCALE'; locale: QuestionnaireLocale }
  | { type: 'SET_DUE_AT'; dueAt: string }
  | { type: 'SET_VALID_UNTIL'; validUntil: string }
  | { type: 'SET_INTERNAL_NOTES'; internalNotes: string }
  | { type: 'SET_NEW_FIELD_TYPE'; fieldType: QuestionnaireFieldType }
  | {
      type: 'UPDATE_FIELDS';
      updater: (fields: QuestionnaireField[]) => QuestionnaireField[];
    }
  | { type: 'SET_SAVING'; isSaving: boolean }
  | { type: 'SET_DRAFT_ID'; questionnaireId: string }
  | { type: 'SET_SAVE_SUCCESS'; questionnaireId: string }
  | { type: 'SET_SENDING'; isSending: boolean }
  | { type: 'SET_GENERAL_ERROR'; error: string | null }
  | { type: 'OPEN_SEND_MODAL' }
  | { type: 'CLOSE_SEND_MODAL' }
  | { type: 'SET_SEND_PRESET'; preset: SendValidityPreset; date: string }
  | { type: 'SET_SEND_VALID_UNTIL'; date: string }
  | { type: 'SET_SENT_RESULT'; questionnaireId: string; tokenUrl: string };

export function composerReducer(
  state: QuestionnaireComposerState,
  action: QuestionnaireComposerAction,
): QuestionnaireComposerState {
  switch (action.type) {
    case 'SELECT_TEMPLATE': {
      const tpl = action.template;
      const title = tpl
        ? formatTitleFromTemplate(action.projectTitle, tpl, state.locale)
        : `${action.projectTitle} — ${state.locale === 'de' ? 'Fragebogen' : 'Questionnaire'}`.slice(
            0,
            200,
          );
      const description = tpl
        ? ((state.locale === 'de' ? tpl.descriptionDe : tpl.descriptionEn) ?? '')
        : '';
      const schemaSnapshot = tpl ? structuredClone(tpl.schemaJson) : buildBlankComposerSchema();
      return {
        ...state,
        templateId: tpl?.id ?? null,
        title,
        description,
        schemaSnapshot,
        saveSuccess: false,
        generalError: null,
      };
    }
    case 'SET_TITLE':
      return { ...state, title: action.title, saveSuccess: false, generalError: null };
    case 'SET_DESCRIPTION':
      return { ...state, description: action.description, saveSuccess: false, generalError: null };
    case 'SET_LOCALE':
      return { ...state, locale: action.locale, saveSuccess: false, generalError: null };
    case 'SET_DUE_AT':
      return { ...state, dueAt: action.dueAt, saveSuccess: false, generalError: null };
    case 'SET_VALID_UNTIL':
      return {
        ...state,
        validUntil: action.validUntil,
        sendValidityPreset: action.validUntil ? 'custom' : state.sendValidityPreset,
        sendValidUntil: action.validUntil || state.sendValidUntil,
        saveSuccess: false,
        generalError: null,
      };
    case 'SET_INTERNAL_NOTES':
      return {
        ...state,
        internalNotes: action.internalNotes,
        saveSuccess: false,
        generalError: null,
      };
    case 'SET_NEW_FIELD_TYPE':
      return { ...state, newFieldType: action.fieldType };
    case 'UPDATE_FIELDS':
      return {
        ...state,
        schemaSnapshot: {
          ...state.schemaSnapshot,
          fields: action.updater(state.schemaSnapshot.fields),
        },
        saveSuccess: false,
        generalError: null,
      };
    case 'SET_SAVING':
      return { ...state, isSaving: action.isSaving, generalError: null };
    case 'SET_DRAFT_ID':
      return { ...state, questionnaireId: action.questionnaireId };
    case 'SET_SAVE_SUCCESS':
      return {
        ...state,
        questionnaireId: action.questionnaireId,
        isSaving: false,
        saveSuccess: true,
        generalError: null,
      };
    case 'SET_SENDING':
      return { ...state, isSending: action.isSending, generalError: null };
    case 'SET_GENERAL_ERROR':
      return { ...state, isSaving: false, isSending: false, generalError: action.error };
    case 'OPEN_SEND_MODAL': {
      const resolvedDate =
        state.validUntil || state.sendValidUntil || computeValidUntilDateFromPreset('30d');
      return {
        ...state,
        sendModalOpen: true,
        sendValidUntil: resolvedDate,
        generalError: null,
      };
    }
    case 'CLOSE_SEND_MODAL':
      return { ...state, sendModalOpen: false, isSending: false, generalError: null };
    case 'SET_SEND_PRESET':
      return {
        ...state,
        sendValidityPreset: action.preset,
        sendValidUntil: action.date,
        generalError: null,
      };
    case 'SET_SEND_VALID_UNTIL':
      return {
        ...state,
        sendValidityPreset: 'custom',
        sendValidUntil: action.date,
        generalError: null,
      };
    case 'SET_SENT_RESULT':
      return {
        ...state,
        questionnaireId: action.questionnaireId,
        isSending: false,
        sentTokenUrl: action.tokenUrl,
        generalError: null,
      };
  }
}

function isSafeFieldId(id: string): boolean {
  return FIELD_ID_PATTERN.test(id) && !FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(id);
}

function validateComposerOptions(
  options: readonly QuestionnaireChoiceOption[],
  prefix: string,
  errors: Map<string, string>,
  t: (key: string) => string,
): void {
  if (options.length === 0) {
    errors.set(`${prefix}.options`, t('errors.optionsRequired'));
    return;
  }
  const seenValues = new Set<string>();
  for (const [optIdx, opt] of options.entries()) {
    const val = opt.value.trim();
    if (!val || FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(val)) {
      errors.set(`${prefix}.opt.${String(optIdx)}.value`, t('errors.optionValueInvalid'));
    } else if (seenValues.has(val)) {
      errors.set(`${prefix}.opt.${String(optIdx)}.value`, t('errors.optionValueDuplicate'));
    } else {
      seenValues.add(val);
    }
    if (!opt.label_en.trim()) {
      errors.set(`${prefix}.opt.${String(optIdx)}.label_en`, t('errors.labelEnRequired'));
    }
    if (!opt.label_de.trim()) {
      errors.set(`${prefix}.opt.${String(optIdx)}.label_de`, t('errors.labelDeRequired'));
    }
  }
}

export function validateQuestionnaireComposerForm(
  state: Pick<
    QuestionnaireComposerState,
    'title' | 'description' | 'dueAt' | 'validUntil' | 'internalNotes' | 'schemaSnapshot'
  >,
  t: (key: string) => string,
  now: Date = new Date(),
): QuestionnaireComposerErrors {
  const errors = new Map<string, string>();
  const trimmedTitle = state.title.trim();

  if (!trimmedTitle) {
    errors.set('title', t('errors.titleRequired'));
  } else if (trimmedTitle.length > 200) {
    errors.set('title', t('errors.titleTooLong'));
  }

  if (state.description.length > 2000) {
    errors.set('description', t('errors.descriptionTooLong'));
  }

  if (state.dueAt && !isValidIsoCalendarDate(state.dueAt)) {
    errors.set('dueAt', t('errors.dateInvalid'));
  }

  if (state.validUntil) {
    if (!isValidIsoCalendarDate(state.validUntil)) {
      errors.set('validUntil', t('errors.dateInvalid'));
    } else {
      const target = new Date(`${state.validUntil}T23:59:59.999Z`);
      if (target.getTime() <= now.getTime()) {
        errors.set('validUntil', t('errors.validUntilPast'));
      }
    }
  }

  if (state.internalNotes.length > 5000) {
    errors.set('internalNotes', t('errors.internalNotesTooLong'));
  }

  const fields = state.schemaSnapshot.fields;
  if (fields.length === 0) {
    errors.set('fields', t('errors.fieldsRequired'));
  }

  const seenIds = new Set<string>();
  for (const [idx, field] of fields.entries()) {
    const prefix = `field.${String(idx)}`;
    const trimmedId = field.id.trim();
    if (!isSafeFieldId(trimmedId)) {
      errors.set(`${prefix}.id`, t('errors.fieldIdInvalid'));
    } else if (seenIds.has(trimmedId)) {
      errors.set(`${prefix}.id`, t('errors.fieldIdDuplicate'));
    } else {
      seenIds.add(trimmedId);
    }

    if (field.type === 'section') {
      if (!field.title_en.trim()) {
        errors.set(`${prefix}.title_en`, t('errors.labelEnRequired'));
      }
      if (!field.title_de.trim()) {
        errors.set(`${prefix}.title_de`, t('errors.labelDeRequired'));
      }
      continue;
    }

    if (!field.label_en.trim()) {
      errors.set(`${prefix}.label_en`, t('errors.labelEnRequired'));
    }
    if (!field.label_de.trim()) {
      errors.set(`${prefix}.label_de`, t('errors.labelDeRequired'));
    }

    if (field.type === 'single_choice' || field.type === 'multi_choice') {
      validateComposerOptions(field.options, prefix, errors, t);
    } else if (field.type === 'repeatable_group') {
      if (field.minItems > field.maxItems) {
        errors.set(`${prefix}.minItems`, t('errors.minExceedsMax'));
      }
      if (field.subFields.length === 0) {
        errors.set(`${prefix}.subFields`, t('errors.subFieldsRequired'));
      }
      const seenSubIds = new Set<string>();
      for (const [subIdx, sub] of field.subFields.entries()) {
        const subPrefix = `${prefix}.sub.${String(subIdx)}`;
        const subId = sub.id.trim();
        if (!isSafeFieldId(subId)) {
          errors.set(`${subPrefix}.id`, t('errors.fieldIdInvalid'));
        } else if (seenSubIds.has(subId)) {
          errors.set(`${subPrefix}.id`, t('errors.fieldIdDuplicate'));
        } else {
          seenSubIds.add(subId);
        }
        if (!sub.label_en.trim()) {
          errors.set(`${subPrefix}.label_en`, t('errors.labelEnRequired'));
        }
        if (!sub.label_de.trim()) {
          errors.set(`${subPrefix}.label_de`, t('errors.labelDeRequired'));
        }
        if (sub.type === 'single_choice') {
          validateComposerOptions(sub.options, subPrefix, errors, t);
        }
      }
    } else if (field.type === 'file_upload') {
      const allowedSet = new Set<string>(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES);
      if (
        field.allowedMimeTypes.length === 0 ||
        field.allowedMimeTypes.some((mime) => !allowedSet.has(mime))
      ) {
        errors.set(`${prefix}.allowedMimeTypes`, t('errors.mimeRequired'));
      }
      if (field.maxFiles < 1 || field.maxFiles > 10) {
        errors.set(`${prefix}.maxFiles`, t('errors.fileLimitsInvalid'));
      }
      if (field.maxFileSizeMb < 1 || field.maxFileSizeMb > 10) {
        errors.set(`${prefix}.maxFileSizeMb`, t('errors.fileLimitsInvalid'));
      }
    }
  }

  return Object.fromEntries(errors);
}

export function validateSendModalForm(
  sendValidUntil: string,
  t: (key: string) => string,
  now: Date = new Date(),
): string | null {
  if (!sendValidUntil) return null;
  if (!isValidIsoCalendarDate(sendValidUntil)) {
    return t('errors.dateInvalid');
  }
  const target = new Date(`${sendValidUntil}T23:59:59.999Z`);
  if (target.getTime() <= now.getTime()) {
    return t('errors.validUntilPast');
  }
  return null;
}

function getIndexAttr(el: HTMLElement, attr = 'data-index'): number {
  const raw = el.getAttribute(attr);
  return raw !== null ? Number(raw) : -1;
}

function toOptionalDueAt(dateStr: string): Date | null {
  if (!dateStr) return null;
  return new Date(`${dateStr}T12:00:00.000Z`);
}

function toOptionalValidUntil(dateStr: string): Date | null {
  if (!dateStr) return null;
  return new Date(`${dateStr}T23:59:59.999Z`);
}

export interface QuestionnaireComposerControllerParams {
  state: QuestionnaireComposerState;
  project: QuestionnaireComposerProject;
  client: QuestionnaireComposerClient;
  templates: readonly QuestionnaireTemplate[];
  dispatch: React.Dispatch<QuestionnaireComposerAction>;
  setErrors: React.Dispatch<React.SetStateAction<QuestionnaireComposerErrors>>;
  createAction: typeof createQuestionnaireAction;
  updateAction: typeof updateQuestionnaireAction;
  sendAction: typeof sendQuestionnaireAction;
  router: { push: (url: string) => void; refresh: () => void };
  onSendModalOpenChange?: (open: boolean) => void;
  t: (key: string, values?: Record<string, string | number | Date>) => string;
}

export function createQuestionnaireComposerController(
  params: QuestionnaireComposerControllerParams,
) {
  const {
    state,
    project,
    client,
    templates,
    dispatch,
    setErrors,
    createAction,
    updateAction,
    sendAction,
    router,
    onSendModalOpenChange,
    t,
  } = params;

  const clearErrorKey = (key: string) => {
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const copy = new Map(Object.entries(prev));
      copy.delete(key);
      return Object.fromEntries(copy);
    });
  };

  const handleTemplateSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedId = e.target.value;
    const found = selectedId ? (templates.find((tpl) => tpl.id === selectedId) ?? null) : null;
    dispatch({ type: 'SELECT_TEMPLATE', template: found, projectTitle: project.title });
    setErrors({});
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch({ type: 'SET_TITLE', title: e.target.value });
    clearErrorKey('title');
  };

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    dispatch({ type: 'SET_DESCRIPTION', description: e.target.value });
    clearErrorKey('description');
  };

  const handleLocaleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextLocale = e.target.value === 'de' ? 'de' : 'en';
    dispatch({ type: 'SET_LOCALE', locale: nextLocale });
  };

  const handleDueAtChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch({ type: 'SET_DUE_AT', dueAt: e.target.value });
    clearErrorKey('dueAt');
  };

  const handleValidUntilChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch({ type: 'SET_VALID_UNTIL', validUntil: e.target.value });
    clearErrorKey('validUntil');
  };

  const handleInternalNotesChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    dispatch({ type: 'SET_INTERNAL_NOTES', internalNotes: e.target.value });
    clearErrorKey('internalNotes');
  };

  const handleNewFieldTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    dispatch({
      type: 'SET_NEW_FIELD_TYPE',
      fieldType: e.target.value as QuestionnaireFieldType,
    });
  };

  const handleAddField = () => {
    const created = createDefaultField(state.newFieldType, state.schemaSnapshot.fields);
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) => insertArrayItem(fields, created),
    });
    clearErrorKey('fields');
  };

  const handleMoveFieldUp = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx <= 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) => moveArrayItem(fields, idx, idx - 1),
    });
  };

  const handleMoveFieldDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0 || idx >= state.schemaSnapshot.fields.length - 1) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) => moveArrayItem(fields, idx, idx + 1),
    });
  };

  const handleRemoveField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) => removeArrayItem(fields, idx),
    });
  };

  const handleFieldTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const val = e.target.value;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type === 'section') {
            if (prop === 'id') return { ...field, id: val };
            if (prop === 'title_en') return { ...field, title_en: val };
            if (prop === 'title_de') return { ...field, title_de: val };
            if (prop === 'description_en') return { ...field, description_en: val };
            if (prop === 'description_de') return { ...field, description_de: val };
            return field;
          }
          if (prop === 'id') return { ...field, id: val };
          if (prop === 'label_en') return { ...field, label_en: val };
          if (prop === 'label_de') return { ...field, label_de: val };
          if (prop === 'help_en') return { ...field, help_en: val };
          if (prop === 'help_de') return { ...field, help_de: val };
          return field;
        }),
    });
    clearErrorKey(`field.${String(idx)}.${prop}`);
    if (prop === 'maxItems') {
      clearErrorKey(`field.${String(idx)}.minItems`);
    }
  };

  const handleFieldNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const parsedNum = Number.parseInt(e.target.value.trim(), 10);
    if (Number.isNaN(parsedNum)) return;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if ((field.type === 'short_text' || field.type === 'long_text') && prop === 'maxLength') {
            return { ...field, maxLength: parsedNum };
          }
          if (field.type === 'repeatable_group') {
            if (prop === 'minItems') return { ...field, minItems: parsedNum };
            if (prop === 'maxItems') return { ...field, maxItems: parsedNum };
          }
          if (field.type === 'file_upload') {
            if (prop === 'maxFiles') return { ...field, maxFiles: parsedNum };
            if (prop === 'maxFileSizeMb') return { ...field, maxFileSizeMb: parsedNum };
          }
          return field;
        }),
    });
    clearErrorKey(`field.${String(idx)}.${prop}`);
    if (prop === 'maxItems') {
      clearErrorKey(`field.${String(idx)}.minItems`);
    }
  };

  const handleFieldCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const checked = e.target.checked;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'section' && prop === 'required') {
            return { ...field, required: checked };
          }
          if (
            (field.type === 'single_choice' || field.type === 'multi_choice') &&
            prop === 'allowOther'
          ) {
            return { ...field, allowOther: checked };
          }
          return field;
        }),
    });
  };

  const handleMimeCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const mime = e.currentTarget.getAttribute('data-mime') as QuestionnaireUploadMimeType | null;
    if (idx < 0 || !mime) return;
    const checked = e.target.checked;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'file_upload') return field;
          const next = checked
            ? Array.from(new Set([...field.allowedMimeTypes, mime]))
            : field.allowedMimeTypes.filter((m) => m !== mime);
          return { ...field, allowedMimeTypes: next };
        }),
    });
    clearErrorKey(`field.${String(idx)}.allowedMimeTypes`);
  };

  const handlePresetKindChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0) return;
    const presetKind = e.target.value as RepeatableGroupPresetKind;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'repeatable_group') return field;
          return { ...field, presetKind, subFields: getPresetSubFields(presetKind) };
        }),
    });
    clearErrorKey(`field.${String(idx)}.subFields`);
  };

  const handleAddOption = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'single_choice' && field.type !== 'multi_choice') return field;
          return {
            ...field,
            options: insertArrayItem(field.options, createDefaultOption(field.options)),
          };
        }),
    });
    clearErrorKey(`field.${String(idx)}.options`);
  };

  const handleRemoveOption = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const optIdx = getIndexAttr(e.currentTarget, 'data-opt-index');
    if (idx < 0 || optIdx < 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'single_choice' && field.type !== 'multi_choice') return field;
          return { ...field, options: removeArrayItem(field.options, optIdx) };
        }),
    });
  };

  const handleOptionTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const optIdx = getIndexAttr(e.currentTarget, 'data-opt-index');
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || optIdx < 0 || !prop) return;
    const val = e.target.value;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'single_choice' && field.type !== 'multi_choice') return field;
          return {
            ...field,
            options: updateArrayItem(field.options, optIdx, (opt) => {
              if (prop === 'value') return { ...opt, value: val };
              if (prop === 'label_en') return { ...opt, label_en: val };
              if (prop === 'label_de') return { ...opt, label_de: val };
              return opt;
            }),
          };
        }),
    });
    clearErrorKey(`field.${String(idx)}.opt.${String(optIdx)}.${prop}`);
  };

  const handleAddSubField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subType =
      (e.currentTarget.getAttribute('data-sub-type') as RepeatableSubFieldType | null) ??
      'short_text';
    if (idx < 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'repeatable_group') return field;
          const created = createDefaultSubField(subType, field.subFields);
          return { ...field, subFields: insertArrayItem(field.subFields, created) };
        }),
    });
  };

  const handleRemoveSubField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx < 0) return;
    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'repeatable_group') return field;
          return { ...field, subFields: removeArrayItem(field.subFields, subIdx) };
        }),
    });
  };

  const handleSubFieldTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || subIdx < 0 || !prop) return;
    const val = e.target.value;

    dispatch({
      type: 'UPDATE_FIELDS',
      updater: (fields) =>
        updateArrayItem(fields, idx, (field) => {
          if (field.type !== 'repeatable_group') return field;
          return {
            ...field,
            subFields: updateArrayItem(field.subFields, subIdx, (sub) => {
              if (prop === 'id') return { ...sub, id: val };
              if (prop === 'label_en') return { ...sub, label_en: val };
              if (prop === 'label_de') return { ...sub, label_de: val };
              return sub;
            }),
          };
        }),
    });
    clearErrorKey(`field.${String(idx)}.sub.${String(subIdx)}.${prop}`);
  };

  const persistDraft = async (): Promise<string | null> => {
    const cleanSchema = sanitizeSchemaForPersistence(state.schemaSnapshot);
    if (!state.questionnaireId) {
      const res = await createAction({
        projectId: project.id,
        clientId: client.id,
        templateId: state.templateId,
        title: state.title.trim(),
        description: state.description.trim() || null,
        locale: state.locale,
        schemaSnapshot: cleanSchema,
        dueAt: toOptionalDueAt(state.dueAt),
        validUntil: toOptionalValidUntil(state.validUntil),
        internalNotes: state.internalNotes.trim() || null,
      });
      if (!res.success) {
        dispatch({ type: 'SET_GENERAL_ERROR', error: res.error || t('errors.saveFailed') });
        return null;
      }
      return res.data.id;
    }

    const res = await updateAction({
      questionnaireId: state.questionnaireId,
      title: state.title.trim(),
      description: state.description.trim() || null,
      locale: state.locale,
      schemaSnapshot: cleanSchema,
      dueAt: toOptionalDueAt(state.dueAt),
      validUntil: toOptionalValidUntil(state.validUntil),
      internalNotes: state.internalNotes.trim() || null,
    });
    if (!res.success) {
      dispatch({ type: 'SET_GENERAL_ERROR', error: res.error || t('errors.saveFailed') });
      return null;
    }
    return res.data.id;
  };

  const handleSaveDraft = () => {
    const validationErrors = validateQuestionnaireComposerForm(state, t);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    setErrors({});
    dispatch({ type: 'SET_SAVING', isSaving: true });
    const wasNew = !state.questionnaireId;
    void (async () => {
      const savedId = await persistDraft();
      if (!savedId) return;

      dispatch({ type: 'SET_SAVE_SUCCESS', questionnaireId: savedId });
      if (wasNew) {
        router.push(`/projects/${project.id}/questionnaires/${savedId}`);
      } else {
        router.refresh();
      }
    })();
  };

  const handleOpenSendModal = () => {
    const validationErrors = validateQuestionnaireComposerForm(state, t);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }
    setErrors({});
    onSendModalOpenChange?.(true);
    dispatch({ type: 'OPEN_SEND_MODAL' });
  };

  const handleCloseSendModal = () => {
    onSendModalOpenChange?.(false);
    dispatch({ type: 'CLOSE_SEND_MODAL' });
  };

  const handleSendPresetChange = (preset: SendValidityPreset) => {
    const nextDate =
      preset === 'custom' ? state.sendValidUntil : computeValidUntilDateFromPreset(preset);
    dispatch({ type: 'SET_SEND_PRESET', preset, date: nextDate });
  };

  const handleSendValidUntilChange = (date: string) => {
    dispatch({ type: 'SET_SEND_VALID_UNTIL', date });
  };

  const handleConfirmSend = () => {
    const sendErr = validateSendModalForm(state.sendValidUntil, t);
    if (sendErr) {
      dispatch({ type: 'SET_GENERAL_ERROR', error: sendErr });
      return;
    }

    dispatch({ type: 'SET_SENDING', isSending: true });
    void (async () => {
      const savedId = await persistDraft();
      if (!savedId) return;

      if (!state.questionnaireId) {
        dispatch({ type: 'SET_DRAFT_ID', questionnaireId: savedId });
      }

      const sendRes = await sendAction({
        questionnaireId: savedId,
        dueAt: toOptionalDueAt(state.dueAt),
        validUntil: toOptionalValidUntil(state.sendValidUntil),
      });

      if (!sendRes.success) {
        dispatch({ type: 'SET_GENERAL_ERROR', error: sendRes.error || t('errors.sendFailed') });
        return;
      }

      dispatch({
        type: 'SET_SENT_RESULT',
        questionnaireId: savedId,
        tokenUrl: sendRes.data.tokenUrl,
      });
    })();
  };

  const handleDoneAfterSend = () => {
    const targetId = state.questionnaireId;
    onSendModalOpenChange?.(false);
    dispatch({ type: 'CLOSE_SEND_MODAL' });
    if (targetId) {
      router.push(`/projects/${project.id}/questionnaires/${targetId}`);
      router.refresh();
    }
  };

  return {
    handleTemplateSelectChange,
    handleTitleChange,
    handleDescriptionChange,
    handleLocaleChange,
    handleDueAtChange,
    handleValidUntilChange,
    handleInternalNotesChange,
    handleNewFieldTypeChange,
    handleAddField,
    handleMoveFieldUp,
    handleMoveFieldDown,
    handleRemoveField,
    handleFieldTextChange,
    handleFieldNumberChange,
    handleFieldCheckboxChange,
    handleMimeCheckboxChange,
    handlePresetKindChange,
    handleAddOption,
    handleRemoveOption,
    handleOptionTextChange,
    handleAddSubField,
    handleRemoveSubField,
    handleSubFieldTextChange,
    handleSaveDraft,
    handleOpenSendModal,
    handleCloseSendModal,
    handleSendPresetChange,
    handleSendValidUntilChange,
    handleConfirmSend,
    handleDoneAfterSend,
  };
}

export function createSendQuestionnaireModalController(
  onClose: () => void,
  onPresetChange: (preset: SendValidityPreset) => void,
  onValidUntilChange: (date: string) => void,
  onConfirmSend: () => void | Promise<void>,
  triggerTestId = 'open-send-questionnaire-btn',
  resolvedShareUrl?: string,
  setCopied?: (val: boolean) => void,
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) onClose();
    },
    handleCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      if (typeof document !== 'undefined') {
        document.querySelector<HTMLElement>(`[data-testid="${triggerTestId}"]`)?.focus();
      }
    },
    handlePresetSelectChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      onPresetChange(e.target.value as SendValidityPreset);
    },
    handleValidUntilInputChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      onValidUntilChange(e.target.value);
    },
    handleConfirmClick: () => {
      void onConfirmSend();
    },
    handleCopySentUrl: () => {
      if (!resolvedShareUrl) return;
      void (async () => {
        if (typeof navigator !== 'undefined' && 'clipboard' in navigator) {
          try {
            await navigator.clipboard.writeText(resolvedShareUrl);
          } catch {
            // Clipboard API may be unavailable; input remains selectable
          }
        }
        setCopied?.(true);
      })();
    },
  };
}
