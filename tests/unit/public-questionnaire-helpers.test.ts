import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import middleware, { isPublicQuestionnaireRoute, STANDARD_SESSION_COOKIE } from '@/middleware';
import { questionnaireFormSchema, type QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';
import {
  addRepeatableRow,
  areAnswersEqual,
  buildReadOnlyAnswerSummary,
  createEmptyRepeatableRow,
  formatAllowedTypesHint,
  formatPublicDate,
  formatPublicDateTime,
  formatPublicFileSize,
  formatPublicTimeOnly,
  getAcceptAttribute,
  getLocalizedFieldText,
  groupFieldsBySection,
  hydrateInitialAnswers,
  mapPublicQuestionnaireError,
  moveRepeatableRowDown,
  moveRepeatableRowUp,
  removeRepeatableRow,
  resolvePublicUploadBasePath,
  updateRepeatableRowCell,
  validateAnswersForSubmit,
  validateFileBeforeUpload,
  type PublicQuestionnaireFileDto,
} from '@/components/questionnaires/public-form-helpers';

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

const SAMPLE_SCHEMA: QuestionnaireFormSchema = questionnaireFormSchema.parse({
  version: 1,
  fields: [
    {
      id: 'sec_basics',
      type: 'section',
      title_en: 'Basics',
      title_de: 'Grundlagen',
      description_en: 'Essential event details',
      description_de: 'Wichtige Eckdaten',
    },
    {
      id: 'couple_names',
      type: 'short_text',
      label_en: 'Couple Names',
      label_de: 'Namen des Paares',
      required: true,
      maxLength: 100,
    },
    {
      id: 'ceremony_notes',
      type: 'long_text',
      label_en: 'Ceremony Notes',
      label_de: 'Hinweise zur Trauung',
      required: false,
      maxLength: 500,
    },
    {
      id: 'ceremony_type',
      type: 'single_choice',
      label_en: 'Ceremony Type',
      label_de: 'Art der Trauung',
      required: true,
      allowOther: true,
      options: [
        { value: 'civil', label_en: 'Civil', label_de: 'Standesamtlich' },
        { value: 'outdoor', label_en: 'Outdoor', label_de: 'Freie Trauung' },
      ],
    },
    {
      id: 'coverage_parts',
      type: 'multi_choice',
      label_en: 'Coverage Parts',
      label_de: 'Begleitete Programmpunkte',
      required: true,
      minSelections: 1,
      maxSelections: 2,
      allowOther: true,
      options: [
        { value: 'prep', label_en: 'Getting Ready', label_de: 'Vorbereitung' },
        { value: 'ceremony', label_en: 'Ceremony', label_de: 'Trauung' },
        { value: 'party', label_en: 'Party', label_de: 'Feier' },
      ],
    },
    {
      id: 'sec_schedule',
      type: 'section',
      title_en: 'Schedule & Uploads',
      title_de: 'Zeitplan & Dateien',
    },
    {
      id: 'rehearsal_date',
      type: 'date',
      label_en: 'Rehearsal Date',
      label_de: 'Probetermin',
      required: false,
      minDate: '2026-01-01',
      maxDate: '2028-12-31',
    },
    {
      id: 'sunset_time',
      type: 'time',
      label_en: 'Sunset Portrait Time',
      label_de: 'Paarfotos im Abendlicht',
      required: false,
      stepMinutes: 15,
    },
    {
      id: 'day_timeline',
      type: 'repeatable_group',
      presetKind: 'timeline',
      label_en: 'Timeline',
      label_de: 'Tagesablauf',
      required: true,
      minItems: 1,
      maxItems: 3,
      subFields: [
        {
          id: 'time',
          type: 'time',
          label_en: 'Time',
          label_de: 'Uhrzeit',
          required: true,
        },
        {
          id: 'title',
          type: 'short_text',
          label_en: 'Event',
          label_de: 'Programmpunkt',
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
      allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      maxFiles: 2,
      maxFileSizeMb: 5,
    },
  ],
});

describe('TASK-0084: Public Questionnaire Middleware & Form Helpers', () => {
  const sampleToken = 'qtok_0123456789abcdef0123456789abcdef';

  it('AC-1: isPublicQuestionnaireRoute matches /q/[token] and /[locale]/q/[token] without matching unrelated routes', () => {
    expect(isPublicQuestionnaireRoute(`/q/${sampleToken}`)).toBe(true);
    expect(isPublicQuestionnaireRoute(`/en/q/${sampleToken}`)).toBe(true);
    expect(isPublicQuestionnaireRoute(`/de/q/${sampleToken}`)).toBe(true);

    expect(isPublicQuestionnaireRoute('/en/projects')).toBe(false);
    expect(isPublicQuestionnaireRoute('/en/settings/questionnaires')).toBe(false);
    expect(isPublicQuestionnaireRoute('/en/quotes')).toBe(false);
    expect(isPublicQuestionnaireRoute('/q')).toBe(true);
  });

  it('AC-1: middleware strips Set-Cookie (including NEXT_LOCALE and session cookies) and sets noindex, no-store, X-Frame-Options, and frame-ancestors none on /q/[token] and /{locale}/q/[token]', () => {
    const paths = [`/q/${sampleToken}`, `/en/q/${sampleToken}`, `/de/q/${sampleToken}`];

    for (const p of paths) {
      const req = new NextRequest(`http://localhost:3000${p}`, {
        headers: {
          cookie: `${STANDARD_SESSION_COOKIE}=stale-session; NEXT_LOCALE=de`,
        },
      });
      const res = middleware(req);

      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    }
  });

  it('AC-3: hydrateInitialAnswers initializes defaults, restores draft_answers or submitted_answers, ignores prototype keys, and tracks dirty state', () => {
    const initial = hydrateInitialAnswers(SAMPLE_SCHEMA, 'sent', {}, null);
    expect(initial.couple_names).toBe('');
    expect(initial.ceremony_type).toEqual({ selected: '' });
    expect(initial.coverage_parts).toEqual({ selected: [] });
    expect(Array.isArray(initial.day_timeline)).toBe(true);
    expect((initial.day_timeline as Record<string, string>[]).length).toBe(1);

    // Dirty tracking compares equal snapshots cleanly regardless of key insertion order
    const copy = hydrateInitialAnswers(SAMPLE_SCHEMA, 'sent', {}, null);
    expect(areAnswersEqual(initial, copy)).toBe(true);
    expect(areAnswersEqual(initial, { ...copy, couple_names: 'Emma & Liam' })).toBe(false);

    // Prototype pollution keys are stripped
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"couple_names":"Elena & Noah","day_timeline":[{"time":"14:00","title":"Ceremony"}]}',
    ) as Record<string, unknown>;
    const hydratedDraft = hydrateInitialAnswers(SAMPLE_SCHEMA, 'in_progress', poisoned, null);
    expect(Object.prototype.hasOwnProperty.call(hydratedDraft, '__proto__')).toBe(false);
    expect(hydratedDraft.couple_names).toBe('Elena & Noah');

    // Completed status prefers submitted_answers and syncs initialFiles
    const files: PublicQuestionnaireFileDto[] = [
      {
        id: '01920000-0000-7000-8000-000000000999',
        fieldId: 'floorplan',
        originalFilename: 'venue.pdf',
        mimeType: 'application/pdf',
        byteSize: 2048,
        exifStripped: false,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ];
    const completed = hydrateInitialAnswers(
      SAMPLE_SCHEMA,
      'completed',
      { couple_names: 'Old Draft' },
      { couple_names: 'Final Couple' },
      files,
    );
    expect(completed.couple_names).toBe('Final Couple');
    expect(completed.floorplan).toEqual(['01920000-0000-7000-8000-000000000999']);

    // I1-V03: stale file UUIDs in draftAnswers are reconciled against initialFiles when files were deleted out-of-band
    const staleReconciled = hydrateInitialAnswers(
      SAMPLE_SCHEMA,
      'in_progress',
      {
        couple_names: 'Emma & Liam',
        floorplan: ['01920000-0000-7000-8000-000000000111'],
      },
      null,
      [],
    );
    expect(staleReconciled.floorplan).toEqual([]);
  });

  it('AC-3: groupFieldsBySection groups fields by section headings in EN and DE', () => {
    const enSections = groupFieldsBySection(SAMPLE_SCHEMA, 'en');
    expect(enSections).toHaveLength(2);
    expect(enSections[0]?.title).toBe('Basics');
    expect(enSections[0]?.description).toBe('Essential event details');
    expect(enSections[0]?.fields.map((f) => f.id)).toEqual([
      'couple_names',
      'ceremony_notes',
      'ceremony_type',
      'coverage_parts',
    ]);
    expect(enSections[1]?.title).toBe('Schedule & Uploads');

    const deSections = groupFieldsBySection(SAMPLE_SCHEMA, 'de');
    expect(deSections[0]?.title).toBe('Grundlagen');
    expect(deSections[1]?.title).toBe('Zeitplan & Dateien');

    // Schema without leading section creates intro group
    const noSectionSchema = questionnaireFormSchema.parse({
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
    });
    const introSections = groupFieldsBySection(noSectionSchema, 'en');
    expect(introSections).toHaveLength(1);
    expect(introSections[0]?.title).toBeNull();
  });

  it('AC-3: repeatable row manipulation helpers add, remove, move up/down, and update cells while respecting minItems and maxItems', () => {
    const timelineField = SAMPLE_SCHEMA.fields.find(
      (f): f is Extract<(typeof SAMPLE_SCHEMA.fields)[number], { type: 'repeatable_group' }> =>
        f.id === 'day_timeline',
    );
    if (!timelineField) throw new Error('Missing timelineField');

    let rows = [createEmptyRepeatableRow(timelineField)];
    expect(rows).toHaveLength(1);

    rows = updateRepeatableRowCell(rows, 0, 'time', '10:00');
    rows = updateRepeatableRowCell(rows, 0, 'title', 'Prep');
    rows = addRepeatableRow(rows, timelineField);
    rows = updateRepeatableRowCell(rows, 1, 'time', '14:00');
    rows = updateRepeatableRowCell(rows, 1, 'title', 'Ceremony');
    rows = addRepeatableRow(rows, timelineField);
    rows = updateRepeatableRowCell(rows, 2, 'time', '18:00');
    rows = updateRepeatableRowCell(rows, 2, 'title', 'Dinner');
    expect(rows).toHaveLength(3);

    // Respects maxItems = 3
    expect(addRepeatableRow(rows, timelineField)).toHaveLength(3);

    // Move up / down
    rows = moveRepeatableRowUp(rows, 2);
    expect(rows[1]?.title).toBe('Dinner');
    expect(moveRepeatableRowUp(rows, 0)[0]?.title).toBe('Prep');

    rows = moveRepeatableRowDown(rows, 0);
    expect(rows[1]?.title).toBe('Prep');
    expect(moveRepeatableRowDown(rows, 2)[2]?.title).toBe('Ceremony');

    // Remove respecting minItems = 1
    rows = removeRepeatableRow(rows, 0, timelineField.minItems);
    rows = removeRepeatableRow(rows, 0, timelineField.minItems);
    expect(rows).toHaveLength(1);
    expect(removeRepeatableRow(rows, 0, timelineField.minItems)).toHaveLength(1);
  });

  it('AC-3 & AC-6: validateAnswersForSubmit validates required fields, choice allowOther, date/time bounds, and repeatable sub-fields in EN and DE', () => {
    const tEn = createStrictTranslator(enMessages, 'publicQuestionnaire');
    const tDe = createStrictTranslator(deMessages, 'publicQuestionnaire');

    const empty = hydrateInitialAnswers(SAMPLE_SCHEMA, 'sent', {}, null);
    const failEn = validateAnswersForSubmit(SAMPLE_SCHEMA, empty, 'en', tEn);
    expect(failEn.valid).toBe(false);
    expect(failEn.firstErrorFieldId).toBe('couple_names');
    expect(failEn.firstErrorSectionIndex).toBe(0);
    expect(failEn.errors.couple_names).toBeTruthy();
    expect(failEn.errors.ceremony_type).toBeTruthy();
    expect(failEn.errors.coverage_parts).toBeTruthy();
    expect(failEn.errors['day_timeline.0.time']).toBeTruthy();
    expect(failEn.errors['day_timeline.0.title']).toBeTruthy();

    const failDe = validateAnswersForSubmit(SAMPLE_SCHEMA, empty, 'de', tDe);
    expect(failDe.valid).toBe(false);
    expect(failDe.errors.couple_names).not.toBe(failEn.errors.couple_names);

    // Invalid date, time, __other__ without text, and maxSelections exceeded
    const invalidFormats = {
      couple_names: 'x'.repeat(101),
      ceremony_notes: '',
      ceremony_type: { selected: '__other__', otherText: '' },
      coverage_parts: { selected: ['prep', 'ceremony', 'party'] },
      rehearsal_date: '2020-01-01',
      sunset_time: '25:99',
      day_timeline: [{ time: '14:00', title: 'Ceremony' }],
      floorplan: [],
    };
    const formatCheck = validateAnswersForSubmit(SAMPLE_SCHEMA, invalidFormats, 'en', tEn);
    expect(formatCheck.valid).toBe(false);
    expect(formatCheck.errors.couple_names).toBeTruthy();
    expect(formatCheck.errors.ceremony_type).toBeTruthy();
    expect(formatCheck.errors.coverage_parts).toBeTruthy();
    expect(formatCheck.errors.rehearsal_date).toBeTruthy();
    expect(formatCheck.errors.sunset_time).toBeTruthy();

    // Also verify date too late, invalid calendar date, and multi_choice __other__ without text
    const extraInvalid = {
      couple_names: 'Emma & Liam',
      ceremony_type: { selected: 'civil' },
      coverage_parts: { selected: ['__other__'], otherText: '' },
      rehearsal_date: '2035-01-01',
      day_timeline: [{ time: '99:99', title: 'x'.repeat(101) }],
    };
    const extraCheck = validateAnswersForSubmit(SAMPLE_SCHEMA, extraInvalid, 'en', tEn);
    expect(extraCheck.valid).toBe(false);
    expect(extraCheck.errors.coverage_parts).toBeTruthy();
    expect(extraCheck.errors.rehearsal_date).toBeTruthy();
    expect(extraCheck.errors['day_timeline.0.time']).toBeTruthy();
    expect(extraCheck.errors['day_timeline.0.title']).toBeTruthy();

    // Invalid calendar date string
    const badDateCheck = validateAnswersForSubmit(
      SAMPLE_SCHEMA,
      {
        couple_names: 'Emma & Liam',
        ceremony_type: { selected: 'civil' },
        coverage_parts: { selected: ['prep'] },
        rehearsal_date: '2027-02-31',
        day_timeline: [{ time: '14:00', title: 'Ceremony' }],
      },
      'en',
      tEn,
    );
    expect(badDateCheck.errors.rehearsal_date).toBeTruthy();

    // Required date, time, file_upload, minSelections, and empty repeatable_group
    const strictSchema = questionnaireFormSchema.parse({
      version: 1,
      fields: [
        { id: 'req_date', type: 'date', label_en: 'D', label_de: 'D', required: true },
        { id: 'req_time', type: 'time', label_en: 'T', label_de: 'T', required: true },
        {
          id: 'req_file',
          type: 'file_upload',
          label_en: 'F',
          label_de: 'F',
          required: true,
          allowedMimeTypes: ['application/pdf'],
          maxFiles: 1,
          maxFileSizeMb: 5,
        },
        {
          id: 'req_multi',
          type: 'multi_choice',
          label_en: 'M',
          label_de: 'M',
          required: false,
          minSelections: 2,
          options: [
            { value: 'a', label_en: 'A', label_de: 'A' },
            { value: 'b', label_en: 'B', label_de: 'B' },
          ],
        },
        {
          id: 'req_group',
          type: 'repeatable_group',
          presetKind: 'custom',
          label_en: 'G',
          label_de: 'G',
          required: true,
          minItems: 0,
          maxItems: 5,
          subFields: [
            {
              id: 's',
              type: 'short_text',
              label_en: 'S',
              label_de: 'S',
              required: true,
              maxLength: 50,
            },
          ],
        },
      ],
    });
    const strictFail = validateAnswersForSubmit(
      strictSchema,
      { req_date: '', req_time: '', req_file: [], req_multi: { selected: ['a'] }, req_group: [] },
      'en',
      tEn,
    );
    expect(strictFail.valid).toBe(false);
    expect(strictFail.errors.req_date).toBeTruthy();
    expect(strictFail.errors.req_time).toBeTruthy();
    expect(strictFail.errors.req_file).toBeTruthy();
    expect(strictFail.errors.req_multi).toBeTruthy();
    expect(strictFail.errors.req_group).toBeTruthy();

    // Valid submission passes
    const valid = {
      couple_names: 'Emma & Liam',
      ceremony_notes: 'Acoustic strings',
      ceremony_type: { selected: '__other__', otherText: 'Forest elopement' },
      coverage_parts: { selected: ['prep', 'ceremony'] },
      rehearsal_date: '2027-06-15',
      sunset_time: '19:45',
      day_timeline: [{ time: '15:00', title: 'Ceremony' }],
      floorplan: [],
    };
    const ok = validateAnswersForSubmit(SAMPLE_SCHEMA, valid, 'en', tEn);
    expect(ok.valid).toBe(true);
    expect(ok.errors).toEqual({});
  });

  it('AC-3 & AC-6: file pre-validation, formatting helpers, error mapping, and read-only summary work cleanly', () => {
    const tEn = createStrictTranslator(enMessages, 'publicQuestionnaire');
    const uploadField = SAMPLE_SCHEMA.fields.find(
      (f): f is Extract<(typeof SAMPLE_SCHEMA.fields)[number], { type: 'file_upload' }> =>
        f.id === 'floorplan',
    );
    if (!uploadField) throw new Error('Missing uploadField');

    expect(getAcceptAttribute(uploadField.allowedMimeTypes)).toContain('application/pdf');
    expect(formatAllowedTypesHint(uploadField.allowedMimeTypes)).toBe('PDF, JPEG, PNG, WebP');

    expect(
      validateFileBeforeUpload(
        { name: 'evil.svg', type: 'image/svg+xml', size: 100 },
        uploadField,
        0,
        tEn,
      ),
    ).toBeTruthy();
    expect(
      validateFileBeforeUpload(
        { name: 'huge.pdf', type: 'application/pdf', size: 6 * 1024 * 1024 },
        uploadField,
        0,
        tEn,
      ),
    ).toBeTruthy();
    expect(
      validateFileBeforeUpload(
        { name: 'third.pdf', type: 'application/pdf', size: 1024 },
        uploadField,
        2,
        tEn,
      ),
    ).toBeTruthy();
    expect(
      validateFileBeforeUpload(
        { name: 'ok.pdf', type: 'application/pdf', size: 1024 },
        uploadField,
        0,
        tEn,
      ),
    ).toBeNull();

    expect(formatPublicFileSize(0)).toBe('0 B');
    expect(formatPublicFileSize(512)).toBe('512 B');
    expect(formatPublicFileSize(2048)).toBe('2.0 KB');
    expect(formatPublicFileSize(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(getLocalizedFieldText('Hello', 'Hallo', 'de')).toBe('Hallo');
    expect(formatPublicDate('2027-06-15T12:00:00.000Z', 'en')).toBeTruthy();
    expect(formatPublicDate('bad-date', 'en')).toBe('');
    expect(formatPublicDateTime('2027-06-15T12:00:00.000Z', 'de')).toBeTruthy();
    expect(formatPublicDateTime(null, 'de')).toBe('');
    expect(formatPublicTimeOnly('2027-06-15T14:30:00.000Z', 'de')).toBeTruthy();
    expect(formatPublicTimeOnly('bad', 'en')).toBe('');
    expect(resolvePublicUploadBasePath('tok 123')).toBe('/api/public/q/tok%20123/files');
    expect(resolvePublicUploadBasePath('tok', '/api/portal/files')).toBe('/api/portal/files');

    for (const code of [
      'CONFLICT',
      'ALREADY_COMPLETED',
      'REVOKED',
      'EXPIRED',
      'RATE_LIMITED',
      'SERVICE_UNAVAILABLE',
      'VALIDATION_FAILED',
      'UNKNOWN',
    ]) {
      expect(mapPublicQuestionnaireError(code, tEn)).toBeTruthy();
    }

    const choiceField = SAMPLE_SCHEMA.fields.find((f) => f.id === 'ceremony_type');
    if (!choiceField || choiceField.type === 'section') throw new Error('Missing choiceField');
    const summary = buildReadOnlyAnswerSummary(
      choiceField,
      { selected: '__other__', otherText: 'Beach' },
      [],
      'en',
    );
    expect(summary.text).toContain('Beach');
    expect(buildReadOnlyAnswerSummary(choiceField, { selected: 'civil' }, [], 'de').text).toBe(
      'Standesamtlich',
    );
    expect(buildReadOnlyAnswerSummary(choiceField, { selected: '' }, [], 'en').text).toBeNull();

    const multiField = SAMPLE_SCHEMA.fields.find((f) => f.id === 'coverage_parts');
    if (!multiField || multiField.type === 'section') throw new Error('Missing multiField');
    expect(
      buildReadOnlyAnswerSummary(
        multiField,
        { selected: ['prep', '__other__'], otherText: 'Brunch' },
        [],
        'en',
      ).text,
    ).toBe('Getting Ready, Brunch');

    const dateField = SAMPLE_SCHEMA.fields.find((f) => f.id === 'rehearsal_date');
    if (!dateField || dateField.type === 'section') throw new Error('Missing dateField');
    expect(buildReadOnlyAnswerSummary(dateField, '2027-06-14', [], 'en').text).toBeTruthy();
    expect(buildReadOnlyAnswerSummary(dateField, '', [], 'en').text).toBeNull();
    expect(buildReadOnlyAnswerSummary(dateField, 'not-iso', [], 'en').text).toBe('not-iso');

    const timelineField = SAMPLE_SCHEMA.fields.find((f) => f.id === 'day_timeline');
    if (!timelineField || timelineField.type === 'section')
      throw new Error('Missing timelineField');
    expect(
      buildReadOnlyAnswerSummary(timelineField, [{ time: '14:00', title: 'Ceremony' }], [], 'en')
        .rows,
    ).toHaveLength(1);
    expect(buildReadOnlyAnswerSummary(uploadField, ['f-1'], [], 'en').files).toEqual([]);
  });
});
