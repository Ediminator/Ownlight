import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  formatShootDateInTimezone,
  resolveShootLocalTimeToUtc,
  normalizeShootLocationName,
  buildTimelineSyncPreview,
} from '@/server/questionnaires/timeline-sync';

describe('TASK-0080: Questionnaires Shoot Timeline Sync Pure Logic (AC-6)', () => {
  const sampleTimelineSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen',
        required: true,
        maxLength: 150,
      },
      {
        id: 'day_timeline',
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Run of Show',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 40,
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
            maxLength: 200,
          },
          {
            id: 'location',
            type: 'short_text',
            label_en: 'Location',
            label_de: 'Ort',
            required: false,
            maxLength: 200,
          },
          {
            id: 'notes',
            type: 'long_text',
            label_en: 'Notes',
            label_de: 'Hinweise',
            required: false,
            maxLength: 500,
          },
        ],
      },
      {
        id: 'shot_list_groups',
        type: 'repeatable_group',
        presetKind: 'shot_list',
        label_en: 'Shot List',
        label_de: 'Gruppenfotos',
        required: false,
        minItems: 0,
        maxItems: 20,
        subFields: [
          {
            id: 'group_name',
            type: 'short_text',
            label_en: 'Group',
            label_de: 'Gruppe',
            required: true,
            maxLength: 150,
          },
        ],
      },
    ],
  };

  it('AC-6: resolves HH:MM against shoot.startsAt calendar date in Europe/Berlin across winter CET and summer CEST', () => {
    // Summer CEST (UTC+2)
    const summerShootStart = new Date('2026-07-18T11:00:00.000Z'); // 13:00 CEST in Berlin
    expect(formatShootDateInTimezone(summerShootStart, 'Europe/Berlin')).toBe('2026-07-18');
    const summerCeremonyUtc = resolveShootLocalTimeToUtc(
      summerShootStart,
      '14:30',
      'Europe/Berlin',
    );
    expect(summerCeremonyUtc.toISOString()).toBe('2026-07-18T12:30:00.000Z');

    // Winter CET (UTC+1)
    const winterShootStart = new Date('2026-12-12T10:00:00.000Z'); // 11:00 CET in Berlin
    expect(formatShootDateInTimezone(winterShootStart, 'Europe/Berlin')).toBe('2026-12-12');
    const winterCeremonyUtc = resolveShootLocalTimeToUtc(
      winterShootStart,
      '14:30',
      'Europe/Berlin',
    );
    expect(winterCeremonyUtc.toISOString()).toBe('2026-12-12T13:30:00.000Z');

    // DST transition day (Spring forward 2026-03-29: 02:00 -> 03:00 in Europe/Berlin)
    const dstSpringStart = new Date('2026-03-29T08:00:00.000Z');
    const postDstUtc = resolveShootLocalTimeToUtc(dstSpringStart, '16:00', 'Europe/Berlin');
    expect(postDstUtc.toISOString()).toBe('2026-03-29T14:00:00.000Z');
    const preDstUtc = resolveShootLocalTimeToUtc(dstSpringStart, '01:30', 'Europe/Berlin');
    expect(preDstUtc.toISOString()).toBe('2026-03-29T00:30:00.000Z');
  });

  it('AC-6: resolves shoot calendar date accurately in America/New_York even when UTC date has rolled to next day', () => {
    // 2026-06-16T02:00:00Z is 2026-06-15 22:00 EDT in America/New_York!
    const lateEveningNyUtc = new Date('2026-06-16T02:00:00.000Z');
    expect(formatShootDateInTimezone(lateEveningNyUtc, 'America/New_York')).toBe('2026-06-15');

    const sunsetPortraitUtc = resolveShootLocalTimeToUtc(
      lateEveningNyUtc,
      '19:45',
      'America/New_York',
    );
    // EDT is UTC-4 => 2026-06-15 19:45 EDT == 2026-06-15T23:45:00Z
    expect(sunsetPortraitUtc.toISOString()).toBe('2026-06-15T23:45:00.000Z');
  });

  it('AC-6: matches shoot_locations by normalized name, skips invalid rows, and ignores non-timeline repeatable groups', () => {
    expect(normalizeShootLocationName('  Orangerie   Schlossgarten  ')).toBe(
      'orangerie schlossgarten',
    );

    const previewAppend = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000601',
      schemaSnapshot: sampleTimelineSchema,
      submittedAnswers: {
        couple_names: 'Emma & Liam',
        day_timeline: [
          {
            time: '15:00',
            title: 'Ceremony',
            location: '  ORANGERIE  Schlossgarten ',
            notes: 'String quartet arrives 14:30',
          },
          {
            time: '13:30',
            title: 'First Look',
            location: 'Botanical Garden',
            notes: '',
          },
          {
            time: '25:99',
            title: 'Invalid Time Item',
          },
          {
            time: '18:00',
            title: '   ',
          },
          {
            time: '',
            title: 'Missing Time Item',
          },
        ],
        shot_list_groups: [{ group_name: 'Couple + Parents' }],
      },
      shoot: {
        id: '01920000-0000-7000-8000-000000000701',
        title: 'Wedding Day',
        startsAt: new Date('2026-07-18T10:00:00.000Z'),
        timezone: 'Europe/Berlin',
      },
      shootLocations: [
        {
          id: '01920000-0000-7000-8000-000000000801',
          name: 'Orangerie Schlossgarten',
        },
      ],
      existingTimelineItems: [
        { id: '01920000-0000-7000-8000-000000000901', order: 1 },
        { id: '01920000-0000-7000-8000-000000000902', order: 3 },
      ],
      mode: 'append',
    });

    expect(previewAppend.shootDate).toBe('2026-07-18');
    expect(previewAppend.existingCount).toBe(2);
    expect(previewAppend.existingCountToReplace).toBe(0);
    expect(previewAppend.itemsToInsert).toHaveLength(2);
    // Sorted chronologically: 13:30 before 15:00, order starts after maxExistingOrder (3) -> 4, 5
    expect(previewAppend.itemsToInsert[0]).toMatchObject({
      time: '13:30',
      title: 'First Look',
      locationId: null,
      locationName: 'Botanical Garden',
      order: 4,
    });
    expect(previewAppend.itemsToInsert[0]?.startsAt.toISOString()).toBe('2026-07-18T11:30:00.000Z');

    expect(previewAppend.itemsToInsert[1]).toMatchObject({
      time: '15:00',
      title: 'Ceremony',
      locationId: '01920000-0000-7000-8000-000000000801',
      matchedLocationName: 'Orangerie Schlossgarten',
      description: 'String quartet arrives 14:30',
      order: 5,
    });
    expect(previewAppend.itemsToInsert[1]?.startsAt.toISOString()).toBe('2026-07-18T13:00:00.000Z');

    expect(previewAppend.skippedRows).toEqual([
      {
        fieldId: 'day_timeline',
        rowIndex: 2,
        reason: 'INVALID_TIME',
        rawTime: '25:99',
        rawTitle: 'Invalid Time Item',
      },
      {
        fieldId: 'day_timeline',
        rowIndex: 3,
        reason: 'MISSING_TITLE',
        rawTime: '18:00',
        rawTitle: '',
      },
      {
        fieldId: 'day_timeline',
        rowIndex: 4,
        reason: 'MISSING_TIME',
        rawTime: '',
        rawTitle: 'Missing Time Item',
      },
    ]);

    const previewReplace = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000601',
      schemaSnapshot: sampleTimelineSchema,
      submittedAnswers: {
        day_timeline: [{ time: '15:00', title: 'Ceremony' }],
      },
      shoot: {
        id: '01920000-0000-7000-8000-000000000701',
        title: 'Wedding Day',
        startsAt: new Date('2026-07-18T10:00:00.000Z'),
        timezone: 'Europe/Berlin',
      },
      shootLocations: [],
      existingTimelineItems: [
        { id: '01920000-0000-7000-8000-000000000901', order: 1 },
        { id: '01920000-0000-7000-8000-000000000902', order: 3 },
      ],
      mode: 'replace_all',
    });

    expect(previewReplace.existingCountToReplace).toBe(2);
    expect(previewReplace.itemsToInsert[0]?.order).toBe(1);
  });

  it('AC-6: handles malformed rows, non-array answers, alternate locationName/description sub-fields, and invalid HH:MM error', () => {
    expect(() =>
      resolveShootLocalTimeToUtc(new Date('2026-07-18T10:00:00.000Z'), '99:99', 'Europe/Berlin'),
    ).toThrow(/Invalid 24-hour HH:MM time/);

    const altSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'alt_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Alt Timeline',
          label_de: 'Alt Ablauf',
          required: false,
          minItems: 0,
          maxItems: 10,
          subFields: [
            { id: 'slot', type: 'time', label_en: 'Slot', label_de: 'Zeit', required: true },
            {
              id: 'milestone',
              type: 'short_text',
              label_en: 'Milestone',
              label_de: 'Punkt',
              required: true,
              maxLength: 100,
            },
            {
              id: 'locationName',
              type: 'short_text',
              label_en: 'Location',
              label_de: 'Ort',
              required: false,
              maxLength: 100,
            },
            {
              id: 'description',
              type: 'long_text',
              label_en: 'Desc',
              label_de: 'Beschreibung',
              required: false,
              maxLength: 200,
            },
          ],
        },
      ],
    };

    const preview = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000602',
      schemaSnapshot: altSchema,
      submittedAnswers: {
        alt_timeline: [
          'not-an-object',
          {
            slot: '00:15',
            milestone: 'Midnight Sparklers',
            locationName: 'Courtyard',
            description: 'Sparklers outside',
          },
          {
            slot: '00:15',
            milestone: 'Same Time Backup',
          },
        ],
      },
      shoot: {
        id: '01920000-0000-7000-8000-000000000702',
        title: 'Evening Shoot',
        startsAt: new Date('2026-07-18T12:00:00.000Z'),
        timezone: 'UTC',
      },
      shootLocations: [
        { id: '01920000-0000-7000-8000-000000000802', name: 'Courtyard' },
        { id: '01920000-0000-7000-8000-000000000803', name: 'Courtyard' },
      ],
      existingTimelineItems: [],
      mode: 'append',
    });

    expect(preview.skippedRows).toEqual([
      { fieldId: 'alt_timeline', rowIndex: 0, reason: 'INVALID_ROW' },
    ]);
    expect(preview.itemsToInsert).toHaveLength(2);
    expect(preview.itemsToInsert[0]).toMatchObject({
      time: '00:15',
      title: 'Midnight Sparklers',
      locationId: '01920000-0000-7000-8000-000000000802',
      description: 'Sparklers outside',
    });

    const emptyPreview = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000602',
      schemaSnapshot: altSchema,
      submittedAnswers: null,
      shoot: {
        id: '01920000-0000-7000-8000-000000000702',
        title: 'Evening Shoot',
        startsAt: new Date('2026-07-18T12:00:00.000Z'),
        timezone: 'UTC',
      },
      shootLocations: [],
      existingTimelineItems: [],
      mode: 'append',
    });
    expect(emptyPreview.itemsToInsert).toEqual([]);

    // Custom sub-field schema with no location or notes fields & non-array answer value
    const minimalSubSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'min_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Min',
          label_de: 'Min',
          required: false,
          minItems: 0,
          maxItems: 10,
          subFields: [
            { id: 't', type: 'time', label_en: 'T', label_de: 'T', required: true },
            {
              id: 'name',
              type: 'short_text',
              label_en: 'N',
              label_de: 'N',
              required: true,
              maxLength: 100,
            },
            {
              id: 'extra',
              type: 'long_text',
              label_en: 'E',
              label_de: 'E',
              required: false,
              maxLength: 200,
            },
          ],
        },
      ],
    };
    const minPreview = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000603',
      schemaSnapshot: minimalSubSchema,
      submittedAnswers: {
        min_timeline: [{ t: '10:00', name: 'Arrival', extra: 'Side entrance', location: 'Lobby' }],
      },
      shoot: {
        id: '01920000-0000-7000-8000-000000000703',
        title: 'Min Shoot',
        startsAt: new Date('2026-07-18T12:00:00.000Z'),
        timezone: 'Europe/Berlin',
      },
      shootLocations: [{ id: '01920000-0000-7000-8000-000000000804', name: 'Lobby' }],
      existingTimelineItems: [],
      mode: 'append',
    });
    expect(minPreview.itemsToInsert[0]).toMatchObject({
      title: 'Arrival',
      description: 'Side entrance',
      locationId: '01920000-0000-7000-8000-000000000804',
    });

    const nonArrayPreview = buildTimelineSyncPreview({
      questionnaireId: '01920000-0000-7000-8000-000000000603',
      schemaSnapshot: minimalSubSchema,
      submittedAnswers: { min_timeline: 'invalid-non-array' },
      shoot: {
        id: '01920000-0000-7000-8000-000000000703',
        title: 'Min Shoot',
        startsAt: new Date('2026-07-18T12:00:00.000Z'),
        timezone: 'Europe/Berlin',
      },
      shootLocations: [],
      existingTimelineItems: [],
      mode: 'append',
    });
    expect(nonArrayPreview.itemsToInsert).toEqual([]);
  });
});
