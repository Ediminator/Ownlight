import { count } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { emailTemplates, type EmailTemplateCategory } from '@/server/db/schema/automations';

export interface StarterEmailTemplateSeed {
  id: string;
  slug: string;
  name: string;
  category: EmailTemplateCategory;
  description: string;
  subjectEn: string;
  subjectDe: string;
  bodyEn: string;
  bodyDe: string;
  includeHtmlPart: boolean;
  isSystem: boolean;
  isActive: boolean;
}

export interface SeedEmailTemplatesResult {
  seededTemplates: number;
  totalTemplates: number;
}

export const STARTER_EMAIL_TEMPLATES: readonly StarterEmailTemplateSeed[] = [
  {
    id: '01920000-0000-7000-8000-000000000601',
    slug: 'booking-confirmation',
    name: 'Booking Confirmation',
    category: 'transactional',
    description:
      'Confirms a newly booked photography session with date, time, location, and package summary.',
    subjectEn: 'Booking confirmed: {{project.title}} on {{shoot.date}} — {{studio.name}}',
    subjectDe: 'Buchung bestätigt: {{project.title}} am {{shoot.date}} — {{studio.name}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'Thank you for booking **{{project.title}}** with {{studio.name}}. We are thrilled to work with you!',
      '',
      '- **Date**: {{shoot.date}} at {{shoot.time}} ({{shoot.timezone}})',
      '- **Location**: {{shoot.location}}',
      '- **Package**: {{package.name}}',
      '',
      'If any details change ahead of your session, simply reply to this email.',
      '',
      'Warm regards,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'vielen Dank für Ihre Buchung von **{{project.title}}** bei {{studio.name}}. Wir freuen uns sehr auf die Zusammenarbeit!',
      '',
      '- **Termin**: {{shoot.date}} um {{shoot.time}} ({{shoot.timezone}})',
      '- **Ort**: {{shoot.location}}',
      '- **Paket**: {{package.name}}',
      '',
      'Falls sich vor dem Termin noch etwas ändert, antworten Sie einfach kurz auf diese E-Mail.',
      '',
      'Herzliche Grüße',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000602',
    slug: 'shoot-reminder-3-days',
    name: 'Shoot Reminder (3 Days Before)',
    category: 'transactional',
    description: 'Polite pre-shoot reminder sent three days before the scheduled session.',
    subjectEn: 'Reminder: {{project.title}} in 3 days ({{shoot.date}}) — {{studio.name}}',
    subjectDe: 'Erinnerung: {{project.title}} in 3 Tagen ({{shoot.date}}) — {{studio.name}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'We are looking forward to **{{project.title}}** in just a few days!',
      '',
      '- **Date & Time**: {{shoot.date}} at {{shoot.time}}',
      '- **Meeting Point**: {{shoot.location}}, {{shoot.address}}',
      '',
      'Please let us know if you need any last-minute adjustments.',
      '',
      'See you soon,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'in wenigen Tagen steht Ihr Termin **{{project.title}}** bevor — wir freuen uns schon sehr!',
      '',
      '- **Datum & Uhrzeit**: {{shoot.date}} um {{shoot.time}}',
      '- **Treffpunkt**: {{shoot.location}}, {{shoot.address}}',
      '',
      'Geben Sie uns gerne Bescheid, falls es kurzfristig noch Fragen gibt.',
      '',
      'Bis bald!',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000603',
    slug: 'post-shoot-thank-you',
    name: 'Post-Shoot Thank You',
    category: 'transactional',
    description: 'Sent shortly after the shoot to thank the client and share editing next steps.',
    subjectEn: 'Thank you for a wonderful session: {{project.title}} — {{studio.name}}',
    subjectDe: 'Vielen Dank für das wunderbare Shooting: {{project.title}} — {{studio.name}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'Thank you so much for trusting {{studio.name}} with **{{project.title}}**!',
      '',
      'Your project is currently in the **{{project.stage}}** stage. We are backing up and carefully curating your images now and will keep you posted as editing progresses.',
      '',
      'Warm regards,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'herzlichen Dank für Ihr Vertrauen bei **{{project.title}}** mit {{studio.name}}!',
      '',
      'Ihr Projekt befindet sich aktuell in der Phase **{{project.stage}}**. Wir sichern Ihre Aufnahmen und beginnen nun mit der sorgfältigen Auswahl und Bearbeitung.',
      '',
      'Herzliche Grüße',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000604',
    slug: 'questionnaire-follow-up',
    name: 'Questionnaire Follow-Up',
    category: 'transactional',
    description: 'Gentle reminder for clients who still have an open shoot-planning questionnaire.',
    subjectEn: 'Quick reminder: {{questionnaire.title}} for {{project.title}}',
    subjectDe: 'Kurze Erinnerung: {{questionnaire.title}} für {{project.title}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'This is a friendly reminder to complete your **{{questionnaire.title}}** questionnaire for **{{project.title}}**.',
      '',
      '- **Requested by**: {{questionnaire.due_date}}',
      '',
      'Your notes help us plan every detail smoothly ahead of your session.',
      '',
      'Best regards,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'dies ist eine freundliche Erinnerung an Ihren offenen Fragebogen **{{questionnaire.title}}** für **{{project.title}}**.',
      '',
      '- **Gewünscht bis**: {{questionnaire.due_date}}',
      '',
      'Ihre Angaben helfen uns bei der reibungslosen Vorbereitung Ihres Termins.',
      '',
      'Viele Grüße',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000605',
    slug: 'gallery-delivery-ready',
    name: 'Gallery Delivery Ready',
    category: 'transactional',
    description: 'Notifies the client that their edited photo gallery for the project is ready.',
    subjectEn: 'Your gallery is ready: {{project.title}} — {{studio.name}}',
    subjectDe: 'Ihre Galerie ist bereit: {{project.title}} — {{studio.name}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'Great news — your edited images for **{{project.title}}** are ready!',
      '',
      'We loved capturing these moments for you. Please reach out anytime if you would like to order fine-art prints or albums.',
      '',
      'Warm regards,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'wunderbare Neuigkeiten — Ihre bearbeiteten Bilder für **{{project.title}}** sind fertig!',
      '',
      'Es war uns eine Freude, diese Momente für Sie festzuhalten. Melden Sie sich jederzeit gerne, falls Sie Abzüge oder ein Fotoalbum wünschen.',
      '',
      'Herzliche Grüße',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000606',
    slug: 'seasonal-mini-sessions-checkin',
    name: 'Seasonal Mini Sessions Check-In',
    category: 'marketing',
    description:
      'Opt-in marketing invitation for past clients announcing seasonal mini-session dates.',
    subjectEn: 'Seasonal mini sessions are open — {{studio.name}}',
    subjectDe: 'Neue Termine für saisonale Mini-Shootings — {{studio.name}}',
    bodyEn: [
      'Hello {{client.name}},',
      '',
      'We are opening a limited number of seasonal mini sessions at {{studio.name}} and wanted to share early access with you.',
      '',
      '- Short, relaxed 25-minute sessions',
      '- Curated online gallery included',
      '',
      'Reply to {{studio.email}} if you would like to reserve a slot. If you prefer not to receive seasonal studio updates, let us know at any time.',
      '',
      'Warmly,',
      '{{studio.name}}',
    ].join('\n'),
    bodyDe: [
      'Hallo {{client.name}},',
      '',
      'wir vergeben in dieser Saison wieder eine begrenzte Anzahl an Mini-Shootings bei {{studio.name}} und möchten Ihnen vorab Bescheid geben.',
      '',
      '- Entspannte 25-minütige Sessions',
      '- Inklusive ausgewählter Online-Galerie',
      '',
      'Antworten Sie gerne an {{studio.email}}, um sich einen Termin zu sichern. Wenn Sie keine saisonalen Studio-Infos mehr erhalten möchten, geben Sie uns jederzeit kurz Bescheid.',
      '',
      'Herzliche Grüße',
      '{{studio.name}}',
    ].join('\n'),
    includeHtmlPart: true,
    isSystem: true,
    isActive: true,
  },
] as const;

/**
 * Idempotently seeds the 6 bilingual EN/DE starter email templates
 * (5 transactional, 1 marketing, `is_system = true`).
 */
export async function seedEmailTemplates(tx: DbClient): Promise<SeedEmailTemplatesResult> {
  let seededTemplates = 0;

  for (const tpl of STARTER_EMAIL_TEMPLATES) {
    const inserted = await tx
      .insert(emailTemplates)
      .values({
        id: tpl.id,
        slug: tpl.slug,
        name: tpl.name,
        category: tpl.category,
        description: tpl.description,
        subjectEn: tpl.subjectEn,
        subjectDe: tpl.subjectDe,
        bodyEn: tpl.bodyEn,
        bodyDe: tpl.bodyDe,
        includeHtmlPart: tpl.includeHtmlPart,
        version: 1,
        isSystem: tpl.isSystem,
        isActive: tpl.isActive,
      })
      .onConflictDoNothing({ target: emailTemplates.slug })
      .returning({ id: emailTemplates.id });

    if (inserted.length > 0) {
      seededTemplates += 1;
    }
  }

  const [countRow] = await tx.select({ total: count() }).from(emailTemplates);

  return {
    seededTemplates,
    totalTemplates: countRow?.total ?? 0,
  };
}
