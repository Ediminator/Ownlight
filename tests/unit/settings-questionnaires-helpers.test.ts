import { describe, it, expect, vi } from 'vitest';
import type * as React from 'react';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import {
  deriveTemplateSlug,
  filterQuestionnaireTemplates,
  getPresetSubFields,
  createDefaultField,
  createDefaultSubField,
  createDefaultOption,
  moveArrayItem,
  insertArrayItem,
  removeArrayItem,
  updateArrayItem,
  initialQuestionnaireTemplateFormData,
  validateQuestionnaireTemplateForm,
  sanitizeSchemaForPersistence,
  getQuestionnaireProjectTypeLabelKey,
  getFieldTypeLabelKey,
  formatAllowedMimeLabels,
  createQuestionnaireDialogHandlers,
  createQuestionnaireTemplatesListController,
  createQuestionnaireBuilderController,
  createQuestionnairePreviewController,
  type QuestionnaireTemplateFormData,
} from '@/components/settings/questionnaires-helpers';

const sampleTemplates: QuestionnaireTemplate[] = [
  {
    id: '01920000-0000-7000-8000-000000000401',
    name: 'Wedding Day Timeline',
    slug: 'wedding-day-timeline',
    projectTypeKey: 'wedding',
    titleEn: 'Wedding Day Timeline & Logistics',
    titleDe: 'Tagesablauf & Organisation der Hochzeit',
    descriptionEn: 'Share your ceremony schedule.',
    descriptionDe: 'Teilt euren Zeitplan.',
    schemaJson: {
      version: 1,
      fields: [
        {
          id: 'couple_names',
          type: 'short_text',
          label_en: 'Couple Names',
          label_de: 'Namen des Paares',
          required: true,
          maxLength: 150,
        },
      ],
    },
    version: 2,
    isSystem: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000402',
    name: 'Old Portrait Intake',
    slug: 'old-portrait-intake',
    projectTypeKey: 'portrait',
    titleEn: 'Portrait Intake',
    titleDe: 'Porträt-Fragebogen',
    descriptionEn: null,
    descriptionDe: null,
    schemaJson: {
      version: 1,
      fields: [
        {
          id: 'notes',
          type: 'long_text',
          label_en: 'Notes',
          label_de: 'Hinweise',
          required: false,
          maxLength: 2000,
        },
      ],
    },
    version: 1,
    isSystem: false,
    isActive: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
];

function makeButtonEvent(
  attrs: Record<string, string>,
  focusSpy: () => void = vi.fn(),
): React.MouseEvent<HTMLButtonElement> {
  const attrMap = new Map(Object.entries(attrs));
  return {
    currentTarget: {
      getAttribute: (name: string) => attrMap.get(name) ?? null,
      focus: focusSpy,
    },
  } as unknown as React.MouseEvent<HTMLButtonElement>;
}

function makeChangeEvent<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  value: string,
  attrs: Record<string, string> = {},
  checked = false,
): React.ChangeEvent<T> {
  const attrMap = new Map(Object.entries(attrs));
  return {
    target: { value, checked },
    currentTarget: {
      value,
      checked,
      getAttribute: (name: string) => attrMap.get(name) ?? null,
    },
  } as unknown as React.ChangeEvent<T>;
}

