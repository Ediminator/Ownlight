import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type PGlite } from '@electric-sql/pglite';
import {
  questionnaireFormSchema,
  type QuestionnaireFormSchema,
} from '../../src/lib/questionnaires/schema';
import { E2E_PROJECT_BOOKED_ID } from './e2e-projects-helper';

export const E2E_QT_WEDDING_TIMELINE_ID = '01920000-0000-7000-8000-000000000401';
export const E2E_QT_FAMILY_SHOT_LIST_ID = '01920000-0000-7000-8000-000000000402';
export const E2E_QT_PORTRAIT_PREFS_ID = '01920000-0000-7000-8000-000000000403';

export const E2E_COMPLETED_QUESTIONNAIRE_ID = '01920000-0000-7000-8000-000000000451';
export const E2E_COMPLETED_QUESTIONNAIRE_FILE_ID = '01920000-0000-7000-8000-000000000461';
export const E2E_EXPIRED_QUESTIONNAIRE_ID = '01920000-0000-7000-8000-000000000453';
export const E2E_EXPIRED_QUESTIONNAIRE_TOKEN = 'e2e-expired-questionnaire-token-0453';
export const E2E_ARCHIVED_QUESTIONNAIRE_ID = '01920000-0000-7000-8000-000000000454';
export const E2E_ARCHIVED_QUESTIONNAIRE_TOKEN = 'e2e-archived-questionnaire-token-0454';

interface SeedTemplateRow {
  id: string;
  name: string;
  slug: string;
  projectTypeKey: string;
  titleEn: string;
  titleDe: string;
  descriptionEn: string;
  descriptionDe: string;
  schemaJson: QuestionnaireFormSchema;
}

