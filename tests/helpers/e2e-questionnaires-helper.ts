import { type PGlite } from '@electric-sql/pglite';
import {
  questionnaireFormSchema,
  type QuestionnaireFormSchema,
} from '../../src/lib/questionnaires/schema';

export const E2E_QT_WEDDING_TIMELINE_ID = '01920000-0000-7000-8000-000000000401';
export const E2E_QT_FAMILY_SHOT_LIST_ID = '01920000-0000-7000-8000-000000000402';
export const E2E_QT_PORTRAIT_PREFS_ID = '01920000-0000-7000-8000-000000000403';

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
