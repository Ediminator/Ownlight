import type * as React from 'react';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import {
  ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES,
  FORBIDDEN_QUESTIONNAIRE_KEY_SET,
  QUESTIONNAIRE_PROJECT_TYPE_KEYS,
  REPEATABLE_GROUP_PRESET_KINDS,
  isValidIsoCalendarDate,
  type QuestionnaireChoiceOption,
  type QuestionnaireField,
  type QuestionnaireFormSchema,
  type QuestionnaireProjectTypeKey,
  type QuestionnaireUploadMimeType,
  type RepeatableGroupPresetKind,
  type RepeatableSubField,
} from '@/lib/questionnaires/schema';
import type {
  CreateQuestionnaireTemplateInput,
  UpdateQuestionnaireTemplateActionInput,
  DuplicateQuestionnaireTemplateActionInput,
  ArchiveQuestionnaireTemplateActionInput,
} from '@/server/questionnaires/schema';
import type { QuestionnaireActionResult } from '@/server/questionnaires/actions';

export type TranslationFunction = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type QuestionnaireFieldType = QuestionnaireField['type'];
export type RepeatableSubFieldType = RepeatableSubField['type'];
export type PreviewLocale = 'en' | 'de';

export const QUESTIONNAIRE_FIELD_TYPES: readonly QuestionnaireFieldType[] = [
  'section',
  'short_text',
  'long_text',
  'single_choice',
  'multi_choice',
  'date',
  'time',
  'repeatable_group',
  'file_upload',
] as const;

export const REPEATABLE_SUBFIELD_TYPES: readonly RepeatableSubFieldType[] = [
  'short_text',
  'long_text',
  'time',
  'single_choice',
] as const;

export const MIME_TYPE_OPTIONS: readonly {
  mime: QuestionnaireUploadMimeType;
  labelKey: string;
  shortLabel: string;
}[] = [
  { mime: 'image/jpeg', labelKey: 'builder.mimeTypes.jpeg', shortLabel: 'JPEG' },
  { mime: 'image/png', labelKey: 'builder.mimeTypes.png', shortLabel: 'PNG' },
  { mime: 'image/webp', labelKey: 'builder.mimeTypes.webp', shortLabel: 'WebP' },
  { mime: 'application/pdf', labelKey: 'builder.mimeTypes.pdf', shortLabel: 'PDF' },
] as const;

const MIME_SHORT_LABEL_MAP = new Map<string, string>(
  MIME_TYPE_OPTIONS.map((opt) => [opt.mime, opt.shortLabel]),
);

const PROJECT_TYPE_LABEL_MAP = new Map<string, string>([
  ['wedding', 'list.projectTypes.wedding'],
  ['portrait', 'list.projectTypes.portrait'],
  ['commercial', 'list.projectTypes.commercial'],
  ['event', 'list.projectTypes.event'],
  ['video', 'list.projectTypes.video'],
  ['general', 'list.projectTypes.general'],
]);

const FIELD_TYPE_LABEL_MAP = new Map<QuestionnaireFieldType, string>([
  ['section', 'builder.fieldTypes.section'],
  ['short_text', 'builder.fieldTypes.short_text'],
  ['long_text', 'builder.fieldTypes.long_text'],
  ['single_choice', 'builder.fieldTypes.single_choice'],
  ['multi_choice', 'builder.fieldTypes.multi_choice'],
  ['date', 'builder.fieldTypes.date'],
  ['time', 'builder.fieldTypes.time'],
  ['repeatable_group', 'builder.fieldTypes.repeatable_group'],
  ['file_upload', 'builder.fieldTypes.file_upload'],
]);

const PRESET_LABEL_MAP = new Map<RepeatableGroupPresetKind, string>([
  ['timeline', 'builder.presets.timeline'],
  ['shot_list', 'builder.presets.shot_list'],
  ['custom', 'builder.presets.custom'],
]);

export const PROJECT_TYPE_OPTIONS: readonly { value: string; labelKey: string }[] = [
  { value: '', labelKey: 'list.filterAll' },
  ...QUESTIONNAIRE_PROJECT_TYPE_KEYS.map((key) => ({
    value: key,
    labelKey: PROJECT_TYPE_LABEL_MAP.get(key) ?? 'list.projectTypeNone',
  })),
];

export const BUILDER_PROJECT_TYPE_OPTIONS: readonly { value: string; labelKey: string }[] = [
  { value: '', labelKey: 'builder.projectTypeNone' },
  ...QUESTIONNAIRE_PROJECT_TYPE_KEYS.map((key) => ({
    value: key,
    labelKey: PROJECT_TYPE_LABEL_MAP.get(key) ?? 'builder.projectTypeNone',
  })),
];

export const REPEATABLE_PRESET_OPTIONS: readonly {
  value: RepeatableGroupPresetKind;
  labelKey: string;
}[] = REPEATABLE_GROUP_PRESET_KINDS.map((kind) => ({
  value: kind,
  labelKey: PRESET_LABEL_MAP.get(kind) ?? 'builder.presets.custom',
}));

export function getQuestionnaireProjectTypeLabelKey(
  projectTypeKey: string | null | undefined,
): string {
  return (
    (projectTypeKey ? PROJECT_TYPE_LABEL_MAP.get(projectTypeKey) : undefined) ??
    'list.projectTypeNone'
  );
}

export function getFieldTypeLabelKey(fieldType: QuestionnaireFieldType): string {
  return FIELD_TYPE_LABEL_MAP.get(fieldType) ?? 'builder.fieldTypes.short_text';
}

export function formatAllowedMimeLabels(mimes: readonly string[]): string {
  return mimes.map((mime) => MIME_SHORT_LABEL_MAP.get(mime) ?? mime).join(', ');
}

/**
 * Converts a template name into a clean kebab-case slug.
 */
export function deriveTemplateSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

const FIELD_ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;