const E2E_SEED_TEMPLATES: readonly SeedTemplateRow[] = [
  {
    id: E2E_QT_WEDDING_TIMELINE_ID,
    name: 'Wedding Day Timeline',
    slug: 'wedding-day-timeline',
    projectTypeKey: 'wedding',
    titleEn: 'Wedding Day Timeline & Logistics',
    titleDe: 'Tagesablauf & Organisation der Hochzeit',
    descriptionEn:
      'Share your ceremony schedule, key portrait times, venue floorplans, and any important logistical notes for your wedding day.',
    descriptionDe:
      'Teilt euren Zeitplan für die Trauung, gewünschte Portrait-Zeiten, Raumpläne und wichtige organisatorische Hinweise für euren Hochzeitstag.',
    schemaJson: questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'sec_overview',
          type: 'section',
          title_en: 'Wedding Overview',
          title_de: 'Überblick über den Hochzeitstag',
          description_en: 'Key contacts and ceremony details for smooth coordination.',
          description_de:
            'Wichtige Eckdaten und Ansprechpersonen für eine reibungslose Begleitung.',
        },
        {
          id: 'couple_names',
          type: 'short_text',
          label_en: 'Names as you would like them listed',
          label_de: 'Eure Namen (wie gewünscht)',
          required: true,
          maxLength: 150,
        },
        {
          id: 'day_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Run of Show / Timeline',
          label_de: 'Tagesablauf',
          required: true,
          minItems: 1,
          maxItems: 40,
          subFields: [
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
            },
            {
              id: 'location',
              type: 'short_text',
              label_en: 'Location / Venue',
              label_de: 'Ort / Location',
              required: false,
              maxLength: 200,
            },
          ],
        },
        {
          id: 'venue_floorplan',
          type: 'file_upload',
          label_en: 'Venue floorplan or printed schedule (optional)',
          label_de: 'Raumplan oder gedruckter Ablaufplan (optional)',
          required: false,
          allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
          maxFiles: 3,
          maxFileSizeMb: 10,
        },
      ],
    }),
  },
  {
    id: E2E_QT_FAMILY_SHOT_LIST_ID,
    name: 'Family Shot List',
    slug: 'family-shot-list',
    projectTypeKey: 'wedding',
    titleEn: 'Family & Group Shot List',
    titleDe: 'Wunschliste für Familien- & Gruppenfotos',
    descriptionEn:
      'Help us keep group portraits relaxed and fast by listing the exact family combinations.',
    descriptionDe:
      'Damit die Gruppenfotos entspannt und zügig gelingen, nennt uns bitte eure gewünschten Kombinationen.',
    schemaJson: questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'wrangler_name',
          type: 'short_text',
          label_en: 'Designated family photo helper',
          label_de: 'Helfende Person für Gruppenfotos',
          required: true,
          maxLength: 150,
        },
        {
          id: 'shot_list_groups',
          type: 'repeatable_group',
          presetKind: 'shot_list',
          label_en: 'Requested Group Combinations',
          label_de: 'Gewünschte Gruppenkombinationen',
          required: true,
          minItems: 1,
          maxItems: 35,
          subFields: [
            {
              id: 'group_name',
              type: 'short_text',
              label_en: 'Group title',
              label_de: 'Gruppenbezeichnung',
              required: true,
              maxLength: 150,
            },
            {
              id: 'participants',
              type: 'long_text',
              label_en: 'First names / relationship notes',
              label_de: 'Vornamen / Hinweise',
              required: false,
              maxLength: 500,
            },
          ],
        },
      ],
    }),
  },
  {
    id: E2E_QT_PORTRAIT_PREFS_ID,
    name: 'Portrait Session Preferences',
    slug: 'portrait-session-preferences',
    projectTypeKey: 'portrait',
    titleEn: 'Portrait Session Preferences',
    titleDe: 'Wünsche & Planung für euer Portrait-Shooting',
    descriptionEn:
      'Tell us about your preferred atmosphere, styling, locations, and visual inspiration.',
    descriptionDe:
      'Verratet uns eure Vorstellungen zu Stimmung, Outfits, Location und Inspirationen.',
    schemaJson: questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'preferred_date',
          type: 'date',
          label_en: 'Target session date',
          label_de: 'Wunschdatum für das Shooting',
          required: false,
        },
        {
          id: 'moodboard_images',
          type: 'file_upload',
          label_en: 'Moodboard or outfit inspiration (images only)',
          label_de: 'Moodboard oder Outfit-Inspirationen (nur Bilder)',
          required: false,
          allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
          maxFiles: 5,
          maxFileSizeMb: 10,
        },
      ],
    }),
  },
];

export async function seedAllE2eQuestionnaireTemplates(pglite: PGlite): Promise<void> {
  const now = new Date().toISOString();
  for (const tpl of E2E_SEED_TEMPLATES) {
    const existing = await pglite.query<{ id: string }>(
      'SELECT id FROM questionnaire_templates WHERE slug = $1 LIMIT 1',
      [tpl.slug],
    );
    if (existing.rows.length === 0) {
      await pglite.query(
        `INSERT INTO questionnaire_templates (
          id, name, slug, project_type_key, title_en, title_de, description_en, description_de,
          schema_json, version, is_system, is_active, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9::jsonb, 1, true, true, $10, $10
        )`,
        [
          tpl.id,
          tpl.name,
          tpl.slug,
          tpl.projectTypeKey,
          tpl.titleEn,
          tpl.titleDe,
          tpl.descriptionEn,
          tpl.descriptionDe,
          JSON.stringify(tpl.schemaJson),
          now,
        ],
      );
    }
  }
}

