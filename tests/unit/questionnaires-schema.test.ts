import { describe, it, expect } from 'vitest';
import {
  questionnaireFormSchema,
  FORBIDDEN_QUESTIONNAIRE_KEYS,
  ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES,
} from '@/lib/questionnaires/schema';

function makeValidFullForm() {
  return {
    version: 1,
    fields: [
      {
        id: 'sec_overview',
        type: 'section' as const,
        title_en: 'Wedding Overview',
        title_de: 'Hochzeitsüberblick',
        description_en: 'Basic ceremony and reception details.',
        description_de: 'Grundlegende Details zu Trauung und Feier.',
      },
      {
        id: 'couple_names',
        type: 'short_text' as const,
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 150,
        placeholder_en: 'e.g. Emma & Liam',
        placeholder_de: 'z. B. Emma & Liam',
      },
      {
        id: 'special_notes',
        type: 'long_text' as const,
        label_en: 'Accessibility & Dietary Notes',
        label_de: 'Hinweise zu Barrierefreiheit & Ernährung',
        required: false,
        maxLength: 2000,
      },
      {
        id: 'ceremony_style',
        type: 'single_choice' as const,
        label_en: 'Ceremony Style',
        label_de: 'Art der Trauung',
        required: true,
        allowOther: true,
        options: [
          { value: 'civil', label_en: 'Civil Ceremony', label_de: 'Standesamtlich' },
          { value: 'outdoor', label_en: 'Outdoor / Garden', label_de: 'Freie Trauung im Freien' },
        ],
      },
      {
        id: 'coverage_focus',
        type: 'multi_choice' as const,
        label_en: 'Priority Moments',
        label_de: 'Wichtige Programmpunkte',
        required: true,
        minSelections: 1,
        maxSelections: 3,
        allowOther: true,
        options: [
          { value: 'getting_ready', label_en: 'Getting Ready', label_de: 'Getting Ready' },
          { value: 'first_look', label_en: 'First Look', label_de: 'First Look' },
          { value: 'speeches', label_en: 'Speeches', label_de: 'Reden' },
        ],
      },
      {
        id: 'rehearsal_date',
        type: 'date' as const,
        label_en: 'Rehearsal Date',
        label_de: 'Proben-Datum',
        required: false,
        minDate: '2026-01-01',
        maxDate: '2028-12-31',
      },
      {
        id: 'sunset_portrait_time',
        type: 'time' as const,
        label_en: 'Sunset Portrait Slot',
        label_de: 'Uhrzeit für Sonnenuntergangs-Portraits',
        required: true,
        stepMinutes: 15,
      },
      {
        id: 'day_timeline',
        type: 'repeatable_group' as const,
        presetKind: 'timeline' as const,
        label_en: 'Wedding Day Timeline',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 40,
        subFields: [
          {
            id: 'time',
            type: 'time' as const,
            label_en: 'Time',
            label_de: 'Uhrzeit',
            required: true,
          },
          {
            id: 'title',
            type: 'short_text' as const,
            label_en: 'Event',
            label_de: 'Programmpunkt',
            required: true,
            maxLength: 200,
          },
          {
            id: 'location',
            type: 'short_text' as const,
            label_en: 'Location',
            label_de: 'Ort',
            required: false,
            maxLength: 200,
          },
          {
            id: 'category',
            type: 'single_choice' as const,
            label_en: 'Category',
            label_de: 'Kategorie',
            required: false,
            options: [
              { value: 'prep', label_en: 'Preparation', label_de: 'Vorbereitung' },
              { value: 'ceremony', label_en: 'Ceremony', label_de: 'Trauung' },
            ],
          },
        ],
      },
      {
        id: 'shot_list_groups',
        type: 'repeatable_group' as const,
        presetKind: 'shot_list' as const,
        label_en: 'Family Shot List',
        label_de: 'Familien-Wunschliste',
        required: false,
        minItems: 0,
        maxItems: 30,
        subFields: [
          {
            id: 'group_name',
            type: 'short_text' as const,
            label_en: 'Group Name',
            label_de: 'Gruppenname',
            required: true,
            maxLength: 150,
          },
          {
            id: 'notes',
            type: 'long_text' as const,
            label_en: 'People & Notes',
            label_de: 'Personen & Hinweise',
            required: false,
            maxLength: 500,
          },
        ],
      },
      {
        id: 'custom_vendors',
        type: 'repeatable_group' as const,
        presetKind: 'custom' as const,
        label_en: 'Key Vendors',
        label_de: 'Wichtige Dienstleister',
        required: false,
        minItems: 0,
        maxItems: 15,
        subFields: [
          {
            id: 'vendor_role',
            type: 'short_text' as const,
            label_en: 'Role',
            label_de: 'Rolle',
            required: true,
            maxLength: 100,
          },
        ],
      },
      {
        id: 'venue_floorplan',
        type: 'file_upload' as const,
        label_en: 'Venue Floorplan or Moodboard',
        label_de: 'Raumplan oder Moodboard',
        required: false,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const,
        maxFiles: 5,
        maxFileSizeMb: 10,
      },
    ],
  };
}