export function getPresetSubFields(presetKind: RepeatableGroupPresetKind): RepeatableSubField[] {
  if (presetKind === 'timeline') {
    return [
      {
        id: 'time',
        type: 'time',
        label_en: 'Start time',
        label_de: 'Uhrzeit',
        required: true,
      },
      {
        id: 'title',
        type: 'short_text',
        label_en: 'Milestone / Event',
        label_de: 'Programmpunkt',
        required: true,
        maxLength: 200,
        placeholder_en: 'e.g. First look in garden',
        placeholder_de: 'z. B. First Look im Garten',
      },
      {
        id: 'location',
        type: 'short_text',
        label_en: 'Location / Venue',
        label_de: 'Ort / Location',
        required: false,
        maxLength: 200,
      },
      {
        id: 'notes',
        type: 'long_text',
        label_en: 'Details or key people',
        label_de: 'Hinweise oder beteiligte Personen',
        required: false,
        maxLength: 500,
      },
    ];
  }

  if (presetKind === 'shot_list') {
    return [
      {
        id: 'group_name',
        type: 'short_text',
        label_en: 'Group title',
        label_de: 'Gruppenbezeichnung',
        required: true,
        maxLength: 150,
        placeholder_en: 'e.g. Couple with parents',
        placeholder_de: 'z. B. Brautpaar mit Eltern',
      },
      {
        id: 'participants',
        type: 'long_text',
        label_en: 'First names / relationship notes',
        label_de: 'Vornamen / Hinweise',
        required: false,
        maxLength: 500,
      },
      {
        id: 'priority',
        type: 'single_choice',
        label_en: 'Priority',
        label_de: 'Priorität',
        required: false,
        allowOther: false,
        options: [
          { value: 'must_have', label_en: 'Must-have', label_de: 'Unbedingt' },
          { value: 'nice_to_have', label_en: 'If time permits', label_de: 'Wenn Zeit bleibt' },
        ],
      },
    ];
  }

  return [
    {
      id: 'item_title',
      type: 'short_text',
      label_en: 'Item',
      label_de: 'Eintrag',
      required: true,
      maxLength: 200,
    },
    {
      id: 'item_notes',
      type: 'long_text',
      label_en: 'Notes',
      label_de: 'Hinweise',
      required: false,
      maxLength: 500,
    },
  ];
}

function nextUniqueId(base: string, existingIds: ReadonlySet<string>): string {
  if (!existingIds.has(base)) {
    return base;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}_${String(i)}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `${base}_${String(Date.now()).slice(-6)}`;
}

export function createDefaultOption(
  existingOptions: readonly QuestionnaireChoiceOption[] = [],
): QuestionnaireChoiceOption {
  const existingValues = new Set(existingOptions.map((o) => o.value));
  const num = existingOptions.length + 1;
  const value = nextUniqueId(`option_${String(num)}`, existingValues);
  return {
    value,
    label_en: `Option ${String(num)}`,
    label_de: `Option ${String(num)}`,
  };
}

export function createDefaultSubField(
  type: RepeatableSubFieldType,
  existingSubFields: readonly RepeatableSubField[] = [],
): RepeatableSubField {
  const existingIds = new Set(existingSubFields.map((s) => s.id));
  const id = nextUniqueId(`col_${type}`, existingIds);
  const num = existingSubFields.length + 1;

  switch (type) {
    case 'time':
      return {
        id,
        type: 'time',
        label_en: `Time ${String(num)}`,
        label_de: `Uhrzeit ${String(num)}`,
        required: false,
      };
    case 'long_text':
      return {
        id,
        type: 'long_text',
        label_en: `Notes ${String(num)}`,
        label_de: `Notizen ${String(num)}`,
        required: false,
        maxLength: 500,
      };
    case 'single_choice':
      return {
        id,
        type: 'single_choice',
        label_en: `Choice ${String(num)}`,
        label_de: `Auswahl ${String(num)}`,
        required: false,
        allowOther: false,
        options: [
          { value: 'option_1', label_en: 'Option 1', label_de: 'Option 1' },
          { value: 'option_2', label_en: 'Option 2', label_de: 'Option 2' },
        ],
      };
    case 'short_text':
    default:
      return {
        id,
        type: 'short_text',
        label_en: `Column ${String(num)}`,
        label_de: `Spalte ${String(num)}`,
        required: false,
        maxLength: 200,
      };
  }
}

export function createDefaultField(
  type: QuestionnaireFieldType,
  existingFields: readonly QuestionnaireField[] = [],
): QuestionnaireField {
  const existingIds = new Set(existingFields.map((f) => f.id));
  const num = existingFields.length + 1;
  const id = nextUniqueId(`${type}_${String(num)}`, existingIds);

  switch (type) {
    case 'section':
      return {
        id,
        type: 'section',
        title_en: `Section ${String(num)}`,
        title_de: `Abschnitt ${String(num)}`,
        description_en: '',
        description_de: '',
      };
    case 'short_text':
      return {
        id,
        type: 'short_text',
        label_en: `Short Answer ${String(num)}`,
        label_de: `Kurzantwort ${String(num)}`,
        required: false,
        maxLength: 200,
      };
    case 'long_text':
      return {
        id,
        type: 'long_text',
        label_en: `Detailed Notes ${String(num)}`,
        label_de: `Ausführliche Hinweise ${String(num)}`,
        required: false,
        maxLength: 2000,
      };
    case 'single_choice':
      return {
        id,
        type: 'single_choice',
        label_en: `Single Choice ${String(num)}`,
        label_de: `Einzelauswahl ${String(num)}`,
        required: false,
        allowOther: false,
        options: [
          { value: 'option_1', label_en: 'Option 1', label_de: 'Option 1' },
          { value: 'option_2', label_en: 'Option 2', label_de: 'Option 2' },
        ],
      };
    case 'multi_choice':
      return {
        id,
        type: 'multi_choice',
        label_en: `Multiple Choice ${String(num)}`,
        label_de: `Mehrfachauswahl ${String(num)}`,
        required: false,
        allowOther: false,
        options: [
          { value: 'option_1', label_en: 'Option 1', label_de: 'Option 1' },
          { value: 'option_2', label_en: 'Option 2', label_de: 'Option 2' },
        ],
      };
    case 'date':
      return {
        id,
        type: 'date',
        label_en: `Date ${String(num)}`,
        label_de: `Datum ${String(num)}`,
        required: false,
      };
    case 'time':
      return {
        id,
        type: 'time',
        label_en: `Time ${String(num)}`,
        label_de: `Uhrzeit ${String(num)}`,
        required: false,
        stepMinutes: 15,
      };
    case 'repeatable_group':
      return {
        id,
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Event Timeline',
        label_de: 'Tagesablauf',
        required: false,
        minItems: 1,
        maxItems: 25,
        subFields: getPresetSubFields('timeline'),
      };
    case 'file_upload':
      return {
        id,
        type: 'file_upload',
        label_en: 'Attachments & References',
        label_de: 'Dateien & Inspirationen',
        required: false,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
        maxFiles: 5,
        maxFileSizeMb: 10,
      };
  }
}

export function moveArrayItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return [...items];
  }
  const copy = [...items];
  const [moved] = copy.splice(fromIndex, 1);
  if (moved !== undefined) {
    copy.splice(toIndex, 0, moved);
  }
  return copy;
}

