import { describe, it, expect, vi } from 'vitest';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFArray } from 'pdf-lib';

vi.mock('server-only', () => ({}));

import {
  renderQuestionnairePdf,
  renderQuestionnaireMarkdown,
  renderQuestionnaireJson,
  type QuestionnaireExportData,
} from '@/server/questionnaires/export-answers';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';

const CP1252_MAP = new Map<number, string>([
  [0x80, '€'],
  [0x82, '‚'],
  [0x83, 'ƒ'],
  [0x84, '„'],
  [0x85, '…'],
  [0x86, '†'],
  [0x87, '‡'],
  [0x88, 'ˆ'],
  [0x89, '‰'],
  [0x8a, 'Š'],
  [0x8b, '‹'],
  [0x8c, 'Œ'],
  [0x8e, 'Ž'],
  [0x91, '‘'],
  [0x92, '’'],
  [0x93, '“'],
  [0x94, '”'],
  [0x95, '•'],
  [0x96, '–'],
  [0x97, '—'],
  [0x98, '˜'],
  [0x99, '™'],
  [0x9a, 'š'],
  [0x9b, '›'],
  [0x9c, 'œ'],
  [0x9e, 'ž'],
  [0x9f, 'Ÿ'],
]);

function decodeWinAnsiBytes(bytes: number[]): string {
  return bytes
    .map((b) => {
      if (b >= 0x80 && b <= 0x9f) {
        return CP1252_MAP.get(b) ?? '?';
      }
      return String.fromCharCode(b);
    })
    .join('');
}

async function extractPdfTextPerPage(pdfBuffer: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdfBuffer);
  const pages = doc.getPages();
  const pageTexts: string[] = [];

  for (const page of pages) {
    const contents = page.node.get(PDFName.of('Contents'));
    const streamRefs: unknown[] = [];

    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        streamRefs.push(contents.get(i));
      }
    } else if (contents) {
      streamRefs.push(contents);
    }

    let combinedStreamText = '';
    for (const ref of streamRefs) {
      const obj = doc.context.lookup(ref as never);
      if (obj instanceof PDFRawStream) {
        const inflated = zlib.inflateSync(obj.contents).toString('latin1');
        combinedStreamText += inflated + '\n';
      }
    }

    const decodedSegments: string[] = [];
    const hexTjRegex = /<([0-9A-Fa-f]+)>\s*Tj/g;
    let match: RegExpExecArray | null = hexTjRegex.exec(combinedStreamText);
    while (match !== null) {
      const hex = match[1] ?? '';
      const bytes: number[] = [];
      for (let i = 0; i < hex.length; i += 2) {
        bytes.push(parseInt(hex.slice(i, i + 2), 16));
      }
      decodedSegments.push(decodeWinAnsiBytes(bytes));
      match = hexTjRegex.exec(combinedStreamText);
    }

    pageTexts.push(decodedSegments.join('\n'));
  }

  return pageTexts;
}

