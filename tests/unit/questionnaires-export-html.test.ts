import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  questionnairesExportProvider,
  QUESTIONNAIRE_EXPORT_HEADERS,
  QUESTIONNAIRE_STATUS_LABELS,
  formatQuestionnairesHtml,
  type FormattedQuestionnaireExport,
} from '@/server/questionnaires/privacy/export-provider';
import { getCategoryDefinition } from '@/server/privacy/export/categories';
import { formatColumnHeader, generateHtmlExport } from '@/server/privacy/export/html';
import { dsarExportSchema } from '@/server/privacy/export/schema';
import { generateJsonExport } from '@/server/privacy/export/json';
import type { ExportCollectedData } from '@/server/privacy/export/types';
import type { DbClient } from '@/server/db/client';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';

describe('TASK-0079: Questionnaires DSAR Export Provider & HTML Formatting (AC-4)', () => {
  const sampleSchema: QuestionnaireFormSchema = {
    version: 1,
    fields: [
      {
        id: 'sec_intro',
        type: 'section',
        title_en: 'Intro',
        title_de: 'Einstieg',
      },
      {
        id: 'couple_names',
        type: 'short_text',
        label_en: 'Couple Names',
        label_de: 'Namen des Paares',
        required: true,
        maxLength: 200,
      },
      {
        id: 'ceremony_notes',
        type: 'long_text',
        label_en: 'Ceremony Notes',
        label_de: 'Hinweise zur Trauung',
        required: false,
        maxLength: 2000,
      },
      {
        id: 'floorplan_upload',
        type: 'file_upload',
        label_en: 'Venue Floorplan',
        label_de: 'Raumplan der Location',
        required: false,
        allowedMimeTypes: ['application/pdf', 'image/jpeg'],
        maxFiles: 5,
        maxFileSizeMb: 10,
      },
    ],
  };

  const mockQuestionnaires = [
    {
      id: '01920000-0000-7000-8000-000000000201',
      projectId: '01920000-0000-7000-8000-000000000010',
      clientId: '01920000-0000-7000-8000-0000000000aa',
      templateId: null,
      templateVersion: 1,
      title: 'Wedding Day Timeline & Logistics',
      description: 'Please share your timeline.',
      locale: 'en',
      status: 'completed',
      schemaSnapshot: sampleSchema,
      schemaSha256: 'd'.repeat(64),
      dueAt: new Date('2026-07-01T12:00:00.000Z'),
      validUntil: new Date('2026-07-15T23:59:59.000Z'),
      tokenHash: 'secret-token-hash-must-not-leak',
      tokenEncrypted: 'v1:secret-encrypted-token-must-not-leak',
      tokenRevokedAt: null,
      sentAt: new Date('2026-06-01T10:00:00.000Z'),
      remindedAt: null,
      startedAt: new Date('2026-06-02T11:00:00.000Z'),
      submittedAt: new Date('2026-06-05T15:30:00.000Z'),
      reopenedAt: null,
      timelineSyncedAt: null,
      reminderCount: 0,
      internalNotes: 'Private photographer coordination note must not leak',
      createdAt: new Date('2026-05-30T09:00:00.000Z'),
      updatedAt: new Date('2026-06-05T15:30:00.000Z'),
    },
  ];

  const mockResponses = [
    {
      id: '01920000-0000-7000-8000-000000000301',
      questionnaireId: '01920000-0000-7000-8000-000000000201',
      draftAnswers: {
        couple_names: 'Emma & Liam',
        ceremony_notes: 'Draft dietary note',
      },
      draftRevision: 3,
      draftSavedAt: new Date('2026-06-05T15:25:00.000Z'),
      submittedAnswers: {
        couple_names: 'Emma & Liam',
        ceremony_notes: 'Outdoor garden ceremony with step-free access',
        floorplan_upload: ['01920000-0000-7000-8000-000000000401'],
      },
      submissionCount: 1,
      submitterIpAnonymized: '198.51.100.0/24',
      submitterUserAgent: 'Mozilla/5.0',
      createdAt: new Date('2026-05-30T09:00:00.000Z'),
      updatedAt: new Date('2026-06-05T15:30:00.000Z'),
    },
  ];

  const mockFiles = [
    {
      id: '01920000-0000-7000-8000-000000000401',
      questionnaireId: '01920000-0000-7000-8000-000000000201',
      clientId: '01920000-0000-7000-8000-0000000000aa',
      fieldId: 'floorplan_upload',
      originalFilename: 'venue-floorplan.pdf',
      mimeType: 'application/pdf',
      byteSize: 24576,
      sha256: 'e'.repeat(64),
      storageKey: 'questionnaires/2026/01920000-0000-7000-8000-000000000201/secret-key.pdf',
      exifStripped: false,
      createdAt: new Date('2026-06-04T14:00:00.000Z'),
    },
  ];

  function createMockTx(
    qList = mockQuestionnaires,
    rList = mockResponses,
    fList = mockFiles,
  ): DbClient {
    let callIndex = 0;
    return {
      select: () => ({
        from: () => ({
          where: () => {
            callIndex++;
            if (callIndex === 1) {
              return { orderBy: () => Promise.resolve(qList) };
            }
            if (callIndex === 2) {
              return Promise.resolve([
                { id: '01920000-0000-7000-8000-000000000010', title: 'Emma & Liam Wedding' },
              ]);
            }
            if (callIndex === 3) {
              return Promise.resolve(rList);
            }
            return {
              orderBy: () => Promise.resolve(fList),
            };
          },
        }),
      }),
    } as unknown as DbClient;
  }

  it('AC-4: questionnaires category is registered with EN/DE Art. 15(1) and Art. 15(4) disclosures', () => {
    const def = getCategoryDefinition('questionnaires');
    expect(def).toBeDefined();
    expect(def?.id).toBe('questionnaires');
    expect(def?.title.en).toContain('Questionnaire');
    expect(def?.title.de).toContain('Fragebögen');
    expect(def?.lawfulBasis.en).toContain('Art. 6(1)(b)');
    expect(def?.lawfulBasis.de).toContain('Art. 6 Abs. 1 lit. b');
    expect(def?.purpose.en).toContain('Art. 15(4)');
    expect(def?.purpose.de).toContain('Art. 15 Abs. 4');
    expect(def?.retention.en).toContain('12 months');
    expect(def?.retention.de).toContain('12 Monate');
  });

  it('AC-4: formatColumnHeader provides German headers for questionnaire DSAR fields', () => {
    expect(formatColumnHeader('submitted_at', 'de')).toBe('Eingereicht am');
    expect(formatColumnHeader('draft_saved_at', 'de')).toBe('Entwurf gespeichert am');
    expect(formatColumnHeader('question_answers', 'de')).toBe('Fragen & Antworten');
    expect(formatColumnHeader('files', 'de')).toBe('Hochgeladene Dateien');
    expect(formatColumnHeader('original_filename', 'de')).toBe('Dateiname');
    expect(formatColumnHeader('mime_type', 'de')).toBe('Dateityp');
    expect(formatColumnHeader('byte_size', 'de')).toBe('Dateigröße (Bytes)');
    expect(formatColumnHeader('sha256', 'de')).toBe('Prüfsumme (SHA-256)');

    expect(QUESTIONNAIRE_EXPORT_HEADERS.en.title).toBe('Questionnaire');
    expect(QUESTIONNAIRE_EXPORT_HEADERS.de.title).toBe('Fragebogen');
    expect(QUESTIONNAIRE_STATUS_LABELS.de.completed).toBe('Abgeschlossen');
  });

  it('AC-4: collect emits resolved labels, draft/submitted answers, and file metadata while omitting secrets and storage_key', async () => {
    const subject = {
      kind: 'client' as const,
      clientId: '01920000-0000-7000-8000-0000000000aa',
      contactId: '01920000-0000-7000-8000-0000000000bb',
      contact: {} as never,
      client: {} as never,
    };

    const items = (await questionnairesExportProvider.collect(
      subject,
      createMockTx(),
    )) as FormattedQuestionnaireExport[];

    expect(items).toHaveLength(1);
    const exported = items[0];
    if (!exported) throw new Error('Expected questionnaire export row');

    expect(exported.id).toBe('01920000-0000-7000-8000-000000000201');
    expect(exported.project_title).toBe('Emma & Liam Wedding');
    expect(exported.title).toBe('Wedding Day Timeline & Logistics');
    expect(exported.status).toBe('completed');
    expect(exported.question_answers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field_id: 'couple_names',
          label: 'Couple Names',
          draft_answer: 'Emma & Liam',
          submitted_answer: 'Emma & Liam',
        }),
        expect.objectContaining({
          field_id: 'ceremony_notes',
          label: 'Ceremony Notes',
          draft_answer: 'Draft dietary note',
          submitted_answer: 'Outdoor garden ceremony with step-free access',
        }),
      ]),
    );
    expect(exported.files).toEqual([
      {
        id: '01920000-0000-7000-8000-000000000401',
        field_id: 'floorplan_upload',
        original_filename: 'venue-floorplan.pdf',
        mime_type: 'application/pdf',
        byte_size: 24576,
        sha256: 'e'.repeat(64),
        exif_stripped: false,
        created_at: '2026-06-04T14:00:00.000Z',
      },
    ]);

    // Strictly omit secrets, private notes, storage keys, and raw IPs
    const rawRecord = exported as unknown as Record<string, unknown>;
    expect(rawRecord.token_hash).toBeUndefined();
    expect(rawRecord.tokenHash).toBeUndefined();
    expect(rawRecord.token_encrypted).toBeUndefined();
    expect(rawRecord.tokenEncrypted).toBeUndefined();
    expect(rawRecord.internal_notes).toBeUndefined();
    expect(rawRecord.internalNotes).toBeUndefined();
    expect(rawRecord.storage_key).toBeUndefined();
    expect(rawRecord.submitter_ip_anonymized).toBeUndefined();

    const fileRecord = exported.files[0] as unknown as Record<string, unknown>;
    expect(fileRecord.storage_key).toBeUndefined();
    expect(fileRecord.storageKey).toBeUndefined();

    const collectedData: ExportCollectedData = {
      schema: 'ownlight.dsar.v1',
      generated_at: new Date().toISOString(),
      studio: { name: 'Ownlight Studio' },
      subject: {
        id: '01920000-0000-7000-8000-0000000000aa',
        display_name: 'Emma Watson',
        first_name: 'Emma',
        last_name: 'Watson',
        email: 'emma@example.com',
        phone: null,
        role: 'primary',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      categories: {
        questionnaires: items,
      },
    };

    const jsonString = generateJsonExport(collectedData);
    expect(jsonString).not.toContain('secret-token-hash-must-not-leak');
    expect(jsonString).not.toContain('secret-encrypted-token-must-not-leak');
    expect(jsonString).not.toContain('Private photographer coordination note');
    expect(jsonString).not.toContain('secret-key.pdf');
    expect(jsonString).not.toContain('198.51.100');

    expect(dsarExportSchema.safeParse(JSON.parse(jsonString)).success).toBe(true);
  });

  it('AC-4: renders localized EN/DE HTML tables and full DSAR HTML export with XSS escaping', async () => {
    const subject = {
      kind: 'contact' as const,
      contactId: 'ct-1',
      clientId: '01920000-0000-7000-8000-0000000000aa',
      contact: {} as never,
      client: {} as never,
    };

    const items = (await questionnairesExportProvider.collect(
      subject,
      createMockTx(),
    )) as FormattedQuestionnaireExport[];

    const first = items[0];
    if (!first) throw new Error('Expected item');
    const xssItem: FormattedQuestionnaireExport = {
      ...first,
      title: 'Timeline <script>alert(1)</script>',
    };

    const htmlEn = formatQuestionnairesHtml([xssItem], 'en');
    expect(htmlEn).toContain('<table class="data-table">');
    expect(htmlEn).toContain('<th scope="col">Questionnaire</th>');
    expect(htmlEn).toContain('Couple Names');
    expect(htmlEn).toContain('venue-floorplan.pdf');
    expect(htmlEn).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(htmlEn).not.toContain('<script>alert(1)</script>');

    const htmlDe = formatQuestionnairesHtml([xssItem], 'de');
    expect(htmlDe).toContain('<th scope="col">Fragebogen</th>');
    expect(htmlDe).toContain('<th scope="col">Eingereicht am</th>');
    expect(htmlDe).toContain('Abgeschlossen');

    expect(formatQuestionnairesHtml([], 'en')).toContain('No records stored in this category.');
    expect(formatQuestionnairesHtml([], 'de')).toContain(
      'In dieser Kategorie sind derzeit keine Datensätze gespeichert.',
    );

    const fullHtmlDe = generateHtmlExport(
      {
        schema: 'ownlight.dsar.v1',
        generated_at: '2026-06-15T12:00:00.000Z',
        studio: { name: 'Studio Licht' },
        subject: {
          id: '01920000-0000-7000-8000-0000000000aa',
          display_name: 'Emma Watson',
          first_name: 'Emma',
          last_name: 'Watson',
          email: 'emma@example.com',
          phone: null,
          role: 'primary',
          created_at: '2026-05-01T00:00:00.000Z',
          updated_at: '2026-05-01T00:00:00.000Z',
        },
        categories: {
          questionnaires: items,
        },
      },
      'de',
    );

    expect(fullHtmlDe).toContain('Fragebögen &amp; Shooting-Planung');
    expect(fullHtmlDe).toContain('<th scope="col">Fragen &amp; Antworten</th>');
    expect(fullHtmlDe).toContain('<th scope="col">Hochgeladene Dateien</th>');
    expect(fullHtmlDe).not.toContain('secret-key.pdf');
    expect(fullHtmlDe).not.toContain('secret-token-hash-must-not-leak');
  });

  it('AC-4: handles lead/empty subjects, non-string answer values, and missing optional dates cleanly', async () => {
    const leadRes = await questionnairesExportProvider.collect(
      { kind: 'lead', leadId: 'lead-1', lead: {} as never },
      {} as DbClient,
    );
    expect(leadRes).toEqual([]);

    const emptyRes = await questionnairesExportProvider.collect(
      {
        kind: 'client',
        clientId: '01920000-0000-7000-8000-0000000000aa',
        contactId: '01920000-0000-7000-8000-0000000000bb',
        contact: {} as never,
        client: {} as never,
      },
      createMockTx([], [], []),
    );
    expect(emptyRes).toEqual([]);

    const richHtml = formatQuestionnairesHtml(
      [
        {
          id: 'q-rich',
          project_id: 'p-1',
          project_title: null,
          title: 'Portrait Questionnaire',
          description: null,
          locale: 'de',
          status: 'unknown_status',
          due_at: null,
          valid_until: null,
          sent_at: null,
          started_at: null,
          draft_saved_at: null,
          submitted_at: null,
          reopened_at: null,
          submission_count: 0,
          question_answers: [
            {
              field_id: 'count',
              label: 'Guests',
              draft_answer: 42,
              submitted_answer: null,
            },
            {
              field_id: 'confirm',
              label: 'Outdoor OK',
              draft_answer: true,
              submitted_answer: null,
            },
            {
              field_id: 'prefs',
              label: 'Preferences',
              draft_answer: { selected: ['outdoor'] },
              submitted_answer: null,
            },
            {
              field_id: 'empty_val',
              label: 'Skipped',
              draft_answer: null,
              submitted_answer: null,
            },
          ],
          files: [],
          created_at: '2026-06-01T00:00:00.000Z',
        },
      ],
      'de',
    );
    expect(richHtml).toContain('Guests: 42');
    expect(richHtml).toContain('Outdoor OK: true');
    expect(richHtml).toContain('unknown_status');
  });

  it('AC-5: questionnairesErasureProvider returns 0 when client has no questionnaires or files', async () => {
    const { createQuestionnairesErasureProvider } =
      await import('@/server/questionnaires/privacy/erasure-provider');
    const provider = createQuestionnairesErasureProvider();
    const emptyTx = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
        }),
      }),
      delete: () => ({
        where: () => Promise.resolve([]),
      }),
    } as unknown as DbClient;

    expect(
      await provider.erase(
        { kind: 'client', clientId: '01920000-0000-7000-8000-0000000000aa' },
        emptyTx,
      ),
    ).toBe(0);
    expect(
      await provider.plan(
        { kind: 'contact', contactId: 'ct-1', clientId: '01920000-0000-7000-8000-0000000000aa' },
        emptyTx,
      ),
    ).toBe(0);
  });
});