export function insertArrayItem<T>(items: readonly T[], item: T, index?: number): T[] {
  const copy = [...items];
  if (index === undefined || index < 0 || index > copy.length) {
    copy.push(item);
  } else {
    copy.splice(index, 0, item);
  }
  return copy;
}

export function removeArrayItem<T>(items: readonly T[], index: number): T[] {
  if (index < 0 || index >= items.length) {
    return [...items];
  }
  return items.filter((_, i) => i !== index);
}

export function updateArrayItem<T>(
  items: readonly T[],
  index: number,
  updater: (item: T) => T,
): T[] {
  return items.map((item, i) => (i === index ? updater(item) : item));
}

export interface QuestionnaireTemplateFilterOptions {
  projectTypeKey?: string;
  showArchived?: boolean;
  searchQuery?: string;
}

export function filterQuestionnaireTemplates(
  templates: readonly QuestionnaireTemplate[],
  options: QuestionnaireTemplateFilterOptions = {},
): QuestionnaireTemplate[] {
  const { projectTypeKey = '', showArchived = false, searchQuery = '' } = options;
  const query = searchQuery.trim().toLowerCase();

  return templates
    .filter((tpl) => {
      if (!showArchived && !tpl.isActive) return false;
      if (showArchived && tpl.isActive) return false;
      if (projectTypeKey && tpl.projectTypeKey !== projectTypeKey) return false;

      if (query) {
        const haystack = [
          tpl.name,
          tpl.slug,
          tpl.titleEn,
          tpl.titleDe,
          tpl.descriptionEn ?? '',
          tpl.descriptionDe ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface QuestionnaireTemplateFormData {
  id?: string;
  name: string;
  slug: string;
  projectTypeKey: string;
  titleEn: string;
  titleDe: string;
  descriptionEn: string;
  descriptionDe: string;
  schemaJson: QuestionnaireFormSchema;
}

export type QuestionnaireTemplateFormErrors = Record<string, string>;

export function initialQuestionnaireTemplateFormData(
  template?: QuestionnaireTemplate | null,
): QuestionnaireTemplateFormData {
  if (template) {
    return {
      id: template.id,
      name: template.name,
      slug: template.slug,
      projectTypeKey: template.projectTypeKey ?? '',
      titleEn: template.titleEn,
      titleDe: template.titleDe,
      descriptionEn: template.descriptionEn ?? '',
      descriptionDe: template.descriptionDe ?? '',
      schemaJson: structuredClone(template.schemaJson),
    };
  }

  return {
    name: '',
    slug: '',
    projectTypeKey: '',
    titleEn: '',
    titleDe: '',
    descriptionEn: '',
    descriptionDe: '',
    schemaJson: {
      version: 1,
      fields: [
        {
          id: 'sec_overview',
          type: 'section',
          title_en: 'Session Details',
          title_de: 'Details zum Shooting',
          description_en: '',
          description_de: '',
        },
        {
          id: 'notes',
          type: 'long_text',
          label_en: 'Important notes & preferences',
          label_de: 'Wichtige Hinweise & Wünsche',
          required: false,
          maxLength: 2000,
        },
      ],
    },
  };
}

function isValidKebabSlug(slug: string): boolean {
  return (
    /^[a-z0-9-]+$/.test(slug) &&
    !slug.startsWith('-') &&
    !slug.endsWith('-') &&
    !slug.includes('--')
  );
}

function isSafeFieldId(id: string): boolean {
  return FIELD_ID_PATTERN.test(id) && !FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(id);
}

function validateChoiceOptions(
  options: readonly QuestionnaireChoiceOption[],
  prefix: string,
  errors: Map<string, string>,
  t: TranslationFunction,
): void {
  if (options.length === 0) {
    errors.set(`${prefix}.options`, t('builder.errors.optionsRequired'));
    return;
  }
  const seenValues = new Set<string>();
  for (const [optIdx, opt] of options.entries()) {
    const val = opt.value.trim();
    if (!val || FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(val)) {
      errors.set(`${prefix}.opt.${String(optIdx)}.value`, t('builder.errors.optionValueInvalid'));
    } else if (seenValues.has(val)) {
      errors.set(`${prefix}.opt.${String(optIdx)}.value`, t('builder.errors.optionValueDuplicate'));
    } else {
      seenValues.add(val);
    }
    if (!opt.label_en.trim()) {
      errors.set(`${prefix}.opt.${String(optIdx)}.label_en`, t('builder.errors.labelEnRequired'));
    }
    if (!opt.label_de.trim()) {
      errors.set(`${prefix}.opt.${String(optIdx)}.label_de`, t('builder.errors.labelDeRequired'));
    }
  }
}

export function validateQuestionnaireTemplateForm(
  data: QuestionnaireTemplateFormData,
  t: TranslationFunction,
): QuestionnaireTemplateFormErrors {
  const errors = new Map<string, string>();

  const trimmedName = data.name.trim();
  if (!trimmedName) {
    errors.set('name', t('builder.errors.nameRequired'));
  } else if (trimmedName.length > 150) {
    errors.set('name', t('builder.errors.nameTooLong'));
  }

  const trimmedSlug = data.slug.trim();
  if (!trimmedSlug) {
    errors.set('slug', t('builder.errors.slugRequired'));
  } else if (!isValidKebabSlug(trimmedSlug)) {
    errors.set('slug', t('builder.errors.slugInvalid'));
  } else if (trimmedSlug.length > 100) {
    errors.set('slug', t('builder.errors.slugTooLong'));
  }

  if (!data.titleEn.trim()) {
    errors.set('titleEn', t('builder.errors.titleEnRequired'));
  } else if (data.titleEn.trim().length > 200) {
    errors.set('titleEn', t('builder.errors.titleTooLong'));
  }

  if (!data.titleDe.trim()) {
    errors.set('titleDe', t('builder.errors.titleDeRequired'));
  } else if (data.titleDe.trim().length > 200) {
    errors.set('titleDe', t('builder.errors.titleTooLong'));
  }

  if (data.descriptionEn.length > 2000) {
    errors.set('descriptionEn', t('builder.errors.descriptionTooLong'));
  }
  if (data.descriptionDe.length > 2000) {
    errors.set('descriptionDe', t('builder.errors.descriptionTooLong'));
  }

  const fields = data.schemaJson.fields;
  if (fields.length === 0) {
    errors.set('fields', t('builder.errors.fieldsRequired'));
  }

  const seenIds = new Set<string>();
  for (const [idx, field] of fields.entries()) {
    const prefix = `field.${String(idx)}`;
    const trimmedId = field.id.trim();
    if (!isSafeFieldId(trimmedId)) {
      errors.set(`${prefix}.id`, t('builder.errors.fieldIdInvalid'));
    } else if (seenIds.has(trimmedId)) {
      errors.set(`${prefix}.id`, t('builder.errors.fieldIdDuplicate'));
    } else {
      seenIds.add(trimmedId);
    }

    if (field.type === 'section') {
      if (!field.title_en.trim()) {
        errors.set(`${prefix}.title_en`, t('builder.errors.labelEnRequired'));
      }
      if (!field.title_de.trim()) {
        errors.set(`${prefix}.title_de`, t('builder.errors.labelDeRequired'));
      }
      continue;
    }

    if (!field.label_en.trim()) {
      errors.set(`${prefix}.label_en`, t('builder.errors.labelEnRequired'));
    }
    if (!field.label_de.trim()) {
      errors.set(`${prefix}.label_de`, t('builder.errors.labelDeRequired'));
    }

    if (field.type === 'single_choice' || field.type === 'multi_choice') {
      validateChoiceOptions(field.options, prefix, errors, t);
      if (
        field.type === 'multi_choice' &&
        field.minSelections !== undefined &&
        field.maxSelections !== undefined &&
        field.minSelections > field.maxSelections
      ) {
        errors.set(`${prefix}.minSelections`, t('builder.errors.minExceedsMax'));
      }
    } else if (field.type === 'date') {
      if (field.minDate && !isValidIsoCalendarDate(field.minDate)) {
        errors.set(`${prefix}.minDate`, t('builder.errors.dateInvalid'));
      }
      if (field.maxDate && !isValidIsoCalendarDate(field.maxDate)) {
        errors.set(`${prefix}.maxDate`, t('builder.errors.dateInvalid'));
      }
      if (field.minDate && field.maxDate && field.minDate > field.maxDate) {
        errors.set(`${prefix}.minDate`, t('builder.errors.dateRangeInvalid'));
      }
    } else if (field.type === 'repeatable_group') {
      if (field.minItems > field.maxItems) {
        errors.set(`${prefix}.minItems`, t('builder.errors.minExceedsMax'));
      }
      if (field.subFields.length === 0) {
        errors.set(`${prefix}.subFields`, t('builder.errors.subFieldsRequired'));
      }
      const seenSubIds = new Set<string>();
      for (const [subIdx, sub] of field.subFields.entries()) {
        const subPrefix = `${prefix}.sub.${String(subIdx)}`;
        const subId = sub.id.trim();
        if (!isSafeFieldId(subId)) {
          errors.set(`${subPrefix}.id`, t('builder.errors.fieldIdInvalid'));
        } else if (seenSubIds.has(subId)) {
          errors.set(`${subPrefix}.id`, t('builder.errors.fieldIdDuplicate'));
        } else {
          seenSubIds.add(subId);
        }
        if (!sub.label_en.trim()) {
          errors.set(`${subPrefix}.label_en`, t('builder.errors.labelEnRequired'));
        }
        if (!sub.label_de.trim()) {
          errors.set(`${subPrefix}.label_de`, t('builder.errors.labelDeRequired'));
        }
        if (sub.type === 'single_choice') {
          validateChoiceOptions(sub.options, subPrefix, errors, t);
        }
      }
    } else if (field.type === 'file_upload') {
      const allowedSet = new Set<string>(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES);
      if (
        field.allowedMimeTypes.length === 0 ||
        field.allowedMimeTypes.some((mime) => !allowedSet.has(mime))
      ) {
        errors.set(`${prefix}.allowedMimeTypes`, t('builder.errors.mimeRequired'));
      }
      if (field.maxFiles < 1 || field.maxFiles > 10) {
        errors.set(`${prefix}.maxFiles`, t('builder.errors.fileLimitsInvalid'));
      }
      if (field.maxFileSizeMb < 1 || field.maxFileSizeMb > 10) {
        errors.set(`${prefix}.maxFileSizeMb`, t('builder.errors.fileLimitsInvalid'));
      }
    }
  }

  return Object.fromEntries(errors);
}

/**
 * Strips empty optional strings from form schema so Zod .strict() receives clean optional properties.
 */
export function sanitizeSchemaForPersistence(
  schema: QuestionnaireFormSchema,
): QuestionnaireFormSchema {
  const cleanOpt = (s: string | undefined): string | undefined => {
    const trimmed = s?.trim();
    return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
  };

  const cleanSubField = (sub: RepeatableSubField): RepeatableSubField => {
    const base = {
      id: sub.id.trim(),
      label_en: sub.label_en.trim(),
      label_de: sub.label_de.trim(),
      ...(cleanOpt(sub.help_en) ? { help_en: cleanOpt(sub.help_en) } : {}),
      ...(cleanOpt(sub.help_de) ? { help_de: cleanOpt(sub.help_de) } : {}),
      required: sub.required,
    };
    switch (sub.type) {
      case 'short_text':
        return {
          ...base,
          type: 'short_text',
          maxLength: sub.maxLength,
          ...(cleanOpt(sub.placeholder_en) ? { placeholder_en: cleanOpt(sub.placeholder_en) } : {}),
          ...(cleanOpt(sub.placeholder_de) ? { placeholder_de: cleanOpt(sub.placeholder_de) } : {}),
        };
      case 'long_text':
        return {
          ...base,
          type: 'long_text',
          maxLength: sub.maxLength,
          ...(cleanOpt(sub.placeholder_en) ? { placeholder_en: cleanOpt(sub.placeholder_en) } : {}),
          ...(cleanOpt(sub.placeholder_de) ? { placeholder_de: cleanOpt(sub.placeholder_de) } : {}),
        };
      case 'time':
        return {
          ...base,
          type: 'time',
          ...(sub.stepMinutes !== undefined ? { stepMinutes: sub.stepMinutes } : {}),
        };
      case 'single_choice':
        return {
          ...base,
          type: 'single_choice',
          allowOther: sub.allowOther,
          options: sub.options.map((o) => ({
            value: o.value.trim(),
            label_en: o.label_en.trim(),
            label_de: o.label_de.trim(),
          })),
        };
    }
  };

  const fields: QuestionnaireField[] = schema.fields.map((field) => {
    if (field.type === 'section') {
      return {
        id: field.id.trim(),
        type: 'section',
        title_en: field.title_en.trim(),
        title_de: field.title_de.trim(),
        ...(cleanOpt(field.description_en)
          ? { description_en: cleanOpt(field.description_en) }
          : {}),
        ...(cleanOpt(field.description_de)
          ? { description_de: cleanOpt(field.description_de) }
          : {}),
      };
    }

    const base = {
      id: field.id.trim(),
      label_en: field.label_en.trim(),
      label_de: field.label_de.trim(),
      ...(cleanOpt(field.help_en) ? { help_en: cleanOpt(field.help_en) } : {}),
      ...(cleanOpt(field.help_de) ? { help_de: cleanOpt(field.help_de) } : {}),
      required: field.required,
    };

    switch (field.type) {
      case 'short_text':
        return {
          ...base,
          type: 'short_text',
          maxLength: field.maxLength,
          ...(cleanOpt(field.placeholder_en)
            ? { placeholder_en: cleanOpt(field.placeholder_en) }
            : {}),
          ...(cleanOpt(field.placeholder_de)
            ? { placeholder_de: cleanOpt(field.placeholder_de) }
            : {}),
        };
      case 'long_text':
        return {
          ...base,
          type: 'long_text',
          maxLength: field.maxLength,
          ...(cleanOpt(field.placeholder_en)
            ? { placeholder_en: cleanOpt(field.placeholder_en) }
            : {}),
          ...(cleanOpt(field.placeholder_de)
            ? { placeholder_de: cleanOpt(field.placeholder_de) }
            : {}),
        };
      case 'single_choice':
        return {
          ...base,
          type: 'single_choice',
          allowOther: field.allowOther,
          options: field.options.map((o) => ({
            value: o.value.trim(),
            label_en: o.label_en.trim(),
            label_de: o.label_de.trim(),
          })),
        };
      case 'multi_choice':
        return {
          ...base,
          type: 'multi_choice',
          allowOther: field.allowOther,
          ...(field.minSelections !== undefined ? { minSelections: field.minSelections } : {}),
          ...(field.maxSelections !== undefined ? { maxSelections: field.maxSelections } : {}),
          options: field.options.map((o) => ({
            value: o.value.trim(),
            label_en: o.label_en.trim(),
            label_de: o.label_de.trim(),
          })),
        };
      case 'date':
        return {
          ...base,
          type: 'date',
          ...(cleanOpt(field.minDate) ? { minDate: cleanOpt(field.minDate) } : {}),
          ...(cleanOpt(field.maxDate) ? { maxDate: cleanOpt(field.maxDate) } : {}),
        };
      case 'time':
        return {
          ...base,
          type: 'time',
          ...(field.stepMinutes !== undefined ? { stepMinutes: field.stepMinutes } : {}),
        };
      case 'repeatable_group':
        return {
          ...base,
          type: 'repeatable_group',
          presetKind: field.presetKind,
          minItems: field.minItems,
          maxItems: field.maxItems,
          subFields: field.subFields.map(cleanSubField),
        };
      case 'file_upload':
        return {
          ...base,
          type: 'file_upload',
          allowedMimeTypes: [...field.allowedMimeTypes],
          maxFiles: field.maxFiles,
          maxFileSizeMb: field.maxFileSizeMb,
        };
    }
  });

  return {
    version: schema.version,
    fields,
  };
}

export function createQuestionnaireDialogHandlers(
  onClose: () => void,
  triggerTestId?: string | null,
) {
  return {
    onOpenChange: (open: boolean) => {
      if (!open) {
        onClose();
      }
    },
    onCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      if (typeof document !== 'undefined' && triggerTestId) {
        document.querySelector<HTMLElement>(`[data-testid="${triggerTestId}"]`)?.focus();
      }
    },
  };
}

// --- List Controller ---

export interface QuestionnaireTemplatesListControllerParams {
  templates: readonly QuestionnaireTemplate[];
  setTemplates: React.Dispatch<React.SetStateAction<QuestionnaireTemplate[]>>;
  setProjectTypeKey: (val: string) => void;
  setSearchQuery: (val: string) => void;
  showArchived: boolean;
  setShowArchived: React.Dispatch<React.SetStateAction<boolean>>;
  setEditingTemplate: (tpl: QuestionnaireTemplate | null) => void;
  setIsBuilderOpen: (val: boolean) => void;
  setPreviewTemplate: (tpl: QuestionnaireTemplate | null) => void;
  templateToArchive: QuestionnaireTemplate | null;
  setTemplateToArchive: (tpl: QuestionnaireTemplate | null) => void;
  setIsArchiving: (val: boolean) => void;
  setActionError: (msg: string | null) => void;
  setBuilderTriggerTestId: (testId: string | null) => void;
  setPreviewTriggerTestId: (testId: string | null) => void;
  archiveTriggerTestId: string | null;
  setArchiveTriggerTestId: (testId: string | null) => void;
  createAction: (
    input: CreateQuestionnaireTemplateInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  updateAction: (
    input: UpdateQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  duplicateAction: (
    input: DuplicateQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  archiveAction: (
    input: ArchiveQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<{ id: string; isActive: boolean }>>;
  router: { refresh: () => void };
}

export function createQuestionnaireTemplatesListController(
  params: QuestionnaireTemplatesListControllerParams,
) {
  const {
    templates,
    setTemplates,
    setProjectTypeKey,
    setSearchQuery,
    showArchived,
    setShowArchived,
    setEditingTemplate,
    setIsBuilderOpen,
    setPreviewTemplate,
    templateToArchive,
    setTemplateToArchive,
    setIsArchiving,
    setActionError,
    setBuilderTriggerTestId,
    setPreviewTriggerTestId,
    archiveTriggerTestId,
    setArchiveTriggerTestId,
    createAction,
    updateAction,
    duplicateAction,
    archiveAction,
    router,
  } = params;

  const findBySlug = (slug: string | null): QuestionnaireTemplate | undefined =>
    slug ? templates.find((tpl) => tpl.slug === slug) : undefined;

  const handleProjectTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setProjectTypeKey(e.target.value);
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  const handleToggleArchived = () => {
    setShowArchived(!showArchived);
  };

  const handleNewTemplateClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    setBuilderTriggerTestId(e.currentTarget.getAttribute('data-testid'));
    setActionError(null);
    setEditingTemplate(null);
    setIsBuilderOpen(true);
  };

  const handleEditRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const target = findBySlug(e.currentTarget.getAttribute('data-slug'));
    if (!target) return;
    setBuilderTriggerTestId(e.currentTarget.getAttribute('data-testid'));
    setActionError(null);
    setEditingTemplate(target);
    setIsBuilderOpen(true);
  };

  const handlePreviewRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const target = findBySlug(e.currentTarget.getAttribute('data-slug'));
    if (!target) return;
    setPreviewTriggerTestId(e.currentTarget.getAttribute('data-testid'));
    setPreviewTemplate(target);
  };

  const handleDuplicateRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const target = findBySlug(e.currentTarget.getAttribute('data-slug'));
    if (!target) return;
    setBuilderTriggerTestId(e.currentTarget.getAttribute('data-testid'));
    setActionError(null);
    void (async () => {
      const res = await duplicateAction({ id: target.id });
      if (res.success) {
        setTemplates((prev) => [res.data, ...prev]);
        setEditingTemplate(res.data);
        setIsBuilderOpen(true);
        router.refresh();
      } else {
        setActionError(res.error);
      }
    })();
  };

  const handleArchiveRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const target = findBySlug(e.currentTarget.getAttribute('data-slug'));
    if (!target) return;
    setArchiveTriggerTestId(e.currentTarget.getAttribute('data-testid'));
    setActionError(null);
    setTemplateToArchive(target);
  };

  const handleRestoreRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const target = findBySlug(e.currentTarget.getAttribute('data-slug'));
    if (!target) return;
    setActionError(null);
    void (async () => {
      const res = await archiveAction({ id: target.id, isActive: true });
      if (res.success) {
        setTemplates((prev) =>
          prev.map((item) => (item.id === target.id ? { ...item, isActive: true } : item)),
        );
        router.refresh();
      } else {
        setActionError(res.error);
      }
    })();
  };

  const handleCloseBuilder = () => {
    setIsBuilderOpen(false);
    setEditingTemplate(null);
  };

  const handleClosePreview = () => {
    setPreviewTemplate(null);
  };

  const handleCloseArchiveDialog = () => {
    setTemplateToArchive(null);
  };

  const handleArchiveDialogOpenChange = (open: boolean) => {
    if (!open) {
      setTemplateToArchive(null);
    }
  };

  const handleArchiveDialogCloseAutoFocus = (e: Event) => {
    e.preventDefault();
    if (typeof document !== 'undefined' && archiveTriggerTestId) {
      document.querySelector<HTMLElement>(`[data-testid="${archiveTriggerTestId}"]`)?.focus();
    }
  };

  const handleConfirmArchiveClick = () => {
    if (!templateToArchive) return;
    setIsArchiving(true);
    void (async () => {
      try {
        const res = await archiveAction({ id: templateToArchive.id, isActive: false });
        if (res.success) {
          setTemplates((prev) =>
            prev.map((item) =>
              item.id === templateToArchive.id ? { ...item, isActive: false } : item,
            ),
          );
          setTemplateToArchive(null);
          router.refresh();
        } else {
          setActionError(res.error);
        }
      } finally {
        setIsArchiving(false);
      }
    })();
  };

  const handleSaveTemplate = async (
    payload: QuestionnaireTemplateFormData,
  ): Promise<{ ok: boolean; code?: string; error?: string; fields?: string[] }> => {
    const cleanSchema = sanitizeSchemaForPersistence(payload.schemaJson);
    const projectType = payload.projectTypeKey
      ? (payload.projectTypeKey as QuestionnaireProjectTypeKey)
      : null;

    if (payload.id) {
      const res = await updateAction({
        id: payload.id,
        name: payload.name.trim(),
        slug: payload.slug.trim(),
        projectTypeKey: projectType,
        titleEn: payload.titleEn.trim(),
        titleDe: payload.titleDe.trim(),
        descriptionEn: payload.descriptionEn.trim() || null,
        descriptionDe: payload.descriptionDe.trim() || null,
        schemaJson: cleanSchema,
      });
      if (res.success) {
        setTemplates((prev) => prev.map((item) => (item.id === res.data.id ? res.data : item)));
        router.refresh();
        return { ok: true };
      }
      return { ok: false, code: res.code, error: res.error, fields: res.fields };
    }

    const res = await createAction({
      name: payload.name.trim(),
      slug: payload.slug.trim(),
      projectTypeKey: projectType,
      titleEn: payload.titleEn.trim(),
      titleDe: payload.titleDe.trim(),
      descriptionEn: payload.descriptionEn.trim() || null,
      descriptionDe: payload.descriptionDe.trim() || null,
      schemaJson: cleanSchema,
      isSystem: false,
      isActive: true,
    });
    if (res.success) {
      setTemplates((prev) => [res.data, ...prev]);
      router.refresh();
      return { ok: true };
    }
    return { ok: false, code: res.code, error: res.error, fields: res.fields };
  };

  return {
    handleProjectTypeChange,
    handleSearchChange,
    handleToggleArchived,
    handleNewTemplateClick,
    handleEditRowClick,
    handlePreviewRowClick,
    handleDuplicateRowClick,
    handleArchiveRowClick,
    handleRestoreRowClick,
    handleCloseBuilder,
    handleClosePreview,
    handleCloseArchiveDialog,
    handleArchiveDialogOpenChange,
    handleArchiveDialogCloseAutoFocus,
    handleConfirmArchiveClick,
    handleSaveTemplate,
  };
}

// --- Builder Modal Controller ---

export interface QuestionnaireBuilderControllerParams {
  formData: QuestionnaireTemplateFormData;
  setFormData: React.Dispatch<React.SetStateAction<QuestionnaireTemplateFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<QuestionnaireTemplateFormErrors>>;
  setServerError: (msg: string | null) => void;
  setIsSubmitting: (val: boolean) => void;
  newFieldType: QuestionnaireFieldType;
  setNewFieldType: (t: QuestionnaireFieldType) => void;
  setAnnouncement: (msg: string) => void;
  onClose: () => void;
  onSave: (
    payload: QuestionnaireTemplateFormData,
  ) => Promise<{ ok: boolean; code?: string; error?: string; fields?: string[] }>;
  t: TranslationFunction;
}

function getIndexAttr(el: HTMLElement, attr = 'data-index'): number {
  const raw = el.getAttribute(attr);
  return raw !== null ? Number(raw) : -1;
}

export function createQuestionnaireBuilderController(params: QuestionnaireBuilderControllerParams) {
  const {
    formData,
    setFormData,
    setErrors,
    setServerError,
    setIsSubmitting,
    newFieldType,
    setNewFieldType,
    setAnnouncement,
    onClose,
    onSave,
    t,
  } = params;

  const updateFields = (updater: (fields: QuestionnaireField[]) => QuestionnaireField[]) => {
    setFormData((prev) => ({
      ...prev,
      schemaJson: {
        ...prev.schemaJson,
        fields: updater(prev.schemaJson.fields),
      },
    }));
  };

  const clearErrorKey = (key: string) => {
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const copy = new Map(Object.entries(prev));
      copy.delete(key);
      return Object.fromEntries(copy);
    });
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setFormData((prev) => {
      const next = { ...prev, name: val };
      if (!prev.id && (prev.slug === '' || prev.slug === deriveTemplateSlug(prev.name))) {
        next.slug = deriveTemplateSlug(val);
      }
      return next;
    });
    clearErrorKey('name');
  };

  const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, slug: e.target.value }));
    clearErrorKey('slug');
  };

  const handleProjectTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setFormData((prev) => ({ ...prev, projectTypeKey: e.target.value }));
  };

  const handleTitleEnChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, titleEn: e.target.value }));
    clearErrorKey('titleEn');
  };

  const handleTitleDeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, titleDe: e.target.value }));
    clearErrorKey('titleDe');
  };

  const handleDescriptionEnChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setFormData((prev) => ({ ...prev, descriptionEn: e.target.value }));
    clearErrorKey('descriptionEn');
  };

  const handleDescriptionDeChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setFormData((prev) => ({ ...prev, descriptionDe: e.target.value }));
    clearErrorKey('descriptionDe');
  };

  const handleNewFieldTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setNewFieldType(e.target.value as QuestionnaireFieldType);
  };

  const handleAddField = () => {
    const created = createDefaultField(newFieldType, formData.schemaJson.fields);
    updateFields((fields) => insertArrayItem(fields, created));
    clearErrorKey('fields');
    setAnnouncement(
      t('builder.announcements.fieldAdded', {
        type: t(getFieldTypeLabelKey(newFieldType)),
      }),
    );
  };

  const handleMoveFieldUp = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx <= 0) return;
    updateFields((fields) => moveArrayItem(fields, idx, idx - 1));
    setAnnouncement(
      t('builder.announcements.fieldMoved', {
        position: idx,
      }),
    );
  };

  const handleMoveFieldDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0 || idx >= formData.schemaJson.fields.length - 1) return;
    updateFields((fields) => moveArrayItem(fields, idx, idx + 1));
    setAnnouncement(
      t('builder.announcements.fieldMoved', {
        position: idx + 2,
      }),
    );
  };

  const handleRemoveField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0) return;
    updateFields((fields) => removeArrayItem(fields, idx));
    setAnnouncement(t('builder.announcements.fieldRemoved'));
  };

  const handleFieldTextChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const val = e.currentTarget.value;

    updateFields((fields) =>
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
        if (
          (field.type === 'short_text' || field.type === 'long_text') &&
          (prop === 'placeholder_en' || prop === 'placeholder_de')
        ) {
          return prop === 'placeholder_en'
            ? { ...field, placeholder_en: val }
            : { ...field, placeholder_de: val };
        }
        if (field.type === 'date' && (prop === 'minDate' || prop === 'maxDate')) {
          return prop === 'minDate'
            ? { ...field, minDate: val || undefined }
            : { ...field, maxDate: val || undefined };
        }
        return field;
      }),
    );
    clearErrorKey(`field.${String(idx)}.${prop}`);
    if (prop === 'maxDate') clearErrorKey(`field.${String(idx)}.minDate`);
  };

  const handleFieldNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const raw = e.target.value.trim();
    const parsedNum = raw === '' ? undefined : Number.parseInt(raw, 10);

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (
          (field.type === 'short_text' || field.type === 'long_text') &&
          prop === 'maxLength' &&
          parsedNum !== undefined &&
          !Number.isNaN(parsedNum)
        ) {
          return { ...field, maxLength: parsedNum };
        }
        if (field.type === 'multi_choice') {
          const safeNum =
            parsedNum === undefined || Number.isNaN(parsedNum) ? undefined : parsedNum;
          if (prop === 'minSelections') {
            return {
              ...field,
              minSelections: safeNum,
            };
          }
          if (prop === 'maxSelections') {
            return {
              ...field,
              maxSelections: safeNum,
            };
          }
        }
        if (field.type === 'time' && prop === 'stepMinutes') {
          const safeNum =
            parsedNum === undefined || Number.isNaN(parsedNum) ? undefined : parsedNum;
          return {
            ...field,
            stepMinutes: safeNum,
          };
        }
        if (
          field.type === 'repeatable_group' &&
          parsedNum !== undefined &&
          !Number.isNaN(parsedNum)
        ) {
          if (prop === 'minItems') return { ...field, minItems: parsedNum };
          if (prop === 'maxItems') return { ...field, maxItems: parsedNum };
        }
        if (field.type === 'file_upload' && parsedNum !== undefined && !Number.isNaN(parsedNum)) {
          if (prop === 'maxFiles') return { ...field, maxFiles: parsedNum };
          if (prop === 'maxFileSizeMb') return { ...field, maxFileSizeMb: parsedNum };
        }
        return field;
      }),
    );
    clearErrorKey(`field.${String(idx)}.${prop}`);
    if (prop === 'maxDate') clearErrorKey(`field.${String(idx)}.minDate`);
  };

  const handleFieldCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || !prop) return;
    const checked = e.target.checked;

    updateFields((fields) =>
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
    );
  };

  const handleMimeCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const mime = e.currentTarget.getAttribute('data-mime') as QuestionnaireUploadMimeType | null;
    if (idx < 0 || !mime) return;
    const checked = e.target.checked;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'file_upload') return field;
        const next = checked
          ? Array.from(new Set([...field.allowedMimeTypes, mime]))
          : field.allowedMimeTypes.filter((m) => m !== mime);
        return { ...field, allowedMimeTypes: next };
      }),
    );
    clearErrorKey(`field.${String(idx)}.allowedMimeTypes`);
  };

  const handlePresetKindChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const presetKind = e.target.value as RepeatableGroupPresetKind;
    if (idx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        return {
          ...field,
          presetKind,
          subFields: getPresetSubFields(presetKind),
        };
      }),
    );
    clearErrorKey(`field.${String(idx)}.subFields`);
  };

  const handleAddSubField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subType =
      (e.currentTarget.getAttribute('data-sub-type') as RepeatableSubFieldType | null) ??
      'short_text';
    if (idx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        const created = createDefaultSubField(subType, field.subFields);
        return { ...field, subFields: insertArrayItem(field.subFields, created) };
      }),
    );
  };

  const handleMoveSubFieldUp = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx <= 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        return { ...field, subFields: moveArrayItem(field.subFields, subIdx, subIdx - 1) };
      }),
    );
  };

  const handleMoveSubFieldDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group' || subIdx >= field.subFields.length - 1) return field;
        return { ...field, subFields: moveArrayItem(field.subFields, subIdx, subIdx + 1) };
      }),
    );
  };

  const handleRemoveSubField = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        return { ...field, subFields: removeArrayItem(field.subFields, subIdx) };
      }),
    );
  };

  const handleSubFieldTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || subIdx < 0 || !prop) return;
    const val = e.target.value;

    updateFields((fields) =>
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
    );
    clearErrorKey(`field.${String(idx)}.sub.${String(subIdx)}.${prop}`);
  };

  const handleSubFieldTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx < 0) return;
    const nextType = e.target.value as RepeatableSubFieldType;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        return {
          ...field,
          subFields: updateArrayItem(field.subFields, subIdx, (sub) => {
            const replacement = createDefaultSubField(nextType, []);
            return {
              ...replacement,
              id: sub.id,
              label_en: sub.label_en,
              label_de: sub.label_de,
              required: sub.required,
            };
          }),
        };
      }),
    );
  };

  const handleSubFieldRequiredChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const subIdx = getIndexAttr(e.currentTarget, 'data-sub-index');
    if (idx < 0 || subIdx < 0) return;
    const checked = e.target.checked;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'repeatable_group') return field;
        return {
          ...field,
          subFields: updateArrayItem(field.subFields, subIdx, (sub) => ({
            ...sub,
            required: checked,
          })),
        };
      }),
    );
  };

  const handleAddOption = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    if (idx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'single_choice' && field.type !== 'multi_choice') return field;
        return {
          ...field,
          options: insertArrayItem(field.options, createDefaultOption(field.options)),
        };
      }),
    );
    clearErrorKey(`field.${String(idx)}.options`);
  };

  const handleRemoveOption = (e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const optIdx = getIndexAttr(e.currentTarget, 'data-opt-index');
    if (idx < 0 || optIdx < 0) return;

    updateFields((fields) =>
      updateArrayItem(fields, idx, (field) => {
        if (field.type !== 'single_choice' && field.type !== 'multi_choice') return field;
        return { ...field, options: removeArrayItem(field.options, optIdx) };
      }),
    );
  };

  const handleOptionTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = getIndexAttr(e.currentTarget);
    const optIdx = getIndexAttr(e.currentTarget, 'data-opt-index');
    const prop = e.currentTarget.getAttribute('data-prop');
    if (idx < 0 || optIdx < 0 || !prop) return;
    const val = e.target.value;

    updateFields((fields) =>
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
    );
    clearErrorKey(`field.${String(idx)}.opt.${String(optIdx)}.${prop}`);
  };

  const handleSubmit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    setServerError(null);
    const container =
      (e.currentTarget as HTMLElement | null) ??
      (typeof document !== 'undefined' ? document : null);
    const validationErrors = validateQuestionnaireTemplateForm(formData, t);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      if (container) {
        setTimeout(() => {
          const firstInvalid = container.querySelector<HTMLElement>(
            '[aria-invalid="true"], [role="alert"]',
          );
          if (firstInvalid) {
            if (typeof firstInvalid.focus === 'function') {
              firstInvalid.focus();
            }
            if (typeof firstInvalid.scrollIntoView === 'function') {
              firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }
        }, 0);
      }
      return;
    }

    setErrors({});
    setIsSubmitting(true);
    void (async () => {
      try {
        const result = await onSave(formData);
        if (result.ok) {
          onClose();
        } else {
          const localizedMsg =
            result.code === 'SLUG_TAKEN'
              ? t('builder.errors.slugTaken')
              : (result.error ?? t('builder.errors.saveFailed'));
          setServerError(localizedMsg);
          if (result.fields?.includes('slug') || result.code === 'SLUG_TAKEN') {
            setErrors({ slug: localizedMsg });
          }
        }
      } finally {
        setIsSubmitting(false);
      }
    })();
  };

  return {
    handleNameChange,
    handleSlugChange,
    handleProjectTypeChange,
    handleTitleEnChange,
    handleTitleDeChange,
    handleDescriptionEnChange,
    handleDescriptionDeChange,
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
    handleAddSubField,
    handleMoveSubFieldUp,
    handleMoveSubFieldDown,
    handleRemoveSubField,
    handleSubFieldTextChange,
    handleSubFieldTypeChange,
    handleSubFieldRequiredChange,
    handleAddOption,
    handleRemoveOption,
    handleOptionTextChange,
    handleSubmit,
  };
}

