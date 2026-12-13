import 'server-only';
import { eq, inArray, asc } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { projects } from '@/server/db/schema/projects';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import type { ExportProvider, ExportSubject } from '@/server/privacy/export/types';
import { escapeHtml } from '@/server/privacy/export/html';
import { formatDate } from '@/lib/formatters';

export interface QuestionnaireAnswerExport {
  field_id: string;
  label: string;
  draft_answer: unknown;
  submitted_answer: unknown;
}

export interface QuestionnaireFileExport {
  id: string;
  field_id: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  exif_stripped: boolean;
  created_at: string;
}

export interface FormattedQuestionnaireExport {
  id: string;
  project_id: string;
  project_title: string | null;
  title: string;
  description: string | null;
  locale: string;
  status: string;
  due_at: string | null;
  valid_until: string | null;
  sent_at: string | null;
  started_at: string | null;
  draft_saved_at: string | null;
  submitted_at: string | null;
  reopened_at: string | null;
  submission_count: number;
  question_answers: QuestionnaireAnswerExport[];
  files: QuestionnaireFileExport[];
  created_at: string;
}

export const QUESTIONNAIRE_EXPORT_HEADERS = {
  en: {
    title: 'Questionnaire',
    project: 'Project',
    status: 'Status',
    sentAt: 'Sent Date',
    submittedAt: 'Submitted Date',
    questionAnswers: 'Questions & Answers',
    files: 'Uploaded Files',
  },
  de: {
    title: 'Fragebogen',
    project: 'Projekt',
    status: 'Status',
    sentAt: 'Gesendet am',
    submittedAt: 'Eingereicht am',
    questionAnswers: 'Fragen & Antworten',
    files: 'Hochgeladene Dateien',
  },
} as const;

export const QUESTIONNAIRE_STATUS_LABELS = {
  en: {
    draft: 'Draft',
    sent: 'Sent',
    in_progress: 'In Progress',
    completed: 'Completed',
    expired: 'Expired',
    archived: 'Archived',
  },
  de: {
    draft: 'Entwurf',
    sent: 'Versendet',
    in_progress: 'In Bearbeitung',
    completed: 'Abgeschlossen',
    expired: 'Abgelaufen',
    archived: 'Archiviert',
  },
} as const;

function resolveQuestionAnswers(
  schemaSnapshot: QuestionnaireFormSchema,
  draftAnswers: Record<string, unknown>,
  submittedAnswers: Record<string, unknown> | null,
  locale: 'en' | 'de',
): QuestionnaireAnswerExport[] {
  const draftMap = new Map<string, unknown>(Object.entries(draftAnswers));
  const submittedMap = new Map<string, unknown>(
    submittedAnswers ? Object.entries(submittedAnswers) : [],
  );

  const result: QuestionnaireAnswerExport[] = [];
  for (const field of schemaSnapshot.fields) {
    if (field.type === 'section') continue;
    const hasDraft = draftMap.has(field.id);
    const hasSubmitted = submittedMap.has(field.id);
    if (!hasDraft && !hasSubmitted) continue;

    result.push({
      field_id: field.id,
      label: locale === 'de' ? field.label_de : field.label_en,
      draft_answer: hasDraft ? (draftMap.get(field.id) ?? null) : null,
      submitted_answer: hasSubmitted ? (submittedMap.get(field.id) ?? null) : null,
    });
  }

  return result;
}

