import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('server-only', () => ({}));

import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  computeSchemaSha256,
  validateQuestionnaireAnswers,
  assertValidQuestionnaireAnswers,
  QuestionnaireAnswerValidationError,
} from '@/server/questionnaires/validation';

const SAMPLE_FILE_ID_1 = '01920000-0000-7000-8000-000000000901';
const SAMPLE_FILE_ID_2 = '01920000-0000-7000-8000-000000000902';

function makeSnapshot(): QuestionnaireFormSchema {
  return {
    version: 1,
    fields: [
      {
        id: 'sec_1',
        type: 'section',
        title_en: 'Details',
        title_de: 'Details',
      },
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen',
        required: true,
        maxLength: 100,
      },
      {
        id: 'dietary_notes',
        type: 'long_text',
        label_en: 'Dietary Notes',
        label_de: 'Ernährungshinweise',
        required: false,
        maxLength: 500,
      },
      {
        id: 'ceremony_type',
        type: 'single_choice',
        label_en: 'Ceremony',
        label_de: 'Trauung',
        required: true,
        allowOther: true,
        options: [
          { value: 'civil', label_en: 'Civil', label_de: 'Standesamt' },
          { value: 'free', label_en: 'Outdoor', label_de: 'Freie Trauung' },
        ],
      },
      {
        id: 'moments',
        type: 'multi_choice',
        label_en: 'Moments',
        label_de: 'Momente',
        required: true,
        minSelections: 1,
        maxSelections: 2,
        allowOther: false,
        options: [
          { value: 'prep', label_en: 'Prep', label_de: 'Vorbereitung' },
          { value: 'ceremony', label_en: 'Ceremony', label_de: 'Trauung' },
          { value: 'party', label_en: 'Party', label_de: 'Feier' },
        ],
      },
      {
        id: 'rehearsal_date',
        type: 'date',
        label_en: 'Rehearsal Date',
        label_de: 'Probedatum',
        required: false,
        minDate: '2026-01-01',
        maxDate: '2027-12-31',
      },
      {
        id: 'first_look_time',
        type: 'time',
        label_en: 'First Look Time',
        label_de: 'First-Look-Uhrzeit',
        required: true,
      },
      {
        id: 'timeline_items',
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
            label_en: 'Title',
            label_de: 'Titel',
            required: true,
            maxLength: 100,
          },
          {
            id: 'notes',
            type: 'long_text',
            label_en: 'Notes',
            label_de: 'Notizen',
            required: false,
            maxLength: 200,
          },
        ],
      },
      {
        id: 'moodboard_files',
        type: 'file_upload',
        label_en: 'Moodboard',
        label_de: 'Moodboard',
        required: true,
        allowedMimeTypes: ['image/jpeg', 'image/png'],
        maxFiles: 2,
        maxFileSizeMb: 5,
      },
    ],
  };
}

