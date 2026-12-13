import 'server-only';
import { eq } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { questionnaireTemplates } from '@/server/db/schema/questionnaires';
import {
  questionnaireFormSchema,
  type QuestionnaireFormSchema,
  type QuestionnaireProjectTypeKey,
} from '@/lib/questionnaires/schema';

export const SEED_QUESTIONNAIRE_WEDDING_TIMELINE_ID = '01920000-0000-7000-8000-000000000401';
export const SEED_QUESTIONNAIRE_FAMILY_SHOT_LIST_ID = '01920000-0000-7000-8000-000000000402';
export const SEED_QUESTIONNAIRE_PORTRAIT_PREFERENCES_ID = '01920000-0000-7000-8000-000000000403';

export interface SeedQuestionnaireTemplateDefinition {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly projectTypeKey: QuestionnaireProjectTypeKey;
  readonly titleEn: string;
  readonly titleDe: string;
  readonly descriptionEn: string;
  readonly descriptionDe: string;
  readonly schemaJson: QuestionnaireFormSchema;
  readonly version: number;
  readonly isSystem: boolean;
  readonly isActive: boolean;
}

export interface SeedQuestionnaireTemplatesResult {
  seededTemplates: number;
}

export const SEED_QUESTIONNAIRE_TEMPLATES: readonly SeedQuestionnaireTemplateDefinition[] = [
  {
    id: SEED_QUESTIONNAIRE_WEDDING_TIMELINE_ID,
    name: 'Wedding Day Timeline',
    slug: 'wedding-day-timeline',
    projectTypeKey: 'wedding',
    titleEn: 'Wedding Day Timeline & Logistics',
    titleDe: 'Tagesablauf & Organisation der Hochzeit',
    descriptionEn:
      'Share your ceremony schedule, key portrait times, venue floorplans, and any important logistical notes for your wedding day.',
    descriptionDe:
      'Teilt euren Zeitplan für die Trauung, gewünschte Portrait-Zeiten, Raumpläne und wichtige organisatorische Hinweise für euren Hochzeitstag.',
    version: 1,
    isSystem: true,
    isActive: true,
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
          placeholder_en: 'e.g. Emma & Liam',
          placeholder_de: 'z. B. Emma & Liam',
        },
        {
          id: 'ceremony_style',
          type: 'single_choice',
          label_en: 'Ceremony format',
          label_de: 'Art der Trauung',
          required: true,
          allowOther: true,
          options: [
            { value: 'civil', label_en: 'Civil ceremony', label_de: 'Standesamtliche Trauung' },
            {
              value: 'church',
              label_en: 'Religious / church ceremony',
              label_de: 'Kirchliche Trauung',
            },
            {
              value: 'outdoor',
              label_en: 'Outdoor / celebrant ceremony',
              label_de: 'Freie Trauung',
            },
          ],
        },
        {
          id: 'sunset_portrait_time',
          type: 'time',
          label_en: 'Preferred golden-hour portrait slot',
          label_de: 'Bevorzugte Uhrzeit für Paarfotos im Abendlicht',
          required: false,
          stepMinutes: 15,
        },
        {
          id: 'day_timeline',
          type: 'repeatable_group',
          presetKind: 'timeline',
          label_en: 'Run of Show / Timeline',
          label_de: 'Tagesablauf',
          help_en: 'Add each milestone from getting ready through the evening reception.',
          help_de: 'Fügt alle Programmpunkte vom Getting Ready bis zur Abendfeier hinzu.',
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
              placeholder_en: 'e.g. First look in garden',
              placeholder_de: 'z. B. First Look im Garten',
            },
            {
              id: 'location',
              type: 'short_text',
              label_en: 'Location / Venue',
              label_de: 'Ort / Location',
              required: false,
              maxLength: 200,
            },
            {
              id: 'notes',
              type: 'long_text',
              label_en: 'Details or key people',
              label_de: 'Hinweise oder beteiligte Personen',
              required: false,
              maxLength: 500,
            },
          ],
        },
        {
          id: 'logistics_notes',
          type: 'long_text',
          label_en: 'Special logistics, surprises, or accessibility notes',
          label_de: 'Besondere Abläufe, Überraschungen oder Hinweise zur Barrierefreiheit',
          required: false,
          maxLength: 2000,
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
    id: SEED_QUESTIONNAIRE_FAMILY_SHOT_LIST_ID,
    name: 'Family Shot List',
    slug: 'family-shot-list',
    projectTypeKey: 'wedding',
    titleEn: 'Family & Group Shot List',
    titleDe: 'Wunschliste für Familien- & Gruppenfotos',
    descriptionEn:
      'Help us keep group portraits relaxed and fast by listing the exact family combinations and a helper who knows everyone.',
    descriptionDe:
      'Damit die Gruppenfotos entspannt und zügig gelingen, nennt uns bitte eure gewünschten Kombinationen und eine helfende Person.',
    version: 1,
    isSystem: true,
    isActive: true,
    schemaJson: questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'sec_coordinator',
          type: 'section',
          title_en: 'Group Coordination',
          title_de: 'Koordination der Gruppenfotos',
          description_en: 'Designating a wrangler saves up to 20 minutes on the wedding day.',
          description_de:
            'Eine helfende Person aus dem Familienkreis spart am Hochzeitstag wertvolle Zeit.',
        },
        {
          id: 'wrangler_name',
          type: 'short_text',
          label_en: 'Designated family photo helper (first name & role)',
          label_de: 'Helfende Person für Gruppenfotos (Vorname & Rolle)',
          required: true,
          maxLength: 150,
          placeholder_en: 'e.g. Hannah (Maid of Honor)',
          placeholder_de: 'z. B. Hannah (Trauzeugin)',
        },
        {
          id: 'preferred_slot',
          type: 'single_choice',
          label_en: 'When would you like to take family portraits?',
          label_de: 'Wann sollen die Familienfotos stattfinden?',
          required: true,
          allowOther: false,
          options: [
            { value: 'before_ceremony', label_en: 'Before ceremony', label_de: 'Vor der Trauung' },
            {
              value: 'after_ceremony',
              label_en: 'Directly after ceremony',
              label_de: 'Direkt nach der Trauung',
            },
            {
              value: 'cocktail_hour',
              label_en: 'During cocktail reception',
              label_de: 'Während des Sektempfangs',
            },
          ],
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
              placeholder_en: 'e.g. Couple with immediate parents',
              placeholder_de: 'z. B. Brautpaar mit beiden Elternpaaren',
            },
            {
              id: 'participants',
              type: 'long_text',
              label_en: 'First names / relationship notes',
              label_de: 'Vornamen / Hinweise',
              required: false,
              maxLength: 500,
            },
            {
              id: 'priority',
              type: 'single_choice',
              label_en: 'Priority',
              label_de: 'Priorität',
              required: false,
              options: [
                { value: 'must_have', label_en: 'Must-have', label_de: 'Unbedingt' },
                {
                  value: 'nice_to_have',
                  label_en: 'If time permits',
                  label_de: 'Wenn Zeit bleibt',
                },
              ],
            },
          ],
        },
        {
          id: 'sensitive_family_notes',
          type: 'long_text',
          label_en: 'Family sensitivities or mobility considerations (optional)',
          label_de: 'Wichtige Hinweise zu Familienkonstellationen oder Mobilität (optional)',
          required: false,
          maxLength: 1500,
        },
      ],
    }),
  },
  {
    id: SEED_QUESTIONNAIRE_PORTRAIT_PREFERENCES_ID,
    name: 'Portrait Session Preferences',
    slug: 'portrait-session-preferences',
    projectTypeKey: 'portrait',
    titleEn: 'Portrait Session Preferences',
    titleDe: 'Wünsche & Planung für euer Portrait-Shooting',
    descriptionEn:
      'Tell us about your preferred atmosphere, styling, locations, and visual inspiration so we can tailor your session.',
    descriptionDe:
      'Verratet uns eure Vorstellungen zu Stimmung, Outfits, Location und Inspirationen für euer individuelles Shooting.',
    version: 1,
    isSystem: true,
    isActive: true,
    schemaJson: questionnaireFormSchema.parse({
      version: 1,
      fields: [
        {
          id: 'sec_session_vibe',
          type: 'section',
          title_en: 'Atmosphere & Location',
          title_de: 'Stimmung & Location',
        },
        {
          id: 'preferred_date',
          type: 'date',
          label_en: 'Target session date',
          label_de: 'Wunschdatum für das Shooting',
          required: false,
        },
        {
          id: 'preferred_time',
          type: 'time',
          label_en: 'Preferred start time',
          label_de: 'Bevorzugte Startzeit',
          required: false,
          stepMinutes: 15,
        },
        {
          id: 'visual_mood',
          type: 'multi_choice',
          label_en: 'Which visual styles resonate with you?',
          label_de: 'Welche Bildstimmungen gefallen euch besonders?',
          required: true,
          minSelections: 1,
          maxSelections: 4,
          allowOther: true,
          options: [
            {
              value: 'candid',
              label_en: 'Candid & documentary',
              label_de: 'Natürlich & dokumentarisch',
            },
            {
              value: 'editorial',
              label_en: 'Editorial & posed',
              label_de: 'Editorial & klassisch',
            },
            { value: 'warm_golden', label_en: 'Warm golden light', label_de: 'Warmes Abendlicht' },
            {
              value: 'urban_minimal',
              label_en: 'Urban & architectural',
              label_de: 'Urban & minimalistisch',
            },
          ],
        },
        {
          id: 'location_ideas',
          type: 'long_text',
          label_en: 'Location ideas, outfits, and usage goals',
          label_de: 'Location-Ideen, Outfits und geplanter Verwendungszweck',
          required: true,
          maxLength: 2000,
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

/**
 * Idempotently seeds the three built-in bilingual questionnaire templates (TASK-0077 / AC-5).
 */
export async function seedQuestionnaireTemplates(
  db: DbClient,
): Promise<SeedQuestionnaireTemplatesResult> {
  let seededTemplates = 0;

  for (const tpl of SEED_QUESTIONNAIRE_TEMPLATES) {
    const validatedSchema = questionnaireFormSchema.parse(tpl.schemaJson);
    const existing = await db
      .select({ id: questionnaireTemplates.id })
      .from(questionnaireTemplates)
      .where(eq(questionnaireTemplates.slug, tpl.slug))
      .limit(1);

    if (existing.length === 0) {
      await db.insert(questionnaireTemplates).values({
        id: tpl.id,
        name: tpl.name,
        slug: tpl.slug,
        projectTypeKey: tpl.projectTypeKey,
        titleEn: tpl.titleEn,
        titleDe: tpl.titleDe,
        descriptionEn: tpl.descriptionEn,
        descriptionDe: tpl.descriptionDe,
        schemaJson: validatedSchema,
        version: tpl.version,
        isSystem: tpl.isSystem,
        isActive: tpl.isActive,
      });
      seededTemplates += 1;
    }
  }

  return { seededTemplates };
}