describe('TASK-0082: Questionnaire Templates Helpers Unit Tests', () => {
  it('AC-2 (I1-V03): derives normalized kebab-case slugs without unused field ID helper', () => {
    expect(deriveTemplateSlug('Bräutigam & Braut Ablauf!')).toBe('brautigam-braut-ablauf');
    expect(deriveTemplateSlug('  ---Hello   World--- ')).toBe('hello-world');
  });

  it('AC-1, AC-3: filters templates by active/archived status, project_type_key, and search query', () => {
    const activeOnly = filterQuestionnaireTemplates(sampleTemplates, { showArchived: false });
    expect(activeOnly.map((t) => t.slug)).toEqual(['wedding-day-timeline']);

    const archivedOnly = filterQuestionnaireTemplates(sampleTemplates, { showArchived: true });
    expect(archivedOnly.map((t) => t.slug)).toEqual(['old-portrait-intake']);

    const byType = filterQuestionnaireTemplates(sampleTemplates, {
      projectTypeKey: 'wedding',
      showArchived: false,
    });
    expect(byType).toHaveLength(1);
    expect(filterQuestionnaireTemplates(sampleTemplates, { projectTypeKey: 'commercial' })).toEqual(
      [],
    );

    const byQuery = filterQuestionnaireTemplates(sampleTemplates, {
      searchQuery: 'Tagesablauf',
      showArchived: false,
    });
    expect(byQuery).toHaveLength(1);

    const noMatch = filterQuestionnaireTemplates(sampleTemplates, {
      searchQuery: 'nonexistent-xyz',
      showArchived: false,
    });
    expect(noMatch).toEqual([]);
  });

  it('AC-2: builds preset sub-fields for timeline, shot_list, and custom repeatable groups', () => {
    const timelineSubs = getPresetSubFields('timeline');
    expect(timelineSubs.map((s) => s.id)).toEqual(['time', 'title', 'location', 'notes']);

    const shotListSubs = getPresetSubFields('shot_list');
    expect(shotListSubs.map((s) => s.id)).toEqual(['group_name', 'participants', 'priority']);

    const customSubs = getPresetSubFields('custom');
    expect(customSubs.length).toBeGreaterThanOrEqual(1);
    expect(customSubs[0]?.type).toBe('short_text');
  });

  it('AC-2: immutably reorders, inserts, updates, and removes fields/sub-fields/options', () => {
    const initial = ['a', 'b', 'c'];
    const moved = moveArrayItem(initial, 0, 2);
    expect(moved).toEqual(['b', 'c', 'a']);
    expect(initial).toEqual(['a', 'b', 'c']);

    expect(moveArrayItem(initial, -1, 1)).toEqual(['a', 'b', 'c']);
    expect(moveArrayItem(initial, 0, 99)).toEqual(['a', 'b', 'c']);
    expect(moveArrayItem(initial, 1, 1)).toEqual(['a', 'b', 'c']);

    expect(insertArrayItem(initial, 'x', 1)).toEqual(['a', 'x', 'b', 'c']);
    expect(insertArrayItem(initial, 'z')).toEqual(['a', 'b', 'c', 'z']);

    expect(updateArrayItem(initial, 1, (v) => v.toUpperCase())).toEqual(['a', 'B', 'c']);

    expect(removeArrayItem(initial, 1)).toEqual(['a', 'c']);
    expect(removeArrayItem(initial, -1)).toEqual(['a', 'b', 'c']);
  });

  it('AC-2: creates valid default fields across all 9 field types and unique IDs', () => {
    const types = [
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

    const built: ReturnType<typeof createDefaultField>[] = [];
    for (const fieldType of types) {
      const f = createDefaultField(fieldType, built);
      expect(f.type).toBe(fieldType);
      expect(built.some((existing) => existing.id === f.id)).toBe(false);
      built.push(f);
    }

    const sub1 = createDefaultSubField('short_text', []);
    const sub2 = createDefaultSubField('long_text', [sub1]);
    const sub3 = createDefaultSubField('time', [sub1, sub2]);
    const sub4 = createDefaultSubField('single_choice', [sub1, sub2, sub3]);
    expect(sub4.type).toBe('single_choice');
    const opt = createDefaultOption([{ value: 'option_1', label_en: '1', label_de: '1' }]);
    expect(opt.value).toBe('option_2');
  });

  it('AC-2, AC-6: validates metadata lengths, field rules, dates, choices, repeatables, and uploads', () => {
    const t = vi.fn((key: string) => `t:${key}`);

    const validForm = initialQuestionnaireTemplateFormData(sampleTemplates[0]);
    expect(validateQuestionnaireTemplateForm(validForm, t)).toEqual({});

    const longStr = 'x'.repeat(205);
    const overlongErrors = validateQuestionnaireTemplateForm(
      {
        name: longStr,
        slug: 'bad slug!',
        projectTypeKey: '',
        titleEn: longStr,
        titleDe: longStr,
        descriptionEn: 'y'.repeat(2005),
        descriptionDe: 'y'.repeat(2005),
        schemaJson: { version: 1, fields: [] },
      },
      t,
    );
    expect(overlongErrors.name).toBe('t:builder.errors.nameTooLong');
    expect(overlongErrors.slug).toBe('t:builder.errors.slugInvalid');
    expect(overlongErrors.titleEn).toBe('t:builder.errors.titleTooLong');
    expect(overlongErrors.titleDe).toBe('t:builder.errors.titleTooLong');
    expect(overlongErrors.descriptionEn).toBe('t:builder.errors.descriptionTooLong');
    expect(overlongErrors.descriptionDe).toBe('t:builder.errors.descriptionTooLong');
    expect(overlongErrors.fields).toBe('t:builder.errors.fieldsRequired');

    const complexInvalidErrors = validateQuestionnaireTemplateForm(
      {
        name: 'Valid',
        slug: 'valid-slug',
        projectTypeKey: 'wedding',
        titleEn: 'Title EN',
        titleDe: 'Titel DE',
        descriptionEn: '',
        descriptionDe: '',
        schemaJson: {
          version: 1,
          fields: [
            {
              id: 'sec_1',
              type: 'section',
              title_en: '',
              title_de: '',
            },
            {
              id: 'sec_1',
              type: 'short_text',
              label_en: '',
              label_de: '',
              required: false,
              maxLength: 100,
            },
            {
              id: 'mc_1',
              type: 'multi_choice',
              label_en: 'MC',
              label_de: 'MC',
              required: false,
              allowOther: false,
              minSelections: 3,
              maxSelections: 1,
              options: [
                { value: 'dup', label_en: 'A', label_de: 'A' },
                { value: 'dup', label_en: '', label_de: '' },
                { value: '__proto__', label_en: 'P', label_de: 'P' },
              ],
            },
            {
              id: 'sc_empty',
              type: 'single_choice',
              label_en: 'SC',
              label_de: 'SC',
              required: false,
              allowOther: false,
              options: [],
            },
            {
              id: 'date_bad',
              type: 'date',
              label_en: 'Date',
              label_de: 'Datum',
              required: false,
              minDate: '2026-02-31',
              maxDate: 'not-a-date',
            },
            {
              id: 'date_range',
              type: 'date',
              label_en: 'Date 2',
              label_de: 'Datum 2',
              required: false,
              minDate: '2026-06-10',
              maxDate: '2026-06-01',
            },
            {
              id: 'rep_bad',
              type: 'repeatable_group',
              presetKind: 'custom',
              label_en: 'Rep',
              label_de: 'Rep',
              required: false,
              minItems: 5,
              maxItems: 2,
              subFields: [
                {
                  id: '__proto__',
                  type: 'single_choice',
                  label_en: '',
                  label_de: '',
                  required: false,
                  allowOther: false,
                  options: [],
                },
                {
                  id: 's1',
                  type: 'short_text',
                  label_en: 'S1',
                  label_de: 'S1',
                  required: false,
                  maxLength: 100,
                },
                {
                  id: 's1',
                  type: 'short_text',
                  label_en: 'S2',
                  label_de: 'S2',
                  required: false,
                  maxLength: 100,
                },
              ],
            },
            {
              id: 'rep_empty',
              type: 'repeatable_group',
              presetKind: 'custom',
              label_en: 'Rep 2',
              label_de: 'Rep 2',
              required: false,
              minItems: 0,
              maxItems: 5,
              subFields: [],
            },
            {
              id: 'upload_bad',
              type: 'file_upload',
              label_en: 'Upload',
              label_de: 'Upload',
              required: false,
              allowedMimeTypes: [],
              maxFiles: 0,
              maxFileSizeMb: 99,
            },
          ] as unknown as QuestionnaireTemplate['schemaJson']['fields'],
        },
      },
      t,
    );

    expect(complexInvalidErrors['field.0.title_en']).toBe('t:builder.errors.labelEnRequired');
    expect(complexInvalidErrors['field.1.id']).toBe('t:builder.errors.fieldIdDuplicate');
    expect(complexInvalidErrors['field.2.minSelections']).toBe('t:builder.errors.minExceedsMax');
    expect(complexInvalidErrors['field.2.opt.1.value']).toBe(
      't:builder.errors.optionValueDuplicate',
    );
    expect(complexInvalidErrors['field.2.opt.2.value']).toBe('t:builder.errors.optionValueInvalid');
    expect(complexInvalidErrors['field.3.options']).toBe('t:builder.errors.optionsRequired');
    expect(complexInvalidErrors['field.4.minDate']).toBe('t:builder.errors.dateInvalid');
    expect(complexInvalidErrors['field.4.maxDate']).toBe('t:builder.errors.dateInvalid');
    expect(complexInvalidErrors['field.5.minDate']).toBe('t:builder.errors.dateRangeInvalid');
    expect(complexInvalidErrors['field.6.minItems']).toBe('t:builder.errors.minExceedsMax');
    expect(complexInvalidErrors['field.6.sub.0.id']).toBe('t:builder.errors.fieldIdInvalid');
    expect(complexInvalidErrors['field.6.sub.2.id']).toBe('t:builder.errors.fieldIdDuplicate');
    expect(complexInvalidErrors['field.7.subFields']).toBe('t:builder.errors.subFieldsRequired');
    expect(complexInvalidErrors['field.8.allowedMimeTypes']).toBe('t:builder.errors.mimeRequired');
    expect(complexInvalidErrors['field.8.maxFiles']).toBe('t:builder.errors.fileLimitsInvalid');
    expect(complexInvalidErrors['field.8.maxFileSizeMb']).toBe(
      't:builder.errors.fileLimitsInvalid',
    );
  });

  it('AC-2: sanitizeSchemaForPersistence cleans empty optional strings across all 9 field types', () => {
    const dirty = {
      version: 1,
      fields: [
        {
          id: ' s1 ',
          type: 'section' as const,
          title_en: ' Sec ',
          title_de: ' Abs ',
          description_en: '   ',
          description_de: ' Desc ',
        },
        {
          id: 'st',
          type: 'short_text' as const,
          label_en: ' ST ',
          label_de: ' KT ',
          help_en: ' ',
          help_de: ' Hilfe ',
          placeholder_en: ' p ',
          placeholder_de: '',
          required: true,
          maxLength: 100,
        },
        {
          id: 'lt',
          type: 'long_text' as const,
          label_en: ' LT ',
          label_de: ' LT ',
          placeholder_en: '',
          placeholder_de: ' p_de ',
          required: false,
          maxLength: 1000,
        },
        {
          id: 'sc',
          type: 'single_choice' as const,
          label_en: ' SC ',
          label_de: ' EA ',
          required: false,
          allowOther: true,
          options: [{ value: ' a ', label_en: ' A ', label_de: ' A ' }],
        },
        {
          id: 'mc',
          type: 'multi_choice' as const,
          label_en: ' MC ',
          label_de: ' MA ',
          required: false,
          allowOther: false,
          minSelections: 1,
          maxSelections: 2,
          options: [{ value: ' b ', label_en: ' B ', label_de: ' B ' }],
        },
        {
          id: 'dt',
          type: 'date' as const,
          label_en: ' Date ',
          label_de: ' Datum ',
          required: false,
          minDate: '2026-01-01',
          maxDate: ' ',
        },
        {
          id: 'tm',
          type: 'time' as const,
          label_en: ' Time ',
          label_de: ' Zeit ',
          required: false,
          stepMinutes: 15,
        },
        {
          id: 'rg',
          type: 'repeatable_group' as const,
          presetKind: 'custom' as const,
          label_en: ' RG ',
          label_de: ' WG ',
          required: true,
          minItems: 1,
          maxItems: 10,
          subFields: [
            {
              id: 'sub1',
              type: 'short_text' as const,
              label_en: ' S1 ',
              label_de: ' S1 ',
              placeholder_en: ' ',
              required: true,
              maxLength: 50,
            },
            {
              id: 'sub2',
              type: 'long_text' as const,
              label_en: ' S2 ',
              label_de: ' S2 ',
              placeholder_de: ' p ',
              required: false,
              maxLength: 200,
            },
            {
              id: 'sub3',
              type: 'time' as const,
              label_en: ' S3 ',
              label_de: ' S3 ',
              stepMinutes: 10,
              required: false,
            },
            {
              id: 'sub4',
              type: 'single_choice' as const,
              label_en: ' S4 ',
              label_de: ' S4 ',
              required: false,
              allowOther: false,
              options: [{ value: ' x ', label_en: ' X ', label_de: ' X ' }],
            },
          ],
        },
        {
          id: 'fu',
          type: 'file_upload' as const,
          label_en: ' FU ',
          label_de: ' DU ',
          required: false,
          allowedMimeTypes: ['image/jpeg' as const],
          maxFiles: 2,
          maxFileSizeMb: 5,
        },
      ],
    };

    const cleaned = sanitizeSchemaForPersistence(dirty);
    expect(cleaned.fields[0]).not.toHaveProperty('description_en');
    expect(cleaned.fields[0]).toHaveProperty('description_de', 'Desc');
    expect(cleaned.fields[5]).toHaveProperty('minDate', '2026-01-01');
    expect(cleaned.fields[5]).not.toHaveProperty('maxDate');
  });

  it('AC-1, AC-3: createQuestionnaireTemplatesListController handles filter, open, duplicate, archive, restore, and save', async () => {
    const firstTemplate = sampleTemplates[0];
    if (!firstTemplate) throw new Error('Missing sample template');

    let templatesState = [...sampleTemplates];
    const setTemplates = vi.fn<React.Dispatch<React.SetStateAction<QuestionnaireTemplate[]>>>(
      (updater) => {
        templatesState = typeof updater === 'function' ? updater(templatesState) : updater;
      },
    );
    const setProjectTypeKey = vi.fn();
    const setSearchQuery = vi.fn();
    const setShowArchived = vi.fn();
    const setEditingTemplate = vi.fn();
    const setIsBuilderOpen = vi.fn();
    const setPreviewTemplate = vi.fn();
    const setTemplateToArchive = vi.fn();
    const setIsArchiving = vi.fn();
    const setActionError = vi.fn();
    const setBuilderTriggerTestId = vi.fn();
    const setPreviewTriggerTestId = vi.fn();
    const setArchiveTriggerTestId = vi.fn();

    const createAction = vi.fn().mockResolvedValue({ success: true, data: firstTemplate });
    const updateAction = vi.fn().mockResolvedValue({ success: true, data: firstTemplate });
    const duplicateAction = vi.fn().mockResolvedValue({
      success: true,
      data: { ...firstTemplate, id: 'copy-id', slug: 'wedding-day-timeline-copy' },
    });
    const archiveAction = vi
      .fn()
      .mockResolvedValue({ success: true, data: { id: firstTemplate.id, isActive: false } });
    const router = { refresh: vi.fn() };

    const ctrl = createQuestionnaireTemplatesListController({
      templates: sampleTemplates,
      setTemplates,
      setProjectTypeKey,
      setSearchQuery,
      showArchived: false,
      setShowArchived,
      setEditingTemplate,
      setIsBuilderOpen,
      setPreviewTemplate,
      templateToArchive: firstTemplate,
      setTemplateToArchive,
      setIsArchiving,
      setActionError,
      setBuilderTriggerTestId,
      setPreviewTriggerTestId,
      archiveTriggerTestId: 'archive-qt-wedding-day-timeline',
      setArchiveTriggerTestId,
      createAction,
      updateAction,
      duplicateAction,
      archiveAction,
      router,
    });

    ctrl.handleProjectTypeChange(makeChangeEvent<HTMLSelectElement>('wedding'));
    expect(setProjectTypeKey).toHaveBeenCalledWith('wedding');
    ctrl.handleSearchChange(makeChangeEvent<HTMLInputElement>('timeline'));
    expect(setSearchQuery).toHaveBeenCalledWith('timeline');
    ctrl.handleToggleArchived();
    expect(setShowArchived).toHaveBeenCalledWith(true);

    ctrl.handleNewTemplateClick(makeButtonEvent({ 'data-testid': 'create-btn' }));
    expect(setBuilderTriggerTestId).toHaveBeenCalledWith('create-btn');
    expect(setEditingTemplate).toHaveBeenCalledWith(null);
    expect(setIsBuilderOpen).toHaveBeenCalledWith(true);

    ctrl.handleEditRowClick(makeButtonEvent({ 'data-slug': 'wedding-day-timeline' }));
    expect(setEditingTemplate).toHaveBeenCalledWith(firstTemplate);

    ctrl.handlePreviewRowClick(makeButtonEvent({ 'data-slug': 'wedding-day-timeline' }));
    expect(setPreviewTemplate).toHaveBeenCalledWith(firstTemplate);

    ctrl.handleDuplicateRowClick(makeButtonEvent({ 'data-slug': 'wedding-day-timeline' }));
    await vi.waitFor(() => {
      expect(duplicateAction).toHaveBeenCalled();
    });

    ctrl.handleArchiveRowClick(
      makeButtonEvent({
        'data-slug': 'wedding-day-timeline',
        'data-testid': 'archive-qt-wedding-day-timeline',
      }),
    );
    expect(setArchiveTriggerTestId).toHaveBeenCalledWith('archive-qt-wedding-day-timeline');
    expect(setTemplateToArchive).toHaveBeenCalledWith(firstTemplate);

    ctrl.handleRestoreRowClick(makeButtonEvent({ 'data-slug': 'old-portrait-intake' }));
    await vi.waitFor(() => {
      expect(archiveAction).toHaveBeenCalledWith({
        id: '01920000-0000-7000-8000-000000000402',
        isActive: true,
      });
    });

    ctrl.handleConfirmArchiveClick();
    await vi.waitFor(() => {
      expect(archiveAction).toHaveBeenCalledWith({
        id: '01920000-0000-7000-8000-000000000401',
        isActive: false,
      });
    });

    ctrl.handleCloseBuilder();
    ctrl.handleClosePreview();
    ctrl.handleCloseArchiveDialog();
    ctrl.handleArchiveDialogOpenChange(false);
    ctrl.handleArchiveDialogCloseAutoFocus({ preventDefault: vi.fn() } as unknown as Event);

    const saveCreateOk = await ctrl.handleSaveTemplate(initialQuestionnaireTemplateFormData(null));
    expect(saveCreateOk.ok).toBe(true);
    const saveUpdateOk = await ctrl.handleSaveTemplate(
      initialQuestionnaireTemplateFormData(firstTemplate),
    );
    expect(saveUpdateOk.ok).toBe(true);

    updateAction.mockResolvedValueOnce({
      success: false,
      code: 'SLUG_TAKEN',
      error: 'Slug taken',
      fields: ['slug'],
    });
    const saveUpdateFail = await ctrl.handleSaveTemplate(
      initialQuestionnaireTemplateFormData(firstTemplate),
    );
    expect(saveUpdateFail.ok).toBe(false);

    createAction.mockResolvedValueOnce({
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'Bad',
      fields: ['name'],
    });
    const saveCreateFail = await ctrl.handleSaveTemplate(
      initialQuestionnaireTemplateFormData(null),
    );
    expect(saveCreateFail.ok).toBe(false);

    // Negative action error branches on duplicate, archive, restore
    duplicateAction.mockResolvedValueOnce({
      success: false,
      code: 'NOT_FOUND',
      error: 'Not found',
    });
    ctrl.handleDuplicateRowClick(makeButtonEvent({ 'data-slug': 'wedding-day-timeline' }));
    await vi.waitFor(() => {
      expect(setActionError).toHaveBeenCalledWith('Not found');
    });

    archiveAction.mockResolvedValueOnce({ success: false, code: 'FORBIDDEN', error: 'Forbidden' });
    ctrl.handleRestoreRowClick(makeButtonEvent({ 'data-slug': 'old-portrait-intake' }));
    await vi.waitFor(() => {
      expect(setActionError).toHaveBeenCalledWith('Forbidden');
    });

    archiveAction.mockResolvedValueOnce({ success: false, code: 'INTERNAL_ERROR', error: 'Err' });
    ctrl.handleConfirmArchiveClick();
    await vi.waitFor(() => {
      expect(setActionError).toHaveBeenCalledWith('Err');
    });

    // Unknown slug guards
    ctrl.handleEditRowClick(makeButtonEvent({ 'data-slug': 'unknown-slug' }));
    ctrl.handlePreviewRowClick(makeButtonEvent({ 'data-slug': 'unknown-slug' }));
    ctrl.handleDuplicateRowClick(makeButtonEvent({ 'data-slug': 'unknown-slug' }));
    ctrl.handleArchiveRowClick(makeButtonEvent({ 'data-slug': 'unknown-slug' }));
    ctrl.handleRestoreRowClick(makeButtonEvent({ 'data-slug': 'unknown-slug' }));
  });

  it('AC-2: createQuestionnaireBuilderController handles metadata, field/sub-field/option edits, reorder, and submit', async () => {
    const t = (key: string) => key;
    let formData: QuestionnaireTemplateFormData = initialQuestionnaireTemplateFormData(null);
    // Add all field types so handlers can mutate them
    formData = {
      ...formData,
      schemaJson: {
        version: 1,
        fields: [
          createDefaultField('section', []),
          createDefaultField('short_text', []),
          createDefaultField('single_choice', []),
          createDefaultField('multi_choice', []),
          createDefaultField('date', []),
          createDefaultField('time', []),
          createDefaultField('repeatable_group', []),
          createDefaultField('file_upload', []),
        ],
      },
    };
    const setFormData = vi.fn<React.Dispatch<React.SetStateAction<QuestionnaireTemplateFormData>>>(
      (updater) => {
        formData = typeof updater === 'function' ? updater(formData) : updater;
      },
    );
    const setErrors = vi.fn();
    const setServerError = vi.fn();
    const setIsSubmitting = vi.fn();
    const setNewFieldType = vi.fn();
    const setAnnouncement = vi.fn();
    const onClose = vi.fn();
    const onSave = vi.fn().mockResolvedValue({ ok: true });

    const ctrl = createQuestionnaireBuilderController({
      formData,
      setFormData,
      setErrors,
      setServerError,
      setIsSubmitting,
      newFieldType: 'short_text',
      setNewFieldType,
      setAnnouncement,
      onClose,
      onSave,
      t,
    });

    ctrl.handleNameChange(makeChangeEvent<HTMLInputElement>('Studio Template'));
    expect(formData.slug).toBe('studio-template');
    ctrl.handleSlugChange(makeChangeEvent<HTMLInputElement>('custom-slug'));
    ctrl.handleProjectTypeChange(makeChangeEvent<HTMLSelectElement>('wedding'));
    ctrl.handleTitleEnChange(makeChangeEvent<HTMLInputElement>('Title EN'));
    ctrl.handleTitleDeChange(makeChangeEvent<HTMLInputElement>('Titel DE'));
    ctrl.handleDescriptionEnChange(makeChangeEvent<HTMLTextAreaElement>('Desc EN'));
    ctrl.handleDescriptionDeChange(makeChangeEvent<HTMLTextAreaElement>('Desc DE'));
    ctrl.handleNewFieldTypeChange(makeChangeEvent<HTMLSelectElement>('file_upload'));
    expect(setNewFieldType).toHaveBeenCalledWith('file_upload');

    ctrl.handleAddField();
    ctrl.handleMoveFieldDown(makeButtonEvent({ 'data-index': '0' }));
    ctrl.handleMoveFieldUp(makeButtonEvent({ 'data-index': '1' }));
    ctrl.handleRemoveField(
      makeButtonEvent({ 'data-index': String(formData.schemaJson.fields.length - 1) }),
    );

    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Updated Sec', {
        'data-index': '0',
        'data-prop': 'title_en',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Abschnitt', {
        'data-index': '0',
        'data-prop': 'title_de',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Sec Desc EN', {
        'data-index': '0',
        'data-prop': 'description_en',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Sec Desc DE', {
        'data-index': '0',
        'data-prop': 'description_de',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('sec_new', { 'data-index': '0', 'data-prop': 'id' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('st_new', { 'data-index': '1', 'data-prop': 'id' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Label EN', { 'data-index': '1', 'data-prop': 'label_en' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Label DE', { 'data-index': '1', 'data-prop': 'label_de' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Help EN', { 'data-index': '1', 'data-prop': 'help_en' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Help DE', { 'data-index': '1', 'data-prop': 'help_de' }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('PH EN', {
        'data-index': '1',
        'data-prop': 'placeholder_en',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('PH DE', {
        'data-index': '1',
        'data-prop': 'placeholder_de',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('2026-06-01', {
        'data-index': '4',
        'data-prop': 'minDate',
      }),
    );
    ctrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('2026-12-31', {
        'data-index': '4',
        'data-prop': 'maxDate',
      }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('120', { 'data-index': '1', 'data-prop': 'maxLength' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('1', { 'data-index': '3', 'data-prop': 'minSelections' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '3', 'data-prop': 'minSelections' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('2', { 'data-index': '3', 'data-prop': 'maxSelections' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '3', 'data-prop': 'maxSelections' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('15', { 'data-index': '5', 'data-prop': 'stepMinutes' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '5', 'data-prop': 'stepMinutes' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('2', { 'data-index': '6', 'data-prop': 'minItems' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('15', { 'data-index': '6', 'data-prop': 'maxItems' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('4', { 'data-index': '7', 'data-prop': 'maxFiles' }),
    );
    ctrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('8', { 'data-index': '7', 'data-prop': 'maxFileSizeMb' }),
    );
    ctrl.handleFieldCheckboxChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '1', 'data-prop': 'required' }, true),
    );
    ctrl.handleFieldCheckboxChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '2', 'data-prop': 'allowOther' }, true),
    );
    ctrl.handleMimeCheckboxChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '7', 'data-mime': 'image/webp' }, true),
    );
    ctrl.handleMimeCheckboxChange(
      makeChangeEvent<HTMLInputElement>(
        '',
        { 'data-index': '7', 'data-mime': 'image/webp' },
        false,
      ),
    );
    ctrl.handlePresetKindChange(
      makeChangeEvent<HTMLSelectElement>('shot_list', { 'data-index': '6' }),
    );
    ctrl.handleAddSubField(makeButtonEvent({ 'data-index': '6', 'data-sub-type': 'short_text' }));
    ctrl.handleMoveSubFieldDown(makeButtonEvent({ 'data-index': '6', 'data-sub-index': '0' }));
    ctrl.handleMoveSubFieldUp(makeButtonEvent({ 'data-index': '6', 'data-sub-index': '1' }));
    ctrl.handleSubFieldTextChange(
      makeChangeEvent<HTMLInputElement>('sub_id', {
        'data-index': '6',
        'data-sub-index': '0',
        'data-prop': 'id',
      }),
    );
    ctrl.handleSubFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Col', {
        'data-index': '6',
        'data-sub-index': '0',
        'data-prop': 'label_en',
      }),
    );
    ctrl.handleSubFieldTextChange(
      makeChangeEvent<HTMLInputElement>('Spalte', {
        'data-index': '6',
        'data-sub-index': '0',
        'data-prop': 'label_de',
      }),
    );
    ctrl.handleSubFieldTypeChange(
      makeChangeEvent<HTMLSelectElement>('time', { 'data-index': '6', 'data-sub-index': '0' }),
    );
    ctrl.handleSubFieldRequiredChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '6', 'data-sub-index': '0' }, true),
    );
    ctrl.handleRemoveSubField(makeButtonEvent({ 'data-index': '6', 'data-sub-index': '0' }));
    ctrl.handleAddOption(makeButtonEvent({ 'data-index': '2' }));
    ctrl.handleOptionTextChange(
      makeChangeEvent<HTMLInputElement>('opt_val', {
        'data-index': '2',
        'data-opt-index': '0',
        'data-prop': 'value',
      }),
    );
    ctrl.handleOptionTextChange(
      makeChangeEvent<HTMLInputElement>('Opt', {
        'data-index': '2',
        'data-opt-index': '0',
        'data-prop': 'label_en',
      }),
    );
    ctrl.handleOptionTextChange(
      makeChangeEvent<HTMLInputElement>('Opt DE', {
        'data-index': '2',
        'data-opt-index': '0',
        'data-prop': 'label_de',
      }),
    );
    ctrl.handleRemoveOption(makeButtonEvent({ 'data-index': '2', 'data-opt-index': '0' }));

    // Edge-case guards (out-of-bounds, NaN numbers, manual slug preserved, non-slug server error)
    const editCtrl = createQuestionnaireBuilderController({
      formData: initialQuestionnaireTemplateFormData(sampleTemplates[0]),
      setFormData,
      setErrors,
      setServerError,
      setIsSubmitting,
      newFieldType: 'short_text',
      setNewFieldType,
      setAnnouncement,
      onClose,
      onSave: vi.fn().mockResolvedValue({ ok: false, error: 'Generic fail' }),
      t,
    });
    editCtrl.handleNameChange(makeChangeEvent<HTMLInputElement>('Renamed'));
    editCtrl.handleMoveFieldUp(makeButtonEvent({ 'data-index': '0' }));
    editCtrl.handleMoveFieldDown(makeButtonEvent({ 'data-index': '0' }));
    editCtrl.handleRemoveField(makeButtonEvent({ 'data-index': '-1' }));
    editCtrl.handleFieldTextChange(
      makeChangeEvent<HTMLInputElement>('', { 'data-index': '0', 'data-prop': 'unknown' }),
    );
    editCtrl.handleFieldNumberChange(
      makeChangeEvent<HTMLInputElement>('abc', { 'data-index': '0', 'data-prop': 'maxLength' }),
    );
    editCtrl.handleSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    await vi.waitFor(() => {
      expect(setServerError).toHaveBeenCalledWith('Generic fail');
    });

    // Validation fail branch on handleSubmit (I1-U05: focuses & scrolls first invalid element)
    const focusMock = vi.fn();
    const scrollIntoViewMock = vi.fn();
    ctrl.handleSubmit({
      preventDefault: vi.fn(),
      currentTarget: {
        querySelector: () => ({ focus: focusMock, scrollIntoView: scrollIntoViewMock }),
      },
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    expect(setErrors).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(focusMock).toHaveBeenCalled();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    });

    // Submit with valid controller state
    const validCtrl = createQuestionnaireBuilderController({
      formData: initialQuestionnaireTemplateFormData(sampleTemplates[0]),
      setFormData,
      setErrors,
      setServerError,
      setIsSubmitting,
      newFieldType: 'short_text',
      setNewFieldType,
      setAnnouncement,
      onClose,
      onSave,
      t,
    });
    validCtrl.handleSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });

    // Submit with server SLUG_TAKEN failure (I1-U06: localized slugTaken message)
    onSave.mockResolvedValueOnce({
      ok: false,
      code: 'SLUG_TAKEN',
      error: 'A template with this slug already exists',
      fields: ['slug'],
    });
    validCtrl.handleSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    await vi.waitFor(() => {
      expect(setServerError).toHaveBeenCalledWith('builder.errors.slugTaken');
    });
  });

  it('AC-4: createQuestionnairePreviewController and createQuestionnaireDialogHandlers work cleanly', () => {
    const setPreviewLocale = vi.fn();
    let previewRows: Record<string, readonly Record<string, string>[]> = {
      timeline: [{}],
    };
    const setPreviewRows = vi.fn<
      React.Dispatch<React.SetStateAction<Record<string, readonly Record<string, string>[]>>>
    >((updater) => {
      previewRows = typeof updater === 'function' ? updater(previewRows) : updater;
    });

    const previewCtrl = createQuestionnairePreviewController({
      previewLocale: 'en',
      setPreviewLocale,
      setPreviewRows,
    });
    previewCtrl.handleSelectEn();
    previewCtrl.handleSelectDe();
    expect(setPreviewLocale).toHaveBeenCalledWith('de');

    previewCtrl.handleLocaleTabKeyDown({
      key: 'ArrowRight',
      preventDefault: vi.fn(),
      currentTarget: { getAttribute: () => 'en' },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(setPreviewLocale).toHaveBeenCalledWith('de');

    previewCtrl.handleLocaleTabKeyDown({
      key: 'Home',
      preventDefault: vi.fn(),
      currentTarget: { getAttribute: () => 'de' },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(setPreviewLocale).toHaveBeenCalledWith('en');

    previewCtrl.handleLocaleTabKeyDown({
      key: 'End',
      preventDefault: vi.fn(),
      currentTarget: { getAttribute: () => 'en' },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(setPreviewLocale).toHaveBeenCalledWith('de');

    previewCtrl.handleLocaleTabKeyDown({
      key: 'ArrowLeft',
      preventDefault: vi.fn(),
      currentTarget: { getAttribute: () => 'de' },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(setPreviewLocale).toHaveBeenCalledWith('en');

    previewCtrl.handleLocaleTabKeyDown({
      key: 'Enter',
      preventDefault: vi.fn(),
      currentTarget: { getAttribute: () => 'en' },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);

    previewCtrl.handleAddPreviewRow(
      makeButtonEvent({ 'data-field-id': 'timeline', 'data-max-items': '5' }),
    );
    expect(previewRows.timeline).toHaveLength(2);
    previewCtrl.handleAddPreviewRow(
      makeButtonEvent({ 'data-field-id': 'timeline', 'data-max-items': '2' }),
    );
    expect(previewRows.timeline).toHaveLength(2);
    previewCtrl.handleRemovePreviewRow(
      makeButtonEvent({
        'data-field-id': 'timeline',
        'data-row-index': '1',
        'data-min-items': '1',
      }),
    );
    expect(previewRows.timeline).toHaveLength(1);
    previewCtrl.handleRemovePreviewRow(
      makeButtonEvent({
        'data-field-id': 'timeline',
        'data-row-index': '0',
        'data-min-items': '1',
      }),
    );
    expect(previewRows.timeline).toHaveLength(1);

    const onClose = vi.fn();
    const handlers = createQuestionnaireDialogHandlers(onClose, 'trigger-btn');
    handlers.onOpenChange(false);
    expect(onClose).toHaveBeenCalled();
    handlers.onCloseAutoFocus({ preventDefault: vi.fn() } as unknown as Event);
  });

  it('AC-1, AC-4: resolves localized project type keys, field type keys, and MIME display labels', () => {
    expect(getQuestionnaireProjectTypeLabelKey('wedding')).toBe('list.projectTypes.wedding');
    expect(getQuestionnaireProjectTypeLabelKey(null)).toBe('list.projectTypeNone');
    expect(getFieldTypeLabelKey('repeatable_group')).toBe('builder.fieldTypes.repeatable_group');
    expect(formatAllowedMimeLabels(['image/jpeg', 'application/pdf'])).toBe('JPEG, PDF');
  });
});