describe('Questionnaires Isomorphic Form Schema Unit Tests (TASK-0077)', () => {
  it('AC-2: accepts valid bilingual definitions across all 9 field types and repeatable presets', () => {
    const parsed = questionnaireFormSchema.safeParse(makeValidFullForm());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.version).toBe(1);
      expect(parsed.data.fields).toHaveLength(11);
    }
    expect(ALLOWED_QUESTIONNAIRE_UPLOAD_MIME_TYPES).toEqual([
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
    ]);
  });

  it('AC-2: rejects duplicate field IDs with a Zod validation error', () => {
    const form = makeValidFullForm();
    const first = form.fields.at(1);
    const second = form.fields.at(2);
    if (!first || !second) throw new Error('Test fixture invalid');
    const duplicateForm = {
      ...form,
      fields: [first, { ...second, id: first.id }],
    };

    const parsed = questionnaireFormSchema.safeParse(duplicateForm);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.message.toLowerCase().includes('duplicate'))).toBe(
        true,
      );
    }
  });

  it('AC-2: rejects disallowed file_upload MIME types such as image/svg+xml and text/html', () => {
    for (const badMime of ['image/svg+xml', 'text/html', 'application/javascript']) {
      const parsed = questionnaireFormSchema.safeParse({
        version: 1,
        fields: [
          {
            id: 'bad_upload',
            type: 'file_upload',
            label_en: 'Upload',
            label_de: 'Hochladen',
            allowedMimeTypes: [badMime],
            maxFiles: 2,
            maxFileSizeMb: 5,
          },
        ],
      });
      expect(parsed.success).toBe(false);
    }
  });

  it('AC-2: rejects file_upload exceeding maxFileSizeMb > 10 or maxFiles > 10', () => {
    const overSize = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'huge_upload',
          type: 'file_upload',
          label_en: 'Upload',
          label_de: 'Hochladen',
          allowedMimeTypes: ['application/pdf'],
          maxFiles: 3,
          maxFileSizeMb: 11,
        },
      ],
    });
    expect(overSize.success).toBe(false);

    const overCount = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'many_upload',
          type: 'file_upload',
          label_en: 'Upload',
          label_de: 'Hochladen',
          allowedMimeTypes: ['image/jpeg'],
          maxFiles: 11,
          maxFileSizeMb: 5,
        },
      ],
    });
    expect(overCount.success).toBe(false);
  });

  it('AC-2: rejects reserved prototype-pollution keys (__proto__, constructor, prototype) in field IDs, sub-field IDs, option values, and strict objects', () => {
    for (const forbiddenKey of FORBIDDEN_QUESTIONNAIRE_KEYS) {
      const badFieldId = questionnaireFormSchema.safeParse({
        version: 1,
        fields: [
          {
            id: forbiddenKey,
            type: 'short_text',
            label_en: 'Test',
            label_de: 'Test',
          },
        ],
      });
      expect(badFieldId.success).toBe(false);

      const badSubFieldId = questionnaireFormSchema.safeParse({
        version: 1,
        fields: [
          {
            id: 'group_1',
            type: 'repeatable_group',
            presetKind: 'custom',
            label_en: 'Group',
            label_de: 'Gruppe',
            minItems: 0,
            maxItems: 5,
            subFields: [
              {
                id: forbiddenKey,
                type: 'short_text',
                label_en: 'Sub',
                label_de: 'Unterfeld',
              },
            ],
          },
        ],
      });
      expect(badSubFieldId.success).toBe(false);

      const badOptionValue = questionnaireFormSchema.safeParse({
        version: 1,
        fields: [
          {
            id: 'choice_1',
            type: 'single_choice',
            label_en: 'Choice',
            label_de: 'Auswahl',
            options: [{ value: forbiddenKey, label_en: 'Opt', label_de: 'Opt' }],
          },
        ],
      });
      expect(badOptionValue.success).toBe(false);
    }

    const pollutedTopLevel = JSON.parse(
      '{"version":1,"__proto__":{"polluted":true},"fields":[{"id":"name","type":"short_text","label_en":"Name","label_de":"Name"}]}',
    ) as unknown;
    expect(questionnaireFormSchema.safeParse(pollutedTopLevel).success).toBe(false);
  });

  it('AC-2: rejects inconsistent bounds (minItems > maxItems, minSelections > maxSelections, minDate > maxDate, invalid calendar date, extra strict properties)', () => {
    const badGroup = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'grp',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Group',
          label_de: 'Gruppe',
          minItems: 5,
          maxItems: 2,
          subFields: [{ id: 'title', type: 'short_text', label_en: 'Title', label_de: 'Titel' }],
        },
      ],
    });
    expect(badGroup.success).toBe(false);

    const badMulti = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'multi',
          type: 'multi_choice',
          label_en: 'Multi',
          label_de: 'Mehrfach',
          minSelections: 3,
          maxSelections: 1,
          options: [
            { value: 'a', label_en: 'A', label_de: 'A' },
            { value: 'b', label_en: 'B', label_de: 'B' },
          ],
        },
      ],
    });
    expect(badMulti.success).toBe(false);

    const badDateRange = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'dt',
          type: 'date',
          label_en: 'Date',
          label_de: 'Datum',
          minDate: '2026-10-01',
          maxDate: '2026-09-01',
        },
      ],
    });
    expect(badDateRange.success).toBe(false);

    const badExtraKey = questionnaireFormSchema.safeParse({
      version: 1,
      extraUnknownKey: 'nope',
      fields: [
        {
          id: 'txt',
          type: 'short_text',
          label_en: 'Text',
          label_de: 'Text',
        },
      ],
    });
    expect(badExtraKey.success).toBe(false);

    // Invalid calendar dates (bad format, month 13, Feb 30)
    for (const badDate of ['2026/02/01', '2026-13-01', '2026-02-30', '2026-01-32']) {
      const parsedBadDate = questionnaireFormSchema.safeParse({
        version: 1,
        fields: [
          {
            id: 'dt_bad',
            type: 'date',
            label_en: 'Date',
            label_de: 'Datum',
            minDate: badDate,
          },
        ],
      });
      expect(parsedBadDate.success).toBe(false);
    }

    // Duplicate option values, duplicate subField IDs, duplicate allowedMimeTypes
    const dupOptions = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'sc',
          type: 'single_choice',
          label_en: 'Choice',
          label_de: 'Auswahl',
          options: [
            { value: 'same', label_en: 'One', label_de: 'Eins' },
            { value: 'same', label_en: 'Two', label_de: 'Zwei' },
          ],
        },
      ],
    });
    expect(dupOptions.success).toBe(false);

    const dupSubFields = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'grp_dup',
          type: 'repeatable_group',
          presetKind: 'custom',
          label_en: 'Group',
          label_de: 'Gruppe',
          subFields: [
            { id: 'dup', type: 'short_text', label_en: 'A', label_de: 'A' },
            {
              id: 'dup',
              type: 'single_choice',
              label_en: 'B',
              label_de: 'B',
              options: [
                { value: 'x', label_en: 'X', label_de: 'X' },
                { value: 'x', label_en: 'X2', label_de: 'X2' },
              ],
            },
          ],
        },
      ],
    });
    expect(dupSubFields.success).toBe(false);

    const dupMimes = questionnaireFormSchema.safeParse({
      version: 1,
      fields: [
        {
          id: 'up_dup',
          type: 'file_upload',
          label_en: 'Upload',
          label_de: 'Upload',
          allowedMimeTypes: ['image/png', 'image/png'],
        },
      ],
    });
    expect(dupMimes.success).toBe(false);
  });
});