export async function seedCompletedE2eQuestionnaire(pglite: PGlite): Promise<void> {
  const existing = await pglite.query<{ id: string }>(
    'SELECT id FROM questionnaires WHERE id = $1 LIMIT 1',
    [E2E_COMPLETED_QUESTIONNAIRE_ID],
  );
  if (existing.rows.length > 0) return;

  const projectRes = await pglite.query<{ client_id: string }>(
    'SELECT client_id FROM projects WHERE id = $1 LIMIT 1',
    [E2E_PROJECT_BOOKED_ID],
  );
  const clientId = projectRes.rows[0]?.client_id;
  if (!clientId) return;

  const template = E2E_SEED_TEMPLATES[0];
  if (!template) return;
  const schemaSnapshot = template.schemaJson;
  const schemaSha256 = createHash('sha256')
    .update(JSON.stringify(schemaSnapshot), 'utf8')
    .digest('hex');
  const tokenHash = createHash('sha256')
    .update('e2e-completed-questionnaire-token-0451', 'utf8')
    .digest('hex');
  const now = new Date().toISOString();

  await pglite.query(
    `INSERT INTO questionnaires (
      id, project_id, client_id, template_id, template_version, title, description,
      locale, status, schema_snapshot, schema_sha256, due_at, valid_until,
      token_hash, sent_at, started_at, submitted_at, internal_notes, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, 1, 'Corporate Campaign — Shoot Timeline',
      'Submitted schedule and venue floorplan for shoot-day coordination.',
      'en', 'completed', $5::jsonb, $6, '2027-07-20T12:00:00.000Z', '2099-01-01T23:59:59.000Z',
      $7, $8, $8, $8, 'Studio note: bring backup flash triggers.', $8, $8
    )`,
    [
      E2E_COMPLETED_QUESTIONNAIRE_ID,
      E2E_PROJECT_BOOKED_ID,
      clientId,
      E2E_QT_WEDDING_TIMELINE_ID,
      JSON.stringify(schemaSnapshot),
      schemaSha256,
      tokenHash,
      now,
    ],
  );

  const submittedAnswers = {
    couple_names: 'Clara & Jonas Richter',
    day_timeline: [
      { time: '10:00', title: 'Venue Setup & Lighting Check', location: 'Main Courtyard' },
      { time: '14:30', title: 'Outdoor Ceremony', location: 'Rose Garden' },
    ],
    venue_floorplan: [E2E_COMPLETED_QUESTIONNAIRE_FILE_ID],
  };

  await pglite.query(
    `INSERT INTO questionnaire_responses (
      id, questionnaire_id, draft_answers, draft_revision, draft_saved_at,
      submitted_answers, submission_count, created_at, updated_at
    ) VALUES (
      '01920000-0000-7000-8000-000000000452', $1, $2::jsonb, 2, $3,
      $2::jsonb, 1, $3, $3
    )`,
    [E2E_COMPLETED_QUESTIONNAIRE_ID, JSON.stringify(submittedAnswers), now],
  );

  const pdfBytes = Buffer.from('%PDF-1.4\n%E2E synthetic floorplan\n%%EOF\n', 'utf8');
  const fileSha256 = createHash('sha256').update(pdfBytes).digest('hex');
  const storageKey = `questionnaires/2026/${E2E_COMPLETED_QUESTIONNAIRE_ID}/${E2E_COMPLETED_QUESTIONNAIRE_FILE_ID}.pdf`;
  const storageFullPath = path.resolve(process.cwd(), '.storage', storageKey);
  fs.mkdirSync(path.dirname(storageFullPath), { recursive: true });
  fs.writeFileSync(storageFullPath, pdfBytes);

  await pglite.query(
    `INSERT INTO questionnaire_files (
      id, questionnaire_id, client_id, field_id, original_filename, mime_type,
      byte_size, sha256, storage_key, exif_stripped, created_at
    ) VALUES (
      $1, $2, $3, 'venue_floorplan', 'courtyard-floorplan.pdf', 'application/pdf',
      $4, $5, $6, false, $7
    )`,
    [
      E2E_COMPLETED_QUESTIONNAIRE_FILE_ID,
      E2E_COMPLETED_QUESTIONNAIRE_ID,
      clientId,
      pdfBytes.byteLength,
      fileSha256,
      storageKey,
      now,
    ],
  );
}

