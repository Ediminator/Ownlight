import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function createStrictTranslator(dict: Record<string, unknown>, ns: string) {
  return (key: string, params?: Record<string, string | number>) => {
    const full = `${ns}.${key}`;
    let cur: unknown = dict;
    for (const part of full.split('.')) {
      if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) {
        throw new Error(`Missing translation key: ${full}`);
      }
      cur = Reflect.get(cur, part);
    }
    if (typeof cur !== 'string') {
      throw new Error(`Missing translation key: ${full}`);
    }
    let out = cur;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  };
}

let currentLocale: 'en' | 'de' = 'en';

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) =>
    createStrictTranslator(currentLocale === 'de' ? deMessages : enMessages, ns),
}));

vi.mock('@/server/questionnaires/public-actions', () => ({
  saveQuestionnaireDraftAction: vi.fn(),
  submitQuestionnaireAction: vi.fn(),
}));

import { questionnaireFormSchema, type QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import { PublicQuestionnaireForm } from '@/components/questionnaires/public-questionnaire-form';
import { RepeatableGroupInput } from '@/components/questionnaires/repeatable-group-input';
import { FileUploadField } from '@/components/questionnaires/file-upload-field';
import {
  AUTOSAVE_DEBOUNCE_MS,
  createFileUploadController,
  createFileUploadDomHandlers,
  createFileUploadDomHandlersFromProps,
  createPublicQuestionnaireController,
  createPublicQuestionnaireDomHandlers,
  createPublicQuestionnaireHandlersBundle,
  createPublicQuestionnaireRuntime,
  createRepeatableDomHandlers,
  createRepeatableDomHandlersFromValues,
  createRepeatableGroupController,
  syncPublicQuestionnaireRuntime,
  type PublicQuestionnaireDto,
  type PublicQuestionnaireFileDto,
} from '@/components/questionnaires/public-form-helpers';

const FULL_SCHEMA: QuestionnaireFormSchema = questionnaireFormSchema.parse({
  version: 1,
  fields: [
    {
      id: 'sec_overview',
      type: 'section',
      title_en: 'Overview',
      title_de: 'Überblick',
      description_en: 'Tell us the basics.',
      description_de: 'Eure wichtigsten Eckdaten.',
    },
    {
      id: 'couple_names',
      type: 'short_text',
      label_en: 'Couple Names',
      label_de: 'Namen des Paares',
      help_en: 'First names are great.',
      help_de: 'Vornamen genügen.',
      required: true,
      maxLength: 150,
      placeholder_en: 'Emma & Liam',
      placeholder_de: 'Emma & Liam',
    },
    {
      id: 'story_notes',
      type: 'long_text',
      label_en: 'Special Notes',
      label_de: 'Besondere Hinweise',
      required: false,
      maxLength: 1000,
    },
    {
      id: 'ceremony_style',
      type: 'single_choice',
      label_en: 'Ceremony Style',
      label_de: 'Art der Trauung',
      required: true,
      allowOther: true,
      options: [
        { value: 'civil', label_en: 'Civil', label_de: 'Standesamt' },
        { value: 'outdoor', label_en: 'Outdoor', label_de: 'Freie Trauung' },
      ],
    },
    {
      id: 'coverage_focus',
      type: 'multi_choice',
      label_en: 'Coverage Focus',
      label_de: 'Fokus der Begleitung',
      required: false,
      allowOther: true,
      options: [
        { value: 'candid', label_en: 'Candid moments', label_de: 'Ungestellte Momente' },
        { value: 'family', label_en: 'Family formals', label_de: 'Familienfotos' },
      ],
    },
    {
      id: 'sec_schedule',
      type: 'section',
      title_en: 'Timeline & Files',
      title_de: 'Zeitplan & Dateien',
    },
    {
      id: 'rehearsal_date',
      type: 'date',
      label_en: 'Rehearsal Date',
      label_de: 'Probetermin',
      required: false,
    },
    {
      id: 'sunset_time',
      type: 'time',
      label_en: 'Sunset Time',
      label_de: 'Sonnenuntergang',
      required: false,
      stepMinutes: 15,
    },
    {
      id: 'day_timeline',
      type: 'repeatable_group',
      presetKind: 'timeline',
      label_en: 'Wedding Timeline',
      label_de: 'Tagesablauf',
      required: true,
      minItems: 1,
      maxItems: 10,
      subFields: [
        { id: 'time', type: 'time', label_en: 'Start time', label_de: 'Uhrzeit', required: true },
        {
          id: 'title',
          type: 'short_text',
          label_en: 'Milestone',
          label_de: 'Programmpunkt',
          required: true,
          maxLength: 200,
        },
        {
          id: 'kind',
          type: 'single_choice',
          label_en: 'Category',
          label_de: 'Kategorie',
          required: false,
          allowOther: false,
          options: [
            { value: 'ceremony', label_en: 'Ceremony', label_de: 'Trauung' },
            { value: 'portraits', label_en: 'Portraits', label_de: 'Portraits' },
          ],
        },
        {
          id: 'notes',
          type: 'long_text',
          label_en: 'Notes',
          label_de: 'Hinweise',
          required: false,
          maxLength: 300,
        },
      ],
    },
    {
      id: 'shot_list',
      type: 'repeatable_group',
      presetKind: 'shot_list',
      label_en: 'Family Shot List',
      label_de: 'Familien-Wunschliste',
      required: false,
      minItems: 0,
      maxItems: 10,
      subFields: [
        {
          id: 'group_name',
          type: 'short_text',
          label_en: 'Group Title',
          label_de: 'Gruppenname',
          required: true,
          maxLength: 100,
        },
      ],
    },
    {
      id: 'floorplan',
      type: 'file_upload',
      label_en: 'Venue Floorplan',
      label_de: 'Raumplan',
      required: false,
      allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
      maxFiles: 3,
      maxFileSizeMb: 10,
    },
  ],
});

const SAMPLE_FILES: PublicQuestionnaireFileDto[] = [
  {
    id: '01920000-0000-7000-8000-000000000777',
    fieldId: 'floorplan',
    originalFilename: 'courtyard-map.pdf',
    mimeType: 'application/pdf',
    byteSize: 12345,
    exifStripped: false,
    createdAt: '2026-12-20T09:00:00.000Z',
  },
];

function makeQuestionnaire(
  overrides: Partial<PublicQuestionnaireDto> = {},
): PublicQuestionnaireDto {
  return {
    id: 'q-e2e-1',
    title: 'Wedding Day Questionnaire',
    description: 'Please complete at least two weeks before your wedding.',
    locale: 'en',
    status: 'in_progress',
    schemaSnapshot: FULL_SCHEMA,
    dueAt: '2027-06-01T12:00:00.000Z',
    validUntil: '2027-06-15T23:59:59.000Z',
    submittedAt: null,
    draftRevision: 2,
    draftSavedAt: '2026-12-20T10:00:00.000Z',
    draftAnswers: {
      couple_names: 'Emma & Liam',
      ceremony_style: { selected: '__other__', otherText: 'Lakeside' },
      coverage_focus: { selected: ['candid'] },
      day_timeline: [{ time: '14:00', title: 'Ceremony', kind: 'ceremony', notes: 'Garden' }],
      floorplan: ['01920000-0000-7000-8000-000000000777'],
    },
    submittedAnswers: null,
    ...overrides,
  };
}

describe('TASK-0084: PublicQuestionnaireForm, RepeatableGroupInput & FileUploadField', () => {
  beforeEach(() => {
    currentLocale = 'en';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('AC-1, AC-3, AC-6: renders PublicQuestionnaireForm across sections, all field types, Art. 9 discretion notice, and aria-live status in EN and DE', () => {
    const htmlEn = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire()}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
        studioEmail="hello@example.org"
      />,
    );

    expect(htmlEn).toContain('art9-discretion-banner');
    expect(htmlEn).toContain('aria-live="polite"');
    expect(htmlEn).toContain('save-draft-btn');
    expect(htmlEn).toContain('submit-questionnaire-btn');
    expect(htmlEn).toContain('Emma &amp; Liam');
    expect(htmlEn).toContain('Overview');
    expect(htmlEn).toContain('Timeline &amp; Files');
    expect(htmlEn).toContain('Save Draft');
    expect(htmlEn).toContain('Submit Questionnaire');

    // Render section 1 (index 1) directly via initialSectionIndex to verify timeline & upload fields
    const htmlSection2En = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire()}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
        initialSectionIndex={1}
      />,
    );
    expect(htmlSection2En).toContain('courtyard-map.pdf');
    expect(htmlSection2En).toContain(
      '/api/public/q/tok-123/files/01920000-0000-7000-8000-000000000777',
    );
    expect(htmlSection2En).toContain('repeatable-add-day_timeline');

    // German rendering check (AC-6)
    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire({ locale: 'de' })}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="de"
        studioName="Solstice Studio"
        initialSectionIndex={1}
      />,
    );
    expect(htmlDe).toContain('Entwurf speichern');
    expect(htmlDe).toContain('Fragebogen absenden');
    expect(htmlDe).toContain('Zeitplan &amp; Dateien');
    expect(htmlDe).toContain('Datenschutz');
    // I1-U02: localized German file-select trigger label
    expect(htmlDe).toContain('Datei zum Hochladen auswählen');
    // I1-U03: submit lock helper caption
    expect(htmlDe).toContain('submit-lock-hint');
    expect(htmlDe).toContain('gesperrt');

    // I1-U01: section navigation buttons wrap cleanly with max-w-full & whitespace-normal
    expect(htmlEn).toContain('submit-lock-hint');
    expect(htmlEn).toContain('max-w-full whitespace-normal');
  });

  it('AC-4: renders explicit localized CONFLICT alert banner without overwriting edits', () => {
    const html = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire()}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
        initialConflict={{ clientRevision: 2, serverRevision: 4 }}
      />,
    );
    expect(html).toContain('draft-conflict-banner');
    expect(html).toContain('role="alert"');
    expect(html).toContain('reload-latest-btn');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire({ locale: 'de' })}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="de"
        studioName="Solstice Studio"
        initialConflict={{ clientRevision: 2, serverRevision: 4 }}
      />,
    );
    expect(htmlDe).toContain('draft-conflict-banner');
  });

  it('AC-5: renders read-only confirmation summary when status is completed, disabling further edits and file mutations', () => {
    const completedQ = makeQuestionnaire({
      status: 'completed',
      submittedAt: '2026-12-20T12:00:00.000Z',
      submittedAnswers: {
        couple_names: 'Clara & Jonas',
        ceremony_style: { selected: 'civil' },
        day_timeline: [{ time: '14:00', title: 'Ceremony', kind: 'ceremony', notes: 'Garden' }],
        floorplan: ['01920000-0000-7000-8000-000000000777'],
      },
    });

    const html = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={completedQ}
        initialFiles={SAMPLE_FILES}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
      />,
    );
    expect(html).toContain('questionnaire-completed-banner');
    expect(html).toContain('questionnaire-completed-summary');
    expect(html).toContain('Clara &amp; Jonas');
    expect(html).toContain('courtyard-map.pdf');
    expect(html).not.toContain('save-draft-btn');
    expect(html).not.toContain('submit-questionnaire-btn');
    expect(html).not.toContain('file-delete-01920000-0000-7000-8000-000000000777');

    // Completed with empty answers + single-section minimal draft render
    const emptyCompletedHtml = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire({
          title: '   ',
          description: null,
          dueAt: null,
          validUntil: null,
          status: 'completed',
          submittedAt: null,
          submittedAnswers: {},
          draftAnswers: {},
        })}
        initialFiles={[]}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
      />,
    );
    expect(emptyCompletedHtml).toContain('No response provided');
    expect(emptyCompletedHtml).toContain('No files uploaded');

    const sentMinimalHtml = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={makeQuestionnaire({
          status: 'sent',
          description: null,
          dueAt: null,
          validUntil: null,
          draftSavedAt: null,
          draftAnswers: {},
          schemaSnapshot: questionnaireFormSchema.parse({
            version: 1,
            fields: [
              {
                id: 'note',
                type: 'short_text',
                label_en: 'Note',
                label_de: 'Notiz',
                required: false,
                maxLength: 100,
              },
            ],
          }),
        })}
        initialFiles={[]}
        token="tok-123"
        locale="en"
        studioName="Solstice Studio"
      />,
    );
    expect(sentMinimalHtml).not.toContain('section-tab-0');
    expect(sentMinimalHtml).toContain('Open');
  });

  it('AC-3 & AC-6: RepeatableGroupInput and FileUploadField render validation errors, custom presets, empty state, and custom uploadBasePath', () => {
    const timelineField = FULL_SCHEMA.fields.find(
      (f): f is Extract<(typeof FULL_SCHEMA.fields)[number], { type: 'repeatable_group' }> =>
        f.id === 'day_timeline',
    );
    const uploadField = FULL_SCHEMA.fields.find(
      (f): f is Extract<(typeof FULL_SCHEMA.fields)[number], { type: 'file_upload' }> =>
        f.id === 'floorplan',
    );
    if (!timelineField || !uploadField) throw new Error('Missing schema field');

    const emptyRepHtml = renderToStaticMarkup(
      <RepeatableGroupInput
        field={{ ...timelineField, presetKind: 'custom', minItems: 0 }}
        rows={[]}
        locale="en"
        onChange={vi.fn()}
      />,
    );
    expect(emptyRepHtml).toContain('No entries added yet');

    currentLocale = 'de';
    const shotListRepHtml = renderToStaticMarkup(
      <RepeatableGroupInput
        field={{
          ...timelineField,
          presetKind: 'shot_list',
          help_en: 'Help EN',
          help_de: 'Hilfe DE',
          subFields: [
            {
              id: 'time',
              type: 'time',
              label_en: 'Time',
              label_de: 'Uhrzeit',
              required: true,
              stepMinutes: 15,
            },
            {
              id: 'title',
              type: 'short_text',
              label_en: 'Title',
              label_de: 'Titel',
              required: true,
              maxLength: 100,
              placeholder_en: 'Group name',
              placeholder_de: 'Gruppenname',
            },
            {
              id: 'kind',
              type: 'single_choice',
              label_en: 'Kind',
              label_de: 'Art',
              required: false,
              allowOther: false,
              options: [{ value: 'portraits', label_en: 'Portraits', label_de: 'Portraits' }],
            },
            {
              id: 'notes',
              type: 'long_text',
              label_en: 'Notes',
              label_de: 'Hinweise',
              required: false,
              maxLength: 300,
              placeholder_en: 'Details',
              placeholder_de: 'Details',
            },
          ],
        }}
        rows={[{ time: '14:00', title: 'Family', kind: 'portraits', notes: '' }]}
        locale="de"
        disabled={true}
        onChange={vi.fn()}
      />,
    );
    expect(shotListRepHtml).toContain('Wunschliste');
    expect(shotListRepHtml).toContain('Hilfe DE');
    currentLocale = 'en';

    const disabledEmptyUploadHtml = renderToStaticMarkup(
      <FileUploadField
        field={{ ...uploadField, help_en: 'Upload floorplan', help_de: 'Plan hochladen' }}
        token="tok-123"
        files={[]}
        selectedFileIds={[]}
        locale="en"
        disabled={true}
        onFilesChanged={vi.fn()}
      />,
    );
    expect(disabledEmptyUploadHtml).toContain('Upload floorplan');
    expect(disabledEmptyUploadHtml).not.toContain('file-input-floorplan');

    const repHtml = renderToStaticMarkup(
      <RepeatableGroupInput
        field={timelineField}
        rows={[{ time: '', title: '', kind: '', notes: '' }]}
        locale="en"
        errors={{
          day_timeline: 'At least 1 item required',
          'day_timeline.0.time': 'Time is required',
        }}
        onChange={vi.fn()}
      />,
    );
    expect(repHtml).toContain('aria-invalid="true"');
    expect(repHtml).toContain('role="alert"');
    expect(repHtml).toContain('Time is required');

    const uploadHtml = renderToStaticMarkup(
      <FileUploadField
        field={uploadField}
        token="tok-123"
        uploadBasePath="/api/portal/p-1/q/files"
        files={SAMPLE_FILES}
        selectedFileIds={['01920000-0000-7000-8000-000000000777']}
        locale="en"
        error="File too large"
        onFilesChanged={vi.fn()}
      />,
    );
    expect(uploadHtml).toContain('/api/portal/p-1/q/files/01920000-0000-7000-8000-000000000777');
    expect(uploadHtml).toContain('File too large');
    expect(uploadHtml).toContain('file-delete-01920000-0000-7000-8000-000000000777');
  });

  it('AC-3, AC-4, AC-5: controller handles 1,500ms debounced autosave, manual save, section switch, CONFLICT, and submit flow', async () => {
    vi.useFakeTimers();
    const tEn = createStrictTranslator(enMessages, 'publicQuestionnaire');
    const onSaveDraft = vi.fn().mockResolvedValue({
      success: true,
      data: {
        questionnaireId: 'q-1',
        status: 'in_progress',
        draftRevision: 3,
        draftSavedAt: '2026-12-21T11:00:00.000Z',
        startedAt: '2026-12-21T10:00:00.000Z',
      },
    });
    const onSubmit = vi.fn().mockResolvedValue({
      success: true,
      data: {
        questionnaireId: 'q-1',
        status: 'completed',
        submittedAt: '2026-12-21T11:05:00.000Z',
        submissionCount: 1,
        completedTaskCount: 1,
      },
    });

    let answers: Record<string, unknown> = {
      couple_names: 'Emma & Liam',
      ceremony_style: { selected: 'civil' },
      day_timeline: [{ time: '14:00', title: 'Ceremony' }],
      floorplan: [],
    };
    let status: 'sent' | 'in_progress' | 'completed' = 'sent';
    let autosaveStatus: 'idle' | 'saving' | 'saved' | 'error' | 'conflict' = 'idle';
    let conflict: { clientRevision: number; serverRevision: number } | null = null;
    let sectionIdx = 0;
    let errors: Record<string, string> = {};
    const revisionRef = { current: 2 };
    const answersRef = { current: answers };

    const controller = createPublicQuestionnaireController({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      getAnswers: () => answersRef.current,
      getStatus: () => status,
      getRevision: () => revisionRef.current,
      getIsDirty: () => true,
      setAnswers: (next) => {
        answers = next;
        answersRef.current = next;
      },
      setSavedSnapshot: vi.fn(),
      setRevision: (rev) => {
        revisionRef.current = rev;
      },
      setStatus: (s) => {
        status = s;
      },
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: (s) => {
        autosaveStatus = s;
      },
      setAutosaveMessage: vi.fn(),
      setConflict: (c) => {
        conflict = c;
      },
      setErrors: (e) => {
        errors = e;
      },
      setSectionIndex: (idx) => {
        sectionIdx = idx;
      },
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onSaveDraft,
      onSubmit,
    });

    const domHandlers = createPublicQuestionnaireDomHandlers({
      getController: () => controller,
      getAnswers: () => answersRef.current,
      sectionCount: 2,
      onFilesUpdated: vi.fn(),
    });

    expect(AUTOSAVE_DEBOUNCE_MS).toBe(1500);

    // 1. Field change via DOM handler schedules 1,500ms debounced save
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'text', fieldId: 'couple_names' },
        value: 'Emma & Liam Updated',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'single', fieldId: 'ceremony_style' },
        value: '__other__',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'single_other', fieldId: 'ceremony_style' },
        value: 'Beach',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'multi', fieldId: 'coverage_focus' },
        value: 'candid',
        checked: true,
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'multi_other', fieldId: 'coverage_focus' },
        value: 'Drone',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleRepeatableChange('day_timeline', [{ time: '14:00', title: 'Ceremony' }]);
    domHandlers.handleFilesChange(
      'floorplan',
      ['01920000-0000-7000-8000-000000000777'],
      SAMPLE_FILES,
    );
    expect(answers.couple_names).toBe('Emma & Liam Updated');
    await vi.advanceTimersByTimeAsync(1500);
    expect(onSaveDraft).toHaveBeenCalled();
    expect(revisionRef.current).toBe(3);
    expect(autosaveStatus).toBe('saved');

    // 2. Switching section via DOM handler triggers immediate save when dirty
    domHandlers.handleActionClick({
      currentTarget: { dataset: { actionKind: 'section', sectionIndex: '1' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    await vi.advanceTimersByTimeAsync(0);
    expect(sectionIdx).toBe(1);

    // 3. Transient error branches on saveDraftNow before testing CONFLICT
    onSaveDraft.mockRejectedValueOnce(new Error('Network down'));
    await controller.saveDraftNow();
    expect(autosaveStatus).toBe('error');

    onSaveDraft.mockResolvedValueOnce({
      success: false,
      code: 'RATE_LIMITED',
      error: 'Too many requests',
    });
    await controller.saveDraftNow();
    expect(autosaveStatus).toBe('error');

    // 4. Submit validation failure sets inline errors and jumps to error section
    controller.updateFieldAnswer('couple_names', '');
    await controller.submitForm();
    expect(errors.couple_names).toBeTruthy();
    expect(sectionIdx).toBe(0);
    expect(onSubmit).not.toHaveBeenCalled();

    // 5. Submit VALIDATION_FAILED + error + ALREADY_COMPLETED + DOM handler tests
    controller.updateFieldAnswer('couple_names', 'Emma & Liam');
    onSubmit.mockResolvedValueOnce({
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'Missing',
      missingFieldIds: ['couple_names'],
    });
    await controller.submitForm();
    expect(errors.couple_names).toBeTruthy();

    onSubmit.mockRejectedValueOnce(new Error('Network fail'));
    await controller.submitForm();

    onSubmit.mockResolvedValueOnce({
      success: false,
      code: 'ALREADY_COMPLETED',
      error: 'Already done',
    });
    await controller.submitForm();

    // Test remaining DOM handlers: multi uncheck, single non-other, save action, reload action
    const reloadSpy = vi.fn();
    vi.stubGlobal('window', { location: { reload: reloadSpy } });
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'single', fieldId: 'ceremony_style' },
        value: 'civil',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleFieldEvent({
      currentTarget: {
        dataset: { handlerKind: 'multi', fieldId: 'coverage_focus' },
        value: 'candid',
        checked: false,
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    domHandlers.handleActionClick({
      currentTarget: { dataset: { actionKind: 'reload' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    domHandlers.handleActionClick({
      currentTarget: { dataset: { actionKind: 'save' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    await vi.advanceTimersByTimeAsync(0);

    // Final submit via DOM handler succeeds
    domHandlers.handleFormSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await vi.advanceTimersByTimeAsync(0);
    expect(onSubmit).toHaveBeenCalledTimes(4);
    expect(status).toBe('completed');

    // 6. CONFLICT on saveDraftNow locks controller, and CONFLICT on submit sets conflict state
    let conflictState2: { clientRevision: number; serverRevision: number } | null = null;
    const conflictCtrl = createPublicQuestionnaireController({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      getAnswers: () => answersRef.current,
      getStatus: () => 'in_progress',
      getRevision: () => 3,
      getIsDirty: () => true,
      setAnswers: vi.fn(),
      setSavedSnapshot: vi.fn(),
      setRevision: vi.fn(),
      setStatus: vi.fn(),
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: (s) => {
        autosaveStatus = s;
      },
      setAutosaveMessage: vi.fn(),
      setConflict: (c) => {
        conflictState2 = c;
      },
      setErrors: vi.fn(),
      setSectionIndex: vi.fn(),
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onSaveDraft: vi.fn().mockResolvedValueOnce({
        success: false,
        code: 'CONFLICT',
        error: 'Conflict',
        serverRevision: 7,
      }),
      onSubmit: vi.fn(),
    });
    await expect(conflictCtrl.saveDraftNow()).resolves.toBe(false);
    expect(autosaveStatus).toBe('conflict');
    expect(conflictState2).toEqual({ clientRevision: 3, serverRevision: 7 });
    await expect(conflictCtrl.saveDraftNow()).resolves.toBe(false);
    conflictCtrl.dispose();

    let conflictOnSubmitState: { clientRevision: number; serverRevision: number } | null = null;
    const submitConflictCtrl = createPublicQuestionnaireController({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      getAnswers: () => answersRef.current,
      getStatus: () => 'in_progress',
      getRevision: () => 3,
      getIsDirty: () => true,
      setAnswers: vi.fn(),
      setSavedSnapshot: vi.fn(),
      setRevision: vi.fn(),
      setStatus: vi.fn(),
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: vi.fn(),
      setAutosaveMessage: vi.fn(),
      setConflict: (c) => {
        conflictOnSubmitState = c;
      },
      setErrors: vi.fn(),
      setSectionIndex: vi.fn(),
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onSaveDraft,
      onSubmit: vi.fn().mockResolvedValueOnce({
        success: false,
        code: 'CONFLICT',
        error: 'Conflict',
        serverRevision: 9,
      }),
    });
    await submitConflictCtrl.submitForm();
    expect(conflictOnSubmitState).toEqual({ clientRevision: 3, serverRevision: 9 });
    submitConflictCtrl.dispose();
    expect(conflict).toBeNull();

    controller.dispose();
  });

  it('AC-3: file upload and repeatable group controllers + DOM handlers cover success and error branches', async () => {
    const tEn = createStrictTranslator(enMessages, 'publicQuestionnaire');
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id: '01920000-0000-7000-8000-000000000999',
          fieldId: 'floorplan',
          originalFilename: 'map.pdf',
          mimeType: 'application/pdf',
          byteSize: 1024,
          exifStripped: false,
          createdAt: '2026-12-21T11:00:00.000Z',
        }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const uploadField = FULL_SCHEMA.fields.find(
      (f): f is Extract<(typeof FULL_SCHEMA.fields)[number], { type: 'file_upload' }> =>
        f.id === 'floorplan',
    );
    if (!uploadField) throw new Error('Missing uploadField');

    let files = [...SAMPLE_FILES];
    let selectedIds = files.map((f) => f.id);
    let uploadErr: string | null = null;

    const fileController = createFileUploadController({
      field: uploadField,
      token: 'tok-123',
      t: tEn,
      getFiles: () => files,
      getSelectedIds: () => selectedIds,
      setIsUploading: vi.fn(),
      setDeletingId: vi.fn(),
      setLocalError: (e) => {
        uploadErr = e;
      },
      onFilesChanged: (nextIds, nextFiles) => {
        selectedIds = nextIds;
        files = nextFiles;
      },
    });
    const fileDomHandlers = createFileUploadDomHandlers(fileController);

    await fileController.uploadFile({
      name: 'map.pdf',
      type: 'application/pdf',
      size: 1024,
    } as unknown as File);
    expect(uploadErr).toBeNull();
    expect(selectedIds).toContain('01920000-0000-7000-8000-000000000999');

    // Error branches on upload & delete
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 413,
      json: () => Promise.resolve({ code: 'FILE_TOO_LARGE' }),
    });
    await fileController.uploadFile({
      name: 'a.pdf',
      type: 'application/pdf',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ code: 'UNSUPPORTED_UPLOAD_TYPE' }),
    });
    await fileController.uploadFile({
      name: 'a.pdf',
      type: 'application/pdf',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ code: 'MAX_FILES_EXCEEDED' }),
    });
    await fileController.uploadFile({
      name: 'a.pdf',
      type: 'application/pdf',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    mockFetch.mockRejectedValueOnce(new Error('Network fail'));
    await fileController.uploadFile({
      name: 'a.pdf',
      type: 'application/pdf',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    // Client pre-validation error + generic 500 error + delete catch
    await fileController.uploadFile({
      name: 'bad.svg',
      type: 'image/svg+xml',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ code: 'INTERNAL_ERROR' }),
    });
    await fileController.uploadFile({
      name: 'a.pdf',
      type: 'application/pdf',
      size: 100,
    } as unknown as File);
    expect(uploadErr).toBeTruthy();

    mockFetch.mockRejectedValueOnce(new Error('Delete network fail'));
    await fileController.deleteFile('01920000-0000-7000-8000-000000000999');
    expect(uploadErr).toBeTruthy();

    mockFetch.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    await fileController.deleteFile('01920000-0000-7000-8000-000000000999');
    expect(uploadErr).toBeTruthy();

    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true }) });
    await fileController.deleteFile('01920000-0000-7000-8000-000000000999');
    expect(selectedIds).not.toContain('01920000-0000-7000-8000-000000000999');

    fileDomHandlers.handleFileInputChange({
      currentTarget: {
        files: [{ name: 'ok.pdf', type: 'application/pdf', size: 512 }],
        value: 'x',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    fileDomHandlers.handleFileInputChange({
      currentTarget: { files: [], value: 'x' },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    fileDomHandlers.handleDeleteClick({
      currentTarget: { dataset: {} },
    } as unknown as React.MouseEvent<HTMLButtonElement>);

    // Repeatable group controller + DOM handlers
    const timelineField = FULL_SCHEMA.fields.find(
      (f): f is Extract<(typeof FULL_SCHEMA.fields)[number], { type: 'repeatable_group' }> =>
        f.id === 'day_timeline',
    );
    if (!timelineField) throw new Error('Missing timelineField');
    let rows: Record<string, string>[] = [{ time: '10:00', title: 'Prep' }];
    const repController = createRepeatableGroupController({
      field: timelineField,
      getRows: () => rows,
      onChange: (next) => {
        rows = next;
      },
    });
    const repDomHandlers = createRepeatableDomHandlers(repController);
    repDomHandlers.handleAddClick();
    expect(rows).toHaveLength(2);
    repDomHandlers.handleSubFieldChange({
      currentTarget: { dataset: { rowIndex: '1', subfieldId: 'title' }, value: 'Ceremony' },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    expect(rows[1]?.title).toBe('Ceremony');
    repDomHandlers.handleRowButtonClick({
      currentTarget: { dataset: { rowIndex: '1', rowAction: 'up' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(rows[0]?.title).toBe('Ceremony');
    repDomHandlers.handleRowButtonClick({
      currentTarget: { dataset: { rowIndex: '0', rowAction: 'down' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(rows[1]?.title).toBe('Ceremony');
    repDomHandlers.handleRowButtonClick({
      currentTarget: { dataset: { rowIndex: '1', rowAction: 'remove' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(rows).toHaveLength(1);

    // Direct props-based DOM handler wrappers
    const fromValHandlers = createRepeatableDomHandlersFromValues(
      timelineField,
      rows,
      (nextRows, fId) => {
        expect(fId).toBe('day_timeline');
        rows = nextRows;
      },
    );
    fromValHandlers.handleAddClick();
    expect(rows).toHaveLength(2);

    const fromPropsFileHandlers = createFileUploadDomHandlersFromProps({
      field: uploadField,
      token: 'tok-123',
      t: tEn,
      files,
      selectedFileIds: selectedIds,
      setIsUploading: vi.fn(),
      setDeletingId: vi.fn(),
      setLocalError: vi.fn(),
      onFilesChanged: (nextIds, nextFiles, fId) => {
        expect(fId).toBe('floorplan');
        selectedIds = nextIds;
        files = nextFiles;
      },
    });
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true }) });
    fromPropsFileHandlers.handleDeleteClick({
      currentTarget: { dataset: { fileId: SAMPLE_FILES[0]?.id ?? '' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);

    // Runtime & handlers bundle
    const runtime = createPublicQuestionnaireRuntime({
      answers: { couple_names: 'Emma & Liam' },
      status: 'sent',
      revision: 1,
      isDirty: false,
    });
    syncPublicQuestionnaireRuntime(runtime, {
      answers: { couple_names: 'Emma & Liam' },
      status: 'in_progress',
      revision: 2,
      isDirty: true,
    });
    expect(runtime.revision).toBe(2);

    // Regression: stale render state with lower revision must never regress runtime.revision or runtime.answers
    syncPublicQuestionnaireRuntime(runtime, {
      answers: { couple_names: 'Stale' },
      status: 'sent',
      revision: 1,
      isDirty: false,
    });
    expect(runtime.revision).toBe(2);
    expect(runtime.answers).toEqual({ couple_names: 'Emma & Liam' });
    expect(runtime.status).toBe('in_progress');
    expect(runtime.isDirty).toBe(false);
    const bundle = createPublicQuestionnaireHandlersBundle({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      runtime,
      sectionCount: 2,
      setAnswers: vi.fn(),
      setSavedSnapshot: vi.fn(),
      setRevision: vi.fn(),
      setStatus: vi.fn(),
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: vi.fn(),
      setAutosaveMessage: vi.fn(),
      setConflict: vi.fn(),
      setErrors: vi.fn(),
      setSectionIndex: vi.fn(),
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onFilesUpdated: vi.fn(),
      onSaveDraft: vi.fn().mockResolvedValue({
        success: true,
        data: {
          questionnaireId: 'q-1',
          status: 'in_progress',
          draftRevision: 3,
          draftSavedAt: '2026-12-21T11:00:00.000Z',
          startedAt: '2026-12-21T10:00:00.000Z',
        },
      }),
      onSubmit: vi.fn().mockResolvedValue({
        success: true,
        data: {
          questionnaireId: 'q-1',
          status: 'completed',
          submittedAt: '2026-12-21T11:05:00.000Z',
          submissionCount: 1,
          completedTaskCount: 1,
        },
      }),
    });
    bundle.handleRepeatableFieldChange([{ time: '14:00', title: 'Ceremony' }], 'day_timeline');
    bundle.handleFieldFilesChange([], [], 'floorplan');
    bundle.handleFieldEvent({
      currentTarget: { dataset: { handlerKind: 'text', fieldId: 'couple_names' }, value: 'A & B' },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    bundle.handleActionClick({
      currentTarget: { dataset: { actionKind: 'save' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    await bundle.controller.submitForm();
    expect(runtime.answers.floorplan).toEqual([]);
    expect(bundle.controller).toBeDefined();
    bundle.controller.dispose();
  });

  it('I1-V01: controller coalesces overlapping immediate saves and awaits in-flight draft save before submitForm reads expectedRevision', async () => {
    const tEn = createStrictTranslator(enMessages, 'publicQuestionnaire');

    let resolveFirstSave!: (val: {
      success: true;
      data: {
        questionnaireId: string;
        status: string;
        draftRevision: number;
        draftSavedAt: string;
        startedAt: string;
      };
    }) => void;

    const firstSavePromise = new Promise<{
      success: true;
      data: {
        questionnaireId: string;
        status: string;
        draftRevision: number;
        draftSavedAt: string;
        startedAt: string;
      };
    }>((resolve) => {
      resolveFirstSave = resolve;
    });

    const onSaveDraft = vi
      .fn()
      .mockImplementationOnce(() => firstSavePromise)
      .mockResolvedValueOnce({
        success: true,
        data: {
          questionnaireId: 'q-1',
          status: 'in_progress',
          draftRevision: 2,
          draftSavedAt: '2026-12-21T12:00:02.000Z',
          startedAt: '2026-12-21T12:00:00.000Z',
        },
      });

    const onSubmit = vi.fn().mockResolvedValue({
      success: true,
      data: {
        questionnaireId: 'q-1',
        status: 'completed',
        submittedAt: '2026-12-21T12:00:03.000Z',
        submissionCount: 1,
        completedTaskCount: 0,
      },
    });

    let status: 'sent' | 'in_progress' | 'completed' = 'sent';
    const revisionRef = { current: 0 };
    const answersRef: { current: Record<string, unknown> } = {
      current: {
        couple_names: 'Emma & Liam',
        ceremony_style: { selected: 'civil' },
        day_timeline: [{ time: '14:00', title: 'Ceremony' }],
        floorplan: [],
      },
    };

    const controller = createPublicQuestionnaireController({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      getAnswers: () => answersRef.current,
      getStatus: () => status,
      getRevision: () => revisionRef.current,
      getIsDirty: () => true,
      setAnswers: (next) => {
        answersRef.current = next;
      },
      setSavedSnapshot: vi.fn(),
      setRevision: (rev) => {
        revisionRef.current = rev;
      },
      setStatus: (s) => {
        status = s;
      },
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: vi.fn(),
      setAutosaveMessage: vi.fn(),
      setConflict: vi.fn(),
      setErrors: vi.fn(),
      setSectionIndex: vi.fn(),
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onSaveDraft,
      onSubmit,
    });

    // 1. Start first save (revision 0 -> 1)
    const pSave1 = controller.saveDraftNow();
    expect(onSaveDraft).toHaveBeenCalledTimes(1);

    // 2. While first save is in flight, a file upload / immediate edit arrives
    controller.updateFieldAnswer('floorplan', ['01920000-0000-7000-8000-000000000777'], true);
    // 3. And user immediately clicks Submit before either save finishes
    const pSubmit = controller.submitForm();
    expect(onSubmit).not.toHaveBeenCalled();

    // Resolve first save (revision 0 -> 1)
    resolveFirstSave({
      success: true,
      data: {
        questionnaireId: 'q-1',
        status: 'in_progress',
        draftRevision: 1,
        draftSavedAt: '2026-12-21T12:00:01.000Z',
        startedAt: '2026-12-21T12:00:00.000Z',
      },
    });

    await pSave1;
    await pSubmit;

    // Coalesced second save MUST have flushed with revision 1 -> 2 and latest floorplan ID
    expect(onSaveDraft).toHaveBeenCalledTimes(2);
    const secondPayload = onSaveDraft.mock.calls[1]?.[0] as {
      expectedRevision: number;
      answers: Record<string, unknown>;
    };
    expect(secondPayload.expectedRevision).toBe(1);
    expect(secondPayload.answers.floorplan).toEqual(['01920000-0000-7000-8000-000000000777']);

    // Submit MUST have waited for both saves and sent expectedRevision: 2 (no false CONFLICT!)
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitPayload = onSubmit.mock.calls[0]?.[0] as { expectedRevision: number };
    expect(submitPayload.expectedRevision).toBe(2);
    expect(status).toBe('completed');

    // Also verify submitForm aborts if an in-flight save ends in CONFLICT
    let resolveConflictSave!: (val: {
      success: false;
      code: string;
      error: string;
      serverRevision: number;
    }) => void;
    const conflictPromise = new Promise<{
      success: false;
      code: string;
      error: string;
      serverRevision: number;
    }>((resolve) => {
      resolveConflictSave = resolve;
    });

    const onSaveConflict = vi.fn().mockImplementationOnce(() => conflictPromise);
    const onSubmitBlocked = vi.fn();
    let status2: 'sent' | 'in_progress' | 'completed' = 'in_progress';
    const ctrl2 = createPublicQuestionnaireController({
      token: 'tok-123',
      schema: FULL_SCHEMA,
      locale: 'en',
      t: tEn,
      getAnswers: () => answersRef.current,
      getStatus: () => status2,
      getRevision: () => 2,
      getIsDirty: () => true,
      setAnswers: vi.fn(),
      setSavedSnapshot: vi.fn(),
      setRevision: vi.fn(),
      setStatus: (s) => {
        status2 = s;
      },
      setSubmittedAt: vi.fn(),
      setLastSavedAt: vi.fn(),
      setAutosaveStatus: vi.fn(),
      setAutosaveMessage: vi.fn(),
      setConflict: vi.fn(),
      setErrors: vi.fn(),
      setSectionIndex: vi.fn(),
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      onSaveDraft: onSaveConflict,
      onSubmit: onSubmitBlocked,
    });

    const pConflictSave = ctrl2.saveDraftNow();
    const pBlockedSubmit = ctrl2.submitForm();
    resolveConflictSave({
      success: false,
      code: 'CONFLICT',
      error: 'Conflict',
      serverRevision: 5,
    });
    await pConflictSave;
    await pBlockedSubmit;
    expect(onSubmitBlocked).not.toHaveBeenCalled();

    controller.dispose();
    ctrl2.dispose();
  });
});