// --- Preview Modal Controller ---

export interface QuestionnairePreviewControllerParams {
  previewLocale: PreviewLocale;
  setPreviewLocale: (locale: PreviewLocale) => void;
  setPreviewRows: React.Dispatch<
    React.SetStateAction<Record<string, readonly Record<string, string>[]>>
  >;
}

export function createQuestionnairePreviewController(params: QuestionnairePreviewControllerParams) {
  const { setPreviewLocale, setPreviewRows } = params;

  const handleSelectEn = () => {
    setPreviewLocale('en');
  };

  const handleSelectDe = () => {
    setPreviewLocale('de');
  };

  const handleLocaleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const current = e.currentTarget.getAttribute('data-locale') as PreviewLocale | null;
    if (!current) return;
    let next: PreviewLocale | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      next = current === 'en' ? 'de' : 'en';
    } else if (e.key === 'Home') {
      next = 'en';
    } else if (e.key === 'End') {
      next = 'de';
    }
    if (next) {
      e.preventDefault();
      setPreviewLocale(next);
      if (typeof document !== 'undefined') {
        document.getElementById(`preview-locale-tab-${next}`)?.focus();
      }
    }
  };

  const handleAddPreviewRow = (e: React.MouseEvent<HTMLButtonElement>) => {
    const fieldId = e.currentTarget.getAttribute('data-field-id');
    const maxItems = Number(e.currentTarget.getAttribute('data-max-items') ?? '20');
    if (!fieldId || FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(fieldId)) return;

    setPreviewRows((prev) => {
      const map = new Map(Object.entries(prev));
      const existing = map.get(fieldId) ?? [{}];
      if (existing.length >= maxItems) return prev;
      map.set(fieldId, [...existing, {}]);
      return Object.fromEntries(map);
    });
  };

  const handleRemovePreviewRow = (e: React.MouseEvent<HTMLButtonElement>) => {
    const fieldId = e.currentTarget.getAttribute('data-field-id');
    const rowIdx = Number(e.currentTarget.getAttribute('data-row-index') ?? '-1');
    const minItems = Number(e.currentTarget.getAttribute('data-min-items') ?? '0');
    if (!fieldId || rowIdx < 0 || FORBIDDEN_QUESTIONNAIRE_KEY_SET.has(fieldId)) return;

    setPreviewRows((prev) => {
      const map = new Map(Object.entries(prev));
      const existing = map.get(fieldId) ?? [{}];
      if (existing.length <= Math.max(1, minItems)) return prev;
      map.set(
        fieldId,
        existing.filter((_, i) => i !== rowIdx),
      );
      return Object.fromEntries(map);
    });
  };

  return {
    handleSelectEn,
    handleSelectDe,
    handleLocaleTabKeyDown,
    handleAddPreviewRow,
    handleRemovePreviewRow,
  };
}