export async function seedPublicStateE2eQuestionnaires(pglite: PGlite): Promise<void> {
  const projectRes = await pglite.query<{ client_id: string }>(
    'SELECT client_id FROM projects WHERE id = $1 LIMIT 1',
    [E2E_PROJECT_BOOKED_ID],
  );
  const clientId = projectRes.rows[0]?.client_id;
  const template = E2E_SEED_TEMPLATES[0];
  if (!clientId || !template) return;

  const schemaSnapshot = template.schemaJson;
  const schemaSha256 = createHash('sha256')
    .update(JSON.stringify(schemaSnapshot), 'utf8')
    .digest('hex');
  const now = new Date().toISOString();

  const expiredExisting = await pglite.query<{ id: string }>(
    'SELECT id FROM questionnaires WHERE id = $1 LIMIT 1',
    [E2E_EXPIRED_QUESTIONNAIRE_ID],
  );
  if (expiredExisting.rows.length === 0) {
    const expiredHash = createHash('sha256')
      .update(E2E_EXPIRED_QUESTIONNAIRE_TOKEN, 'utf8')
      .digest('hex');
    await pglite.query(
      `INSERT INTO questionnaires (
        id, project_id, client_id, template_id, template_version, title, description,
        locale, status, schema_snapshot, schema_sha256, valid_until,
        token_hash, sent_at, internal_notes, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, 1, 'Expired Public Questionnaire',
        'Should never appear when expired.',
        'en', 'sent', $5::jsonb, $6, '2020-01-01T00:00:00.000Z',
        $7, $8, 'SECRET_EXPIRED_INTERNAL_NOTE', $8, $8
      )`,
      [
        E2E_EXPIRED_QUESTIONNAIRE_ID,
        E2E_PROJECT_BOOKED_ID,
        clientId,
        E2E_QT_WEDDING_TIMELINE_ID,
        JSON.stringify(schemaSnapshot),
        schemaSha256,
        expiredHash,
        now,
      ],
    );
    await pglite.query(
      `INSERT INTO questionnaire_responses (
        id, questionnaire_id, draft_answers, draft_revision, submission_count, created_at, updated_at
      ) VALUES (
        '01920000-0000-7000-8000-000000000455', $1, '{}'::jsonb, 0, 0, $2, $2
      )`,
      [E2E_EXPIRED_QUESTIONNAIRE_ID, now],
    );
  }

  const archivedExisting = await pglite.query<{ id: string }>(
    'SELECT id FROM questionnaires WHERE id = $1 LIMIT 1',
    [E2E_ARCHIVED_QUESTIONNAIRE_ID],
  );
  if (archivedExisting.rows.length === 0) {
    const archivedHash = createHash('sha256')
      .update(E2E_ARCHIVED_QUESTIONNAIRE_TOKEN, 'utf8')
      .digest('hex');
    await pglite.query(
      `INSERT INTO questionnaires (
        id, project_id, client_id, template_id, template_version, title, description,
        locale, status, schema_snapshot, schema_sha256,
        token_hash, token_revoked_at, sent_at, internal_notes, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, 1, 'Archived Public Questionnaire',
        'Should never appear when archived.',
        'en', 'archived', $5::jsonb, $6,
        $7, $8, $8, 'SECRET_ARCHIVED_INTERNAL_NOTE', $8, $8
      )`,
      [
        E2E_ARCHIVED_QUESTIONNAIRE_ID,
        E2E_PROJECT_BOOKED_ID,
        clientId,
        E2E_QT_WEDDING_TIMELINE_ID,
        JSON.stringify(schemaSnapshot),
        schemaSha256,
        archivedHash,
        now,
      ],
    );
    await pglite.query(
      `INSERT INTO questionnaire_responses (
        id, questionnaire_id, draft_answers, draft_revision, submission_count, created_at, updated_at
      ) VALUES (
        '01920000-0000-7000-8000-000000000456', $1, '{}'::jsonb, 0, 0, $2, $2
      )`,
      [E2E_ARCHIVED_QUESTIONNAIRE_ID, now],
    );
  }
}