function buildSampleExportData(
  overrides: Partial<QuestionnaireExportData> = {},
): QuestionnaireExportData {
  const timelineRows = Array.from({ length: 22 }, (_, i) => ({
    time: `${String(9 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`,
    title: `Programmpunkt ${String(i + 1)}: Großer Empfang & Sektempfang (€500 Budget)`,
    location: `Schloßgarten München — Saal ${String(i + 1)}`,
    notes: 'Bitte Gruppenfoto vor der alten Eiche für die Gäste einplanen.',
  }));

  const schemaSnapshot: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'sec_overview',
        type: 'section',
        title_en: 'General Overview',
        title_de: 'Allgemeine Übersicht',
        description_en: 'Key event details for shoot day.',
        description_de: 'Wichtige Details für den Hochzeitstag.',
      },
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Brautpaares',
        required: true,
        maxLength: 200,
      },
      {
        id: 'ceremony_style',
        type: 'single_choice',
        label_en: 'Ceremony Style',
        label_de: 'Trauungsart',
        required: true,
        options: [
          { value: 'outdoor', label_en: 'Outdoor Garden', label_de: 'Freie Trauung im Grünen' },
          { value: 'church', label_en: 'Church', label_de: 'Kirchliche Trauung' },
        ],
        allowOther: true,
      },
      {
        id: 'coverage_focus',
        type: 'multi_choice',
        label_en: 'Priority Moments',
        label_de: 'Schwerpunkte',
        required: false,
        options: [
          { value: 'candids', label_en: 'Candid Moments', label_de: 'Ungestellte Momente' },
          { value: 'details', label_en: 'Details & Decor', label_de: 'Dekoration & Details' },
        ],
        allowOther: true,
      },
      {
        id: 'pre_shoot_date',
        type: 'date',
        label_en: 'Rehearsal Date',
        label_de: 'Probetermin',
        required: false,
      },
      {
        id: 'sunset_time',
        type: 'time',
        label_en: 'Sunset Portrait Slot',
        label_de: 'Sonnenuntergangs-Zeitfenster',
        required: false,
      },
      {
        id: 'day_timeline',
        type: 'repeatable_group',
        presetKind: 'timeline',
        label_en: 'Wedding Day Timeline',
        label_de: 'Tagesablauf',
        required: true,
        minItems: 1,
        maxItems: 50,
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
            label_en: 'Activity',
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
            label_de: 'Notizen',
            required: false,
            maxLength: 500,
          },
        ],
      },
      {
        id: 'venue_floorplans',
        type: 'file_upload',
        label_en: 'Venue Floorplans',
        label_de: 'Lagepläne & Grundrisse',
        required: false,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
        maxFiles: 5,
        maxFileSizeMb: 10,
      },
    ],
  };

  const fileId = '01930000-0000-7000-8000-000000000901';

  return {
    questionnaire: {
      id: '01930000-0000-7000-8000-000000000801',
      title: 'Hochzeits-Tagesablauf & Shot List — Müller & Weiß',
      description: 'Bitte füllen Sie die Zeiten präzise aus (Budget-Hinweis: 1.500 €).',
      locale: 'de',
      status: 'completed',
      dueAt: new Date('2026-08-01T12:00:00.000Z'),
      submittedAt: new Date('2026-07-15T10:30:00.000Z'),
      createdAt: new Date('2026-07-01T09:00:00.000Z'),
      schemaSnapshot,
    },
    project: {
      id: '01930000-0000-7000-8000-000000000701',
      title: 'Hochzeit Müller & Weiß (München)',
      projectTypeKey: 'wedding',
      primaryShootStartsAt: new Date('2026-08-15T10:00:00.000Z'),
      primaryShootTimezone: 'Europe/Berlin',
    },
    client: {
      id: '01930000-0000-7000-8000-000000000601',
      displayName: 'Bärbel & Jürgen Weiß',
    },
    studio: {
      studioName: 'Lichtstärke Fotografie Studio',
      studioEmail: 'studio@example.com',
      studioPhone: '+49 89 000000',
    },
    answers: {
      couple_names: 'Bärbel & Jürgen Weiß',
      ceremony_style: { selected: 'outdoor' },
      coverage_focus: {
        selected: ['candids', '__other__'],
        otherText: 'Überraschungseinlage für €200',
      },
      pre_shoot_date: '2026-08-10',
      sunset_time: '20:15',
      day_timeline: timelineRows,
      venue_floorplans: [fileId],
    },
    files: [
      {
        id: fileId,
        fieldId: 'venue_floorplans',
        originalFilename: 'schlossgarten-lageplan.pdf',
        mimeType: 'application/pdf',
        byteSize: 245760,
        sha256: 'a'.repeat(64),
        exifStripped: false,
        createdAt: new Date('2026-07-14T15:00:00.000Z'),
      },
    ],
    ...overrides,
  };
}