function formatAnswerDisplay(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * Formats an accessible, localized HTML table for questionnaires DSAR exports (en and de).
 */
export function formatQuestionnairesHtml(
  items: FormattedQuestionnaireExport[],
  locale: 'en' | 'de' = 'en',
): string {
  if (items.length === 0) {
    return locale === 'de'
      ? '<p class="empty-notice">In dieser Kategorie sind derzeit keine Datensätze gespeichert.</p>'
      : '<p class="empty-notice">No records stored in this category.</p>';
  }

  const h = locale === 'de' ? QUESTIONNAIRE_EXPORT_HEADERS.de : QUESTIONNAIRE_EXPORT_HEADERS.en;
  const statusLabels =
    locale === 'de' ? QUESTIONNAIRE_STATUS_LABELS.de : QUESTIONNAIRE_STATUS_LABELS.en;
  const statusMap = new Map(Object.entries(statusLabels));

  const thead = `
    <tr>
      <th scope="col">${escapeHtml(h.title)}</th>
      <th scope="col">${escapeHtml(h.project)}</th>
      <th scope="col">${escapeHtml(h.status)}</th>
      <th scope="col">${escapeHtml(h.sentAt)}</th>
      <th scope="col">${escapeHtml(h.submittedAt)}</th>
      <th scope="col">${escapeHtml(h.questionAnswers)}</th>
      <th scope="col">${escapeHtml(h.files)}</th>
    </tr>
  `;

  const tbody = items
    .map((item) => {
      const statusText = statusMap.get(item.status) ?? item.status;
      const formattedSentAt = item.sent_at ? formatDate(item.sent_at, locale) : '-';
      const formattedSubmittedAt = item.submitted_at ? formatDate(item.submitted_at, locale) : '-';

      const answersText =
        item.question_answers.length > 0
          ? item.question_answers
              .map((qa) => {
                const displayVal = qa.submitted_answer ?? qa.draft_answer;
                return `${qa.label}: ${formatAnswerDisplay(displayVal)}`;
              })
              .join('; ')
          : '-';

      const filesText =
        item.files.length > 0
          ? item.files
              .map((f) => `${f.original_filename} (${f.mime_type}, ${String(f.byte_size)} B)`)
              .join('; ')
          : '-';

      return `<tr>
        <td><strong>${escapeHtml(item.title)}</strong></td>
        <td>${escapeHtml(item.project_title ?? '-')}</td>
        <td>${escapeHtml(statusText)}</td>
        <td>${escapeHtml(formattedSentAt)}</td>
        <td>${escapeHtml(formattedSubmittedAt)}</td>
        <td>${escapeHtml(answersText)}</td>
        <td>${escapeHtml(filesText)}</td>
      </tr>`;
    })
    .join('');

  const regionLabel =
    locale === 'de' ? 'Fragebögen & Shooting-Planung' : 'Questionnaires & Shoot-Planning Responses';

  return `<div class="table-wrapper" tabindex="0" role="region" aria-label="${escapeHtml(regionLabel)}">
  <table class="data-table">
    <thead>
      ${thead}
    </thead>
    <tbody>
      ${tbody}
    </tbody>
  </table>
</div>`;
}

/**
 * DSAR Export Provider for questionnaires, responses, and uploaded file metadata
 * (TASK-0079 / GDPR Art. 15 / ADR-0020 §8.2).
 * Strictly omits `token_hash`, `token_encrypted`, `internal_notes`, `storage_key`, and raw IP addresses.
 */
export const questionnairesExportProvider: ExportProvider = {
  id: 'questionnaires',
  category: 'questionnaires',
  coveredTables: ['questionnaires', 'questionnaire_responses', 'questionnaire_files'] as const,
  subjectKinds: ['client', 'contact'] as const,

  collect: async (
    subject: ExportSubject,
    tx: DbClient,
  ): Promise<FormattedQuestionnaireExport[]> => {
    if (subject.kind === 'lead') {
      return [];
    }

    const clientQuestionnaires = await tx
      .select()
      .from(questionnaires)
      .where(eq(questionnaires.clientId, subject.clientId))
      .orderBy(asc(questionnaires.createdAt));

    if (clientQuestionnaires.length === 0) {
      return [];
    }

    const questionnaireIds = clientQuestionnaires.map((q) => q.id);
    const projectIds = Array.from(new Set(clientQuestionnaires.map((q) => q.projectId)));

    const projectRows = await tx
      .select({ id: projects.id, title: projects.title })
      .from(projects)
      .where(inArray(projects.id, projectIds));
    const projectMap = new Map(projectRows.map((p) => [p.id, p.title]));

    const responseRows = await tx
      .select()
      .from(questionnaireResponses)
      .where(inArray(questionnaireResponses.questionnaireId, questionnaireIds));
    const responseMap = new Map(responseRows.map((r) => [r.questionnaireId, r]));

    const fileRows = await tx
      .select({
        id: questionnaireFiles.id,
        questionnaireId: questionnaireFiles.questionnaireId,
        fieldId: questionnaireFiles.fieldId,
        originalFilename: questionnaireFiles.originalFilename,
        mimeType: questionnaireFiles.mimeType,
        byteSize: questionnaireFiles.byteSize,
        sha256: questionnaireFiles.sha256,
        exifStripped: questionnaireFiles.exifStripped,
        createdAt: questionnaireFiles.createdAt,
      })
      .from(questionnaireFiles)
      .where(inArray(questionnaireFiles.questionnaireId, questionnaireIds))
      .orderBy(asc(questionnaireFiles.createdAt));

    const filesByQuestionnaire = new Map<string, QuestionnaireFileExport[]>();
    for (const file of fileRows) {
      const list = filesByQuestionnaire.get(file.questionnaireId) ?? [];
      list.push({
        id: file.id,
        field_id: file.fieldId,
        original_filename: file.originalFilename,
        mime_type: file.mimeType,
        byte_size: file.byteSize,
        sha256: file.sha256,
        exif_stripped: file.exifStripped,
        created_at: file.createdAt.toISOString(),
      });
      filesByQuestionnaire.set(file.questionnaireId, list);
    }

    return clientQuestionnaires.map((q) => {
      const resp = responseMap.get(q.id);
      const locale = q.locale === 'de' ? 'de' : 'en';

      return {
        id: q.id,
        project_id: q.projectId,
        project_title: projectMap.get(q.projectId) ?? null,
        title: q.title,
        description: q.description ?? null,
        locale: q.locale,
        status: q.status,
        due_at: q.dueAt ? q.dueAt.toISOString() : null,
        valid_until: q.validUntil ? q.validUntil.toISOString() : null,
        sent_at: q.sentAt ? q.sentAt.toISOString() : null,
        started_at: q.startedAt ? q.startedAt.toISOString() : null,
        draft_saved_at: resp?.draftSavedAt ? resp.draftSavedAt.toISOString() : null,
        submitted_at: q.submittedAt ? q.submittedAt.toISOString() : null,
        reopened_at: q.reopenedAt ? q.reopenedAt.toISOString() : null,
        submission_count: resp?.submissionCount ?? 0,
        question_answers: resolveQuestionAnswers(
          q.schemaSnapshot,
          resp?.draftAnswers ?? {},
          resp?.submittedAnswers ?? null,
          locale,
        ),
        files: filesByQuestionnaire.get(q.id) ?? [],
        created_at: q.createdAt.toISOString(),
      };
    });
  },
};