describe('Questionnaires Dynamic Answer Validation & Snapshot Hash Unit Tests (TASK-0077)', () => {
  it('AC-3: computeSchemaSha256 is deterministic regardless of object key order', () => {
    const schemaA = {
      version: 1,
      fields: [
        {
          id: 'q1',
          type: 'short_text' as const,
          label_en: 'Name',
          label_de: 'Name',
          required: true,
          maxLength: 200,
        },
      ],
    };

    const schemaB = {
      fields: [
        {
          maxLength: 200,
          required: true,
          label_de: 'Name',
          label_en: 'Name',
          type: 'short_text' as const,
          id: 'q1',
        },
      ],
      version: 1,
    };

    const hashA = computeSchemaSha256(schemaA);
    const hashB = computeSchemaSha256(schemaB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);

    const hashChanged = computeSchemaSha256({
      ...schemaA,
      version: 2,
    });
    expect(hashChanged).not.toBe(hashA);
  });

  it('AC-3: rejects __proto__, constructor, and prototype payloads at top level and nested depths without mutating Object.prototype', () => {
    const snapshot = makeSnapshot();

    const protoTopLevel = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const constructorTopLevel = JSON.parse(
      '{"constructor":{"prototype":{"polluted":true}}}',
    ) as unknown;
    const prototypeTopLevel = JSON.parse('{"prototype":{"polluted":true}}') as unknown;
    const nestedGroupProto = JSON.parse(
      '{"timeline_items":[{"time":"14:00","title":"Ceremony","__proto__":{"polluted":true}}]}',
    ) as unknown;

    for (const mode of ['draft', 'submit'] as const) {
      for (const payload of [
        protoTopLevel,
        constructorTopLevel,
        prototypeTopLevel,
        nestedGroupProto,
      ]) {
        const res = validateQuestionnaireAnswers(snapshot, payload, mode);
        expect(res.valid).toBe(false);
        if (!res.valid) {
          expect(res.error).toBeInstanceOf(QuestionnaireAnswerValidationError);
          expect(res.issues.some((i) => i.code === 'PROTOTYPE_POLLUTION_KEY')).toBe(true);
        }
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      }
    }
  });

  it('AC-3: rejects unknown fieldId keys, section IDs, and non-object payloads in draft and submit modes', () => {
    const snapshot = makeSnapshot();

    for (const mode of ['draft', 'submit'] as const) {
      const unknownField = validateQuestionnaireAnswers(
        snapshot,
        { unknown_key: 'malicious' },
        mode,
      );
      expect(unknownField.valid).toBe(false);
      if (!unknownField.valid) {
        expect(unknownField.issues[0]?.code).toBe('UNKNOWN_FIELD');
        expect(unknownField.issues[0]?.fieldId).toBe('unknown_key');
      }

      const sectionAnswer = validateQuestionnaireAnswers(snapshot, { sec_1: 'text' }, mode);
      expect(sectionAnswer.valid).toBe(false);
      if (!sectionAnswer.valid) {
        expect(sectionAnswer.issues[0]?.code).toBe('UNKNOWN_FIELD');
      }

      const arrayPayload = validateQuestionnaireAnswers(snapshot, ['bad'], mode);
      expect(arrayPayload.valid).toBe(false);
    }
  });

  it('AC-3: validation.ts uses zero dynamic bracket indexing (obj[key])', () => {
    const sourcePath = path.resolve(process.cwd(), 'src/server/questionnaires/validation.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');
    expect(source).not.toMatch(/security\/detect-object-injection/);
    // Ensure no bracket property indexing with identifier variables like obj[key]
    expect(source).not.toMatch(/[a-zA-Z0-9_)\]]\[[a-zA-Z_][a-zA-Z0-9_]*\]/);
  });

  it('AC-4: allows valid partial answers in draft mode while still enforcing type, length, option, and cap rules', () => {
    const snapshot = makeSnapshot();

    const validDraft = validateQuestionnaireAnswers(
      snapshot,
      {
        couple_names: 'Emma & Liam',
        dietary_notes: 'One vegan guest.',
      },
      'draft',
    );
    expect(validDraft.valid).toBe(true);
    if (validDraft.valid) {
      expect(validDraft.answers).toEqual({
        couple_names: 'Emma & Liam',
        dietary_notes: 'One vegan guest.',
      });
    }

    // Over maxLength in draft mode fails
    const tooLongDraft = validateQuestionnaireAnswers(
      snapshot,
      { couple_names: 'A'.repeat(101) },
      'draft',
    );
    expect(tooLongDraft.valid).toBe(false);
    if (!tooLongDraft.valid) {
      expect(tooLongDraft.issues[0]?.code).toBe('MAX_LENGTH_EXCEEDED');
    }

    // Invalid option in draft mode fails
    const badOptionDraft = validateQuestionnaireAnswers(
      snapshot,
      { ceremony_type: { selected: 'nonexistent' } },
      'draft',
    );
    expect(badOptionDraft.valid).toBe(false);
    if (!badOptionDraft.valid) {
      expect(badOptionDraft.issues[0]?.code).toBe('INVALID_OPTION');
    }

    // Too many items in repeatable_group in draft mode fails
    const overMaxItems = validateQuestionnaireAnswers(
      snapshot,
      {
        timeline_items: [
          { time: '10:00', title: '1' },
          { time: '11:00', title: '2' },
          { time: '12:00', title: '3' },
          { time: '13:00', title: '4' },
        ],
      },
      'draft',
    );
    expect(overMaxItems.valid).toBe(false);
    if (!overMaxItems.valid) {
      expect(overMaxItems.issues[0]?.code).toBe('MAX_ITEMS');
    }

    // Invalid calendar date in draft mode fails
    const invalidDate = validateQuestionnaireAnswers(
      snapshot,
      { rehearsal_date: '2026-02-30' },
      'draft',
    );
    expect(invalidDate.valid).toBe(false);
    if (!invalidDate.valid) {
      expect(invalidDate.issues[0]?.code).toBe('INVALID_DATE');
    }

    // Unowned fileId rejected when validFileIds is provided
    const unownedFile = validateQuestionnaireAnswers(
      snapshot,
      { moodboard_files: [SAMPLE_FILE_ID_1] },
      'draft',
      { validFileIds: new Set([SAMPLE_FILE_ID_2]) },
    );
    expect(unownedFile.valid).toBe(false);
    if (!unownedFile.valid) {
      expect(unownedFile.issues[0]?.code).toBe('INVALID_FILE_ID');
    }
  });

  it('AC-4: enforces all required fields (including empty repeatable_group and file_upload) in submit mode and identifies missing field IDs', () => {
    const snapshot = makeSnapshot();

    const incompleteSubmit = validateQuestionnaireAnswers(
      snapshot,
      {
        couple_names: 'Emma & Liam',
        timeline_items: [],
        moodboard_files: [],
      },
      'submit',
      { validFileIds: new Set([SAMPLE_FILE_ID_1]) },
    );

    expect(incompleteSubmit.valid).toBe(false);
    if (!incompleteSubmit.valid) {
      expect(incompleteSubmit.missingFieldIds).toContain('ceremony_type');
      expect(incompleteSubmit.missingFieldIds).toContain('moments');
      expect(incompleteSubmit.missingFieldIds).toContain('first_look_time');
      expect(incompleteSubmit.missingFieldIds).toContain('timeline_items');
      expect(incompleteSubmit.missingFieldIds).toContain('moodboard_files');
      expect(incompleteSubmit.missingFieldIds).not.toContain('couple_names');
      expect(incompleteSubmit.missingFieldIds).not.toContain('dietary_notes');
    }

    // Complete valid submission succeeds
    const completeSubmit = assertValidQuestionnaireAnswers(
      snapshot,
      {
        couple_names: 'Emma & Liam',
        ceremony_type: { selected: '__other__', otherText: 'Elopement on boat' },
        moments: { selected: ['prep', 'ceremony'] },
        rehearsal_date: '2026-06-12',
        first_look_time: '15:30',
        timeline_items: [
          {
            time: '16:00',
            title: 'Ceremony',
            notes: 'Garden pavilion',
          },
        ],
        moodboard_files: [SAMPLE_FILE_ID_1],
      },
      'submit',
      { validFileIds: new Set([SAMPLE_FILE_ID_1]) },
    );

    expect(completeSubmit.couple_names).toBe('Emma & Liam');
    expect(completeSubmit.moodboard_files).toEqual([SAMPLE_FILE_ID_1]);
  });

  it('AC-3, AC-4: handles invalid schemas, type mismatches, choice/date/time/group/file edge cases, and assertValidQuestionnaireAnswers errors', () => {
    const snapshot = makeSnapshot();

    // Invalid schema snapshot
    const badSchemaRes = validateQuestionnaireAnswers({ invalid: true }, {}, 'draft');
    expect(badSchemaRes.valid).toBe(false);
    if (!badSchemaRes.valid) {
      expect(badSchemaRes.issues[0]?.code).toBe('INVALID_SCHEMA');
    }

    // assertValidQuestionnaireAnswers throws typed error
    expect(() => assertValidQuestionnaireAnswers(snapshot, { couple_names: 123 }, 'draft')).toThrow(
      QuestionnaireAnswerValidationError,
    );

    // Null/undefined field values in draft are skipped cleanly
    const nullDraft = validateQuestionnaireAnswers(
      snapshot,
      { couple_names: null, dietary_notes: undefined },
      'draft',
    );
    expect(nullDraft.valid).toBe(true);
    if (nullDraft.valid) {
      expect(nullDraft.answers).toEqual({});
    }

    // single_choice edge cases
    expect(validateQuestionnaireAnswers(snapshot, { ceremony_type: 'civil' }, 'draft').valid).toBe(
      false,
    );
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { ceremony_type: { selected: 'civil', extra: 1 } },
        'draft',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { ceremony_type: { selected: 42 } }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { ceremony_type: { selected: 'civil', otherText: 'x'.repeat(501) } },
        'draft',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { ceremony_type: { selected: '' } }, 'draft').valid,
    ).toBe(true);
    expect(
      validateQuestionnaireAnswers(snapshot, { ceremony_type: { selected: '' } }, 'submit').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { ceremony_type: { selected: '__other__', otherText: '   ' } },
        'submit',
      ).valid,
    ).toBe(false);

    // multi_choice edge cases
    expect(validateQuestionnaireAnswers(snapshot, { moments: 'prep' }, 'draft').valid).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { moments: { selected: 'prep' } }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { moments: { selected: ['prep'], otherText: 'nope' } },
        'draft',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { moments: { selected: [123] } }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { moments: { selected: ['invalid'] } }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { moments: { selected: ['prep', 'ceremony', 'party'] } },
        'draft',
      ).valid,
    ).toBe(false);
    const dedupMulti = validateQuestionnaireAnswers(
      snapshot,
      { moments: { selected: ['prep', 'prep'] } },
      'draft',
    );
    expect(dedupMulti.valid).toBe(true);
    if (dedupMulti.valid) {
      expect(dedupMulti.answers.moments).toEqual({ selected: ['prep'] });
    }

    // date & time edge cases
    expect(
      validateQuestionnaireAnswers(snapshot, { rehearsal_date: 20260101 }, 'draft').valid,
    ).toBe(false);
    expect(validateQuestionnaireAnswers(snapshot, { rehearsal_date: '' }, 'draft').valid).toBe(
      true,
    );
    expect(
      validateQuestionnaireAnswers(snapshot, { rehearsal_date: '2025-12-31' }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { rehearsal_date: '2028-01-01' }, 'draft').valid,
    ).toBe(false);
    expect(validateQuestionnaireAnswers(snapshot, { first_look_time: 1200 }, 'draft').valid).toBe(
      false,
    );
    expect(validateQuestionnaireAnswers(snapshot, { first_look_time: '' }, 'draft').valid).toBe(
      true,
    );
    expect(validateQuestionnaireAnswers(snapshot, { first_look_time: '' }, 'submit').valid).toBe(
      false,
    );
    expect(
      validateQuestionnaireAnswers(snapshot, { first_look_time: '25:00' }, 'draft').valid,
    ).toBe(false);

    // repeatable_group edge cases (including subField single_choice and unknown subField)
    expect(
      validateQuestionnaireAnswers(snapshot, { timeline_items: 'not-array' }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { timeline_items: ['not-object'] }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { timeline_items: [{ time: '10:00', title: 'Prep', unknownSub: 'x' }] },
        'draft',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { timeline_items: [{ time: '99:99', title: null }] },
        'draft',
      ).valid,
    ).toBe(false);

    // file_upload edge cases
    expect(
      validateQuestionnaireAnswers(snapshot, { moodboard_files: 'not-array' }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(snapshot, { moodboard_files: ['not-a-uuid'] }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        { moodboard_files: [SAMPLE_FILE_ID_1, SAMPLE_FILE_ID_1] },
        'draft',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        snapshot,
        {
          moodboard_files: [
            SAMPLE_FILE_ID_1,
            SAMPLE_FILE_ID_2,
            '01920000-0000-7000-8000-000000000903',
          ],
        },
        'draft',
      ).valid,
    ).toBe(false);
  });

  it('AC-4: validates repeatable_group single_choice sub-fields and minItems/minSelections constraints', () => {
    const customSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'single_other_off',
          type: 'single_choice',
          label_en: 'No Other',
          label_de: 'Kein Sonstiges',
          required: false,
          allowOther: false,
          options: [{ value: 'a', label_en: 'A', label_de: 'A' }],
        },
        {
          id: 'multi_min',
          type: 'multi_choice',
          label_en: 'Pick two',
          label_de: 'Zwei wählen',
          required: false,
          minSelections: 2,
          maxSelections: 3,
          allowOther: true,
          options: [
            { value: 'one', label_en: 'One', label_de: 'Eins' },
            { value: 'two', label_en: 'Two', label_de: 'Zwei' },
          ],
        },
        {
          id: 'req_date',
          type: 'date',
          label_en: 'Required Date',
          label_de: 'Pflichtdatum',
          required: true,
        },
        {
          id: 'shots',
          type: 'repeatable_group',
          presetKind: 'shot_list',
          label_en: 'Shots',
          label_de: 'Aufnahmen',
          required: false,
          minItems: 2,
          maxItems: 5,
          subFields: [
            {
              id: 'priority',
              type: 'single_choice',
              label_en: 'Priority',
              label_de: 'Priorität',
              required: true,
              allowOther: false,
              options: [
                { value: 'high', label_en: 'High', label_de: 'Hoch' },
                { value: 'low', label_en: 'Low', label_de: 'Niedrig' },
              ],
            },
            {
              id: 'at_time',
              type: 'time',
              label_en: 'Time',
              label_de: 'Uhrzeit',
              required: true,
            },
          ],
        },
      ],
    };

    // Disallowed otherText on single_other_off
    expect(
      validateQuestionnaireAnswers(
        customSchema,
        { single_other_off: { selected: 'a', otherText: 'forbidden' } },
        'draft',
      ).valid,
    ).toBe(false);

    // multi_min with 1 selection fails MIN_SELECTIONS in submit
    const minSelFail = validateQuestionnaireAnswers(
      customSchema,
      { req_date: '2026-06-01', multi_min: { selected: ['one'] } },
      'submit',
    );
    expect(minSelFail.valid).toBe(false);
    if (!minSelFail.valid) {
      expect(minSelFail.issues.some((i) => i.code === 'MIN_SELECTIONS')).toBe(true);
    }

    // multi_min with __other__ without otherText in submit fails
    expect(
      validateQuestionnaireAnswers(
        customSchema,
        { req_date: '2026-06-01', multi_min: { selected: ['one', '__other__'] } },
        'submit',
      ).valid,
    ).toBe(false);

    // req_date empty in submit fails
    expect(validateQuestionnaireAnswers(customSchema, { req_date: '' }, 'submit').valid).toBe(
      false,
    );

    // shots with 1 item when minItems=2 fails MIN_ITEMS in submit
    const minItemsFail = validateQuestionnaireAnswers(
      customSchema,
      {
        req_date: '2026-06-01',
        shots: [{ priority: 'high', at_time: '12:00' }],
      },
      'submit',
    );
    expect(minItemsFail.valid).toBe(false);
    if (!minItemsFail.valid) {
      expect(minItemsFail.issues.some((i) => i.code === 'MIN_ITEMS')).toBe(true);
    }

    // shots subField single_choice errors (non-string, invalid option, empty required in submit)
    expect(
      validateQuestionnaireAnswers(customSchema, { shots: [{ priority: 123 }] }, 'draft').valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(customSchema, { shots: [{ priority: 'invalid' }] }, 'draft')
        .valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(customSchema, { shots: [{ priority: '' }] }, 'draft').valid,
    ).toBe(true);
    expect(
      validateQuestionnaireAnswers(
        customSchema,
        {
          req_date: '2026-06-01',
          shots: [
            { priority: '', at_time: '12:00' },
            { priority: 'high', at_time: '13:00' },
          ],
        },
        'submit',
      ).valid,
    ).toBe(false);
    expect(
      validateQuestionnaireAnswers(
        customSchema,
        {
          req_date: '2026-06-01',
          shots: [{ priority: 'high' }, { priority: 'low', at_time: '14:00' }],
        },
        'submit',
      ).valid,
    ).toBe(false);

    // Valid full pass with customSchema
    const ok = validateQuestionnaireAnswers(
      customSchema,
      {
        req_date: '2026-06-01',
        multi_min: { selected: ['one', '__other__'], otherText: 'Documentary' },
        shots: [
          { priority: 'high', at_time: '12:00' },
          { priority: 'low', at_time: '14:00' },
        ],
      },
      'submit',
    );
    expect(ok.valid).toBe(true);
  });
});