describe('TASK-0081: Pure-JS Shoot-Day Export Engine Unit Tests (AC-5)', () => {
  it('AC-5: renderQuestionnairePdf produces deterministic multi-page PDF with German ä/ö/ü/ß/€, running headers/footers, repeatable tables, and attachment list', async () => {
    const data = buildSampleExportData();
    const fixedDate = new Date('2026-07-15T12:00:00.000Z');

    const pdfA = await renderQuestionnairePdf(data, fixedDate);
    const pdfB = await renderQuestionnairePdf(data, fixedDate);

    expect(Buffer.isBuffer(pdfA)).toBe(true);
    expect(pdfA.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfA.equals(pdfB)).toBe(true);

    const pageTexts = await extractPdfTextPerPage(pdfA);
    expect(pageTexts.length).toBeGreaterThanOrEqual(2);

    const totalPages = pageTexts.length;
    pageTexts.forEach((text, idx) => {
      expect(text).toContain('Lichtstärke Fotografie Studio');
      expect(text).toContain(`Seite ${String(idx + 1)} von ${String(totalPages)}`);
    });

    const fullText = pageTexts.join('\n');
    const normalizedText = fullText.replaceAll(/\s+/g, ' ');
    expect(normalizedText).toContain('Hochzeits-Tagesablauf & Shot List');
    expect(normalizedText).toContain('Bärbel & Jürgen Weiß');
    expect(normalizedText).toContain('Freie Trauung im Grünen');
    expect(normalizedText).toContain('Ungestellte Momente');
    expect(normalizedText).toContain('Überraschungseinlage für €200');
    expect(normalizedText).toContain('Programmpunkt 1: Großer Empfang & Sektempfang (€500 Budget)');
    expect(normalizedText).toContain(
      'Programmpunkt 22: Großer Empfang & Sektempfang (€500 Budget)',
    );
    expect(normalizedText).toContain('schlossgarten-lageplan.pdf');
  });

  it('AC-5: renderQuestionnairePdf handles English locale and safely strips unsupported non-WinAnsi glyphs without throwing', async () => {
    const data = buildSampleExportData({
      questionnaire: {
        ...buildSampleExportData().questionnaire,
        locale: 'en',
        title: 'Wedding Day Shot List → Confirmed ✓',
      },
      answers: {
        ...buildSampleExportData().answers,
        couple_names: 'Emma & Liam 💍',
      },
    });

    const pdf = await renderQuestionnairePdf(data, new Date('2026-07-15T12:00:00.000Z'));
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const pageTexts = await extractPdfTextPerPage(pdf);
    expect(pageTexts[0]).toContain(`Page 1 of ${String(pageTexts.length)}`);
    const fullText = pageTexts.join('\n');
    expect(fullText).toContain('General Overview');
    expect(fullText).toContain('Outdoor Garden');
    expect(fullText).toContain('Emma & Liam');
  });

  it('AC-5: renderQuestionnaireMarkdown formats sections, localized choice labels, repeatable Markdown tables, and attachments cleanly', () => {
    const deData = buildSampleExportData();
    const mdDe = renderQuestionnaireMarkdown(deData, new Date('2026-07-15T12:00:00.000Z'));

    expect(mdDe).toContain('# Hochzeits-Tagesablauf & Shot List — Müller & Weiß');
    expect(mdDe).toContain('## Allgemeine Übersicht');
    expect(mdDe).toContain('**Namen des Brautpaares:** Bärbel & Jürgen Weiß');
    expect(mdDe).toContain('**Trauungsart:** Freie Trauung im Grünen');
    expect(mdDe).toContain('Überraschungseinlage für €200');
    expect(mdDe).toContain('| Uhrzeit | Programmpunkt | Ort | Notizen |');
    expect(mdDe).toContain(
      '| 09:00 | Programmpunkt 1: Großer Empfang & Sektempfang (€500 Budget) |',
    );
    expect(mdDe).toContain('schlossgarten-lageplan.pdf');

    const enData = buildSampleExportData({
      questionnaire: {
        ...deData.questionnaire,
        locale: 'en',
      },
    });
    const mdEn = renderQuestionnaireMarkdown(enData, new Date('2026-07-15T12:00:00.000Z'));
    expect(mdEn).toContain('## General Overview');
    expect(mdEn).toContain('| Time | Activity | Location | Notes |');
    expect(mdEn).toContain('Outdoor Garden');
  });

  it('AC-5: renderQuestionnaireJson produces structured JSON with localized field labels, repeatable rows, and attachments without sensitive internals', () => {
    const data = buildSampleExportData();
    const jsonRaw = renderQuestionnaireJson(data, new Date('2026-07-15T12:00:00.000Z'));
    const parsed = JSON.parse(jsonRaw) as Record<string, unknown>;

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.exportedAt).toBe('2026-07-15T12:00:00.000Z');
    expect((parsed.questionnaire as Record<string, unknown>).title).toBe(
      'Hochzeits-Tagesablauf & Shot List — Müller & Weiß',
    );
    expect((parsed.client as Record<string, unknown>).displayName).toBe('Bärbel & Jürgen Weiß');

    const fields = parsed.fields as Record<string, unknown>[];
    const coupleField = fields.find((f) => f.id === 'couple_names');
    expect(coupleField?.label).toBe('Namen des Brautpaares');
    expect(coupleField?.displayValue).toBe('Bärbel & Jürgen Weiß');

    const timelineField = fields.find((f) => f.id === 'day_timeline');
    expect(timelineField?.type).toBe('repeatable_group');
    expect((timelineField?.rows as unknown[]).length).toBe(22);

    const attachments = parsed.attachments as Record<string, unknown>[];
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.originalFilename).toBe('schlossgarten-lageplan.pdf');
    expect(jsonRaw).not.toContain('tokenHash');
    expect(jsonRaw).not.toContain('tokenEncrypted');
    expect(jsonRaw).not.toContain('internalNotes');
    expect(jsonRaw).not.toContain('storageKey');
  });

  it('AC-5: renderQuestionnairePdf, Markdown, and JSON handle empty/unanswered fields, single_choice repeatable subfields, and zero attachments cleanly', async () => {
    const base = buildSampleExportData();
    const emptyData: QuestionnaireExportData = {
      ...base,
      questionnaire: {
        ...base.questionnaire,
        locale: 'en',
        status: 'draft',
        description: null,
        dueAt: null,
        submittedAt: null,
        schemaSnapshot: {
          version: 1,
          fields: [
            {
              id: 'sec_empty',
              type: 'section',
              title_en: 'Empty Section',
              title_de: 'Leerer Abschnitt',
            },
            {
              id: 'short_q',
              type: 'short_text',
              label_en: 'Short Q',
              label_de: 'Kurze Frage',
              required: false,
              maxLength: 100,
            },
            {
              id: 'single_q',
              type: 'single_choice',
              label_en: 'Single Q',
              label_de: 'Einzelauswahl',
              required: false,
              options: [{ value: 'a', label_en: 'Option A', label_de: 'Option A' }],
              allowOther: true,
            },
            {
              id: 'multi_q',
              type: 'multi_choice',
              label_en: 'Multi Q',
              label_de: 'Mehrfachauswahl',
              required: false,
              options: [{ value: 'x', label_en: 'Choice X', label_de: 'Auswahl X' }],
              allowOther: false,
            },
            {
              id: 'shots',
              type: 'repeatable_group',
              presetKind: 'shot_list',
              label_en: 'Shot List',
              label_de: 'Fotomotive',
              required: false,
              minItems: 0,
              maxItems: 10,
              subFields: [
                {
                  id: 'group_name',
                  type: 'short_text',
                  label_en: 'Group',
                  label_de: 'Gruppe',
                  required: true,
                  maxLength: 100,
                },
                {
                  id: 'priority',
                  type: 'single_choice',
                  label_en: 'Priority',
                  label_de: 'Priorität',
                  required: false,
                  options: [{ value: 'must', label_en: 'Must Have', label_de: 'Muss' }],
                  allowOther: false,
                },
              ],
            },
            {
              id: 'empty_shots',
              type: 'repeatable_group',
              presetKind: 'custom',
              label_en: 'Optional Rows',
              label_de: 'Optionale Zeilen',
              required: false,
              minItems: 0,
              maxItems: 10,
              subFields: [
                {
                  id: 'note',
                  type: 'long_text',
                  label_en: 'Note',
                  label_de: 'Notiz',
                  required: false,
                  maxLength: 200,
                },
              ],
            },
            {
              id: 'files_q',
              type: 'file_upload',
              label_en: 'Moodboard',
              label_de: 'Moodboard',
              required: false,
              allowedMimeTypes: ['image/jpeg'],
              maxFiles: 2,
              maxFileSizeMb: 5,
            },
          ],
        },
      },
      project: {
        ...base.project,
        primaryShootStartsAt: null,
        primaryShootTimezone: null,
      },
      answers: {
        single_q: { selected: '__other__' },
        multi_q: { selected: [] },
        shots: [
          { group_name: 'Family', priority: 'must' },
          { group_name: 'Friends', priority: { selected: 'must' } },
        ],
      },
      files: [],
    };

    const pdf = await renderQuestionnairePdf(emptyData, new Date('2026-07-15T12:00:00.000Z'));
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const text = (await extractPdfTextPerPage(pdf)).join('\n');
    expect(text).toContain('Not answered');
    expect(text).toContain('No entries recorded.');
    expect(text).toContain('No files uploaded.');
    expect(text).toContain('Must Have');

    const md = renderQuestionnaireMarkdown(emptyData, new Date('2026-07-15T12:00:00.000Z'));
    expect(md).toContain('No entries recorded.');
    expect(md).toContain('No files uploaded.');
    expect(md).toContain('| Family | Must Have |');

    const json = JSON.parse(
      renderQuestionnaireJson(emptyData, new Date('2026-07-15T12:00:00.000Z')),
    ) as Record<string, unknown>;
    expect(json.attachments).toEqual([]);
  });

  it('AC-5: handles German empty states, MiB attachment sizes, long unbroken tokens, and fallback option values cleanly', async () => {
    const base = buildSampleExportData();
    const edgeData: QuestionnaireExportData = {
      ...base,
      questionnaire: {
        ...base.questionnaire,
        locale: 'de',
        status: 'in_progress',
        title: 'Langer Titel ohne Umbruch',
        schemaSnapshot: {
          ...base.questionnaire.schemaSnapshot,
          fields: [
            {
              id: 'sec_long',
              type: 'section',
              title_en: 'Long Section',
              title_de:
                'Sehr langer Abschnitts-Titel für die detaillierte Hochzeitsplanung und den Ablauf am Nachmittag sowie Abend',
            },
            ...base.questionnaire.schemaSnapshot.fields.slice(1),
          ],
        },
      },
      answers: {
        couple_names: 'X'.repeat(140),
        ceremony_style: { selected: 'legacy_custom_value' },
        coverage_focus: 'not-an-object',
        day_timeline: [],
        venue_floorplans: ['01930000-0000-7000-8000-000000000901'],
      },
      files: [
        {
          id: '01930000-0000-7000-8000-000000000901',
          fieldId: 'venue_floorplans',
          originalFilename: 'großformat-plan.jpg',
          mimeType: 'image/jpeg',
          byteSize: 2 * 1024 * 1024,
          sha256: 'b'.repeat(64),
          exifStripped: true,
          createdAt: new Date('2026-07-14T15:00:00.000Z'),
        },
      ],
    };

    const pdf = await renderQuestionnairePdf(edgeData, new Date('2026-07-15T12:00:00.000Z'));
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const text = (await extractPdfTextPerPage(pdf)).join('\n');
    expect(text).toContain('2.00 MiB');
    expect(text).toContain('EXIF entfernt');
    expect(text).toContain('legacy_custom_value');
    expect(text).toContain('Keine Einträge vorhanden.');
    expect(text.replaceAll(/\s+/g, ' ')).toContain(
      'Sehr langer Abschnitts-Titel für die detaillierte Hochzeitsplanung und den Ablauf am Nachmittag sowie Abend',
    );

    const md = renderQuestionnaireMarkdown(edgeData, new Date('2026-07-15T12:00:00.000Z'));
    expect(md).toContain('2.00 MiB');
    expect(md).toContain('EXIF entfernt');
    expect(md).toContain('legacy_custom_value');
  });
});
