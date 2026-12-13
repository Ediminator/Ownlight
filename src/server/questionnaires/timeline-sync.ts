import 'server-only';
import { eq, asc } from 'drizzle-orm';
import { type DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import { questionnaires, questionnaireResponses } from '@/server/db/schema/questionnaires';
import { shoots, shootLocations, shootTimelineItems } from '@/server/db/schema/projects';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import {
  questionnaireFormSchema,
  type QuestionnaireFormSchema,
  type RepeatableSubField,
} from '@/lib/questionnaires/schema';
import {
  QuestionnaireNotFoundError,
  QuestionnaireForbiddenError,
  QuestionnaireStateTransitionError,
} from './errors';
import {
  questionnaireTimelineSyncSchema,
  type QuestionnaireTimelineSyncInput,
  type TimelineSyncMode,
} from './schema';

const TIME_24H_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalizeHour(hourStr: string): string {
  const h = Number(hourStr);
  if (h === 24) return '00';
  return String(h).padStart(2, '0');
}

/**
 * Formats a UTC Date as a local calendar date (`YYYY-MM-DD`) in the target IANA timezone.
 */
export function formatShootDateInTimezone(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

/**
 * Resolves a local `HH:MM` wall-clock time on the shoot's calendar date in `timeZone`
 * into an accurate UTC `Date`, handling DST transitions identically to E3 calendar utilities.
 */
export function resolveShootLocalTimeToUtc(
  shootStartsAt: Date,
  timeHHMM: string,
  timeZone: string,
): Date {
  if (!TIME_24H_PATTERN.test(timeHHMM)) {
    throw new Error(`Invalid 24-hour HH:MM time: "${timeHHMM}"`);
  }

  const dateStr = formatShootDateInTimezone(shootStartsAt, timeZone);
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const [hourStr, minuteStr] = timeHHMM.split(':');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const hour = Number(hourStr);
  const minute = Number(minuteStr);

  let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const getTzDiff = (ms: number): number => {
    const parts = formatter.formatToParts(new Date(ms));
    const partMap = new Map<string, string>();
    for (const part of parts) {
      partMap.set(part.type, part.value);
    }
    const localHour = Number(normalizeHour(partMap.get('hour') ?? '00'));
    const localMs = Date.UTC(
      Number(partMap.get('year')),
      Number(partMap.get('month')) - 1,
      Number(partMap.get('day')),
      localHour,
      Number(partMap.get('minute')),
      Number(partMap.get('second')),
    );
    return localMs - ms;
  };

  const diff = getTzDiff(utcMs);
  utcMs -= diff;

  const secondDiff = getTzDiff(utcMs);
  if (secondDiff !== diff) {
    utcMs += diff - secondDiff;
  }

  return new Date(utcMs);
}

/**
 * Normalizes a location name for case-insensitive whitespace-collapsed matching against `shoot_locations`.
 */
export function normalizeShootLocationName(name: string): string {
  return name.trim().toLowerCase().replaceAll(/\s+/g, ' ');
}

export interface TimelineSyncPreviewItem {
  fieldId: string;
  rowIndex: number;
  time: string;
  startsAt: Date;
  title: string;
  description: string | null;
  locationId: string | null;
  locationName: string | null;
  matchedLocationName: string | null;
  order: number;
}

export interface TimelineSyncSkippedRow {
  fieldId: string;
  rowIndex: number;
  reason: 'INVALID_ROW' | 'MISSING_TIME' | 'INVALID_TIME' | 'MISSING_TITLE';
  rawTitle?: string;
  rawTime?: string;
}

export interface PreviewQuestionnaireTimelineSyncResult {
  questionnaireId: string;
  shootId: string;
  shootTitle: string;
  shootTimezone: string;
  shootDate: string;
  mode: TimelineSyncMode;
  itemsToInsert: TimelineSyncPreviewItem[];
  existingCountToReplace: number;
  existingCount: number;
  skippedRows: TimelineSyncSkippedRow[];
}

export interface SyncQuestionnaireToShootTimelineResult {
  questionnaireId: string;
  shootId: string;
  mode: TimelineSyncMode;
  insertedCount: number;
  replacedCount: number;
  skippedCount: number;
  timelineSyncedAt: Date;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function resolveTimelineSubFieldIds(subFields: readonly RepeatableSubField[]): {
  timeKey: string;
  titleKey: string;
  locationKey: string | null;
  notesKey: string | null;
} {
  const byId = new Map<string, RepeatableSubField>(subFields.map((sf) => [sf.id, sf]));

  const timeField = byId.get('time') ?? subFields.find((sf) => sf.type === 'time');
  const locationField =
    byId.get('location') ?? byId.get('locationName') ?? byId.get('venue') ?? null;
  const notesField =
    byId.get('notes') ??
    byId.get('description') ??
    subFields.find((sf) => sf.type === 'long_text') ??
    null;
  const titleField =
    byId.get('title') ??
    subFields.find(
      (sf) =>
        sf.type === 'short_text' &&
        sf.id !== 'location' &&
        sf.id !== 'locationName' &&
        sf.id !== 'venue',
    );

  return {
    timeKey: timeField?.id ?? 'time',
    titleKey: titleField?.id ?? 'title',
    locationKey: locationField?.id ?? null,
    notesKey: notesField?.id ?? null,
  };
}

export interface BuildTimelineSyncPreviewParams {
  questionnaireId: string;
  schemaSnapshot: QuestionnaireFormSchema;
  submittedAnswers: Record<string, unknown> | null | undefined;
  shoot: {
    id: string;
    title: string;
    startsAt: Date;
    timezone: string;
  };
  shootLocations: readonly { id: string; name: string }[];
  existingTimelineItems: readonly { id: string; order: number }[];
  mode: TimelineSyncMode;
}

/**
 * Pure deterministic diff builder that extracts repeatable `'timeline'` rows from
 * `submittedAnswers`, resolves `HH:MM` against `shoot.startsAt` in `shoot.timezone`,
 * and matches existing `shoot_locations` by normalized name (AC-6).
 */
export function buildTimelineSyncPreview(
  params: BuildTimelineSyncPreviewParams,
): PreviewQuestionnaireTimelineSyncResult {
  const parsedSchema = questionnaireFormSchema.parse(params.schemaSnapshot);
  const shootDate = formatShootDateInTimezone(params.shoot.startsAt, params.shoot.timezone);

  const locationLookup = new Map<string, { id: string; name: string }>();
  for (const loc of params.shootLocations) {
    const normalized = normalizeShootLocationName(loc.name);
    if (normalized && !locationLookup.has(normalized)) {
      locationLookup.set(normalized, { id: loc.id, name: loc.name });
    }
  }

  const answerMap = isPlainRecord(params.submittedAnswers)
    ? new Map<string, unknown>(Object.entries(params.submittedAnswers))
    : new Map<string, unknown>();

  const candidateItems: (Omit<TimelineSyncPreviewItem, 'order'> & { seq: number })[] = [];
  const skippedRows: TimelineSyncSkippedRow[] = [];
  let seqCounter = 0;

  for (const field of parsedSchema.fields) {
    if (field.type !== 'repeatable_group' || field.presetKind !== 'timeline') {
      continue;
    }

    const rawRows = answerMap.get(field.id);
    if (!Array.isArray(rawRows)) {
      continue;
    }

    const subKeys = resolveTimelineSubFieldIds(field.subFields);

    for (const [rowIndex, rawRow] of rawRows.entries()) {
      if (!isPlainRecord(rawRow)) {
        skippedRows.push({
          fieldId: field.id,
          rowIndex,
          reason: 'INVALID_ROW',
        });
        continue;
      }

      const rowMap = new Map<string, unknown>(Object.entries(rawRow));
      const rawTimeVal = rowMap.get(subKeys.timeKey);
      const rawTitleVal = rowMap.get(subKeys.titleKey);
      const rawLocationVal = subKeys.locationKey
        ? (rowMap.get(subKeys.locationKey) ?? rowMap.get('locationName') ?? rowMap.get('location'))
        : (rowMap.get('locationName') ?? rowMap.get('location'));
      const rawNotesVal = subKeys.notesKey
        ? (rowMap.get(subKeys.notesKey) ?? rowMap.get('description') ?? rowMap.get('notes'))
        : (rowMap.get('description') ?? rowMap.get('notes'));

      const rawTime = typeof rawTimeVal === 'string' ? rawTimeVal.trim() : '';
      const rawTitle = typeof rawTitleVal === 'string' ? rawTitleVal.trim() : '';
      const rawLocation = typeof rawLocationVal === 'string' ? rawLocationVal.trim() : '';
      const rawNotes = typeof rawNotesVal === 'string' ? rawNotesVal.trim() : '';

      if (!rawTitle) {
        skippedRows.push({
          fieldId: field.id,
          rowIndex,
          reason: 'MISSING_TITLE',
          rawTime,
          rawTitle: '',
        });
        continue;
      }

      if (!rawTime) {
        skippedRows.push({
          fieldId: field.id,
          rowIndex,
          reason: 'MISSING_TIME',
          rawTime: '',
          rawTitle: rawTitle.slice(0, 200),
        });
        continue;
      }

      if (!TIME_24H_PATTERN.test(rawTime)) {
        skippedRows.push({
          fieldId: field.id,
          rowIndex,
          reason: 'INVALID_TIME',
          rawTime,
          rawTitle: rawTitle.slice(0, 200),
        });
        continue;
      }

      const startsAt = resolveShootLocalTimeToUtc(
        params.shoot.startsAt,
        rawTime,
        params.shoot.timezone,
      );

      const normalizedLoc = rawLocation ? normalizeShootLocationName(rawLocation) : '';
      const matchedLocation = normalizedLoc ? (locationLookup.get(normalizedLoc) ?? null) : null;

      candidateItems.push({
        fieldId: field.id,
        rowIndex,
        time: rawTime,
        startsAt,
        title: rawTitle.slice(0, 200),
        description: rawNotes ? rawNotes : null,
        locationId: matchedLocation?.id ?? null,
        locationName: rawLocation || null,
        matchedLocationName: matchedLocation?.name ?? null,
        seq: seqCounter++,
      });
    }
  }

  candidateItems.sort((a, b) => {
    const timeDiff = a.startsAt.getTime() - b.startsAt.getTime();
    return timeDiff !== 0 ? timeDiff : a.seq - b.seq;
  });

  const maxExistingOrder =
    params.mode === 'append'
      ? params.existingTimelineItems.reduce((max, item) => Math.max(max, item.order), 0)
      : 0;

  const itemsToInsert: TimelineSyncPreviewItem[] = candidateItems.map((item, idx) => ({
    fieldId: item.fieldId,
    rowIndex: item.rowIndex,
    time: item.time,
    startsAt: item.startsAt,
    title: item.title,
    description: item.description,
    locationId: item.locationId,
    locationName: item.locationName,
    matchedLocationName: item.matchedLocationName,
    order: maxExistingOrder + idx + 1,
  }));

  return {
    questionnaireId: params.questionnaireId,
    shootId: params.shoot.id,
    shootTitle: params.shoot.title,
    shootTimezone: params.shoot.timezone,
    shootDate,
    mode: params.mode,
    itemsToInsert,
    existingCountToReplace: params.mode === 'replace_all' ? params.existingTimelineItems.length : 0,
    existingCount: params.existingTimelineItems.length,
    skippedRows,
  };
}

async function loadTimelineSyncContext(
  tx: DbClient,
  questionnaireId: string,
  shootId: string,
  mode: TimelineSyncMode,
) {
  const [questionnaire] = await tx
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      status: questionnaires.status,
      schemaSnapshot: questionnaires.schemaSnapshot,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, questionnaireId))
    .limit(1);

  if (!questionnaire) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${questionnaireId}`);
  }

  if (questionnaire.status !== 'completed') {
    throw new QuestionnaireStateTransitionError(
      `Timeline sync requires a completed questionnaire (current status: '${questionnaire.status}')`,
    );
  }

  const [shoot] = await tx
    .select({
      id: shoots.id,
      projectId: shoots.projectId,
      title: shoots.title,
      startsAt: shoots.startsAt,
      timezone: shoots.timezone,
    })
    .from(shoots)
    .where(eq(shoots.id, shootId))
    .limit(1);

  if (!shoot) {
    throw new QuestionnaireNotFoundError(`Shoot not found: ${shootId}`);
  }

  if (shoot.projectId !== questionnaire.projectId) {
    throw new QuestionnaireForbiddenError(
      'FORBIDDEN: Shoot does not belong to the same project as the questionnaire',
    );
  }

  const [responseRow] = await tx
    .select({
      submittedAnswers: questionnaireResponses.submittedAnswers,
    })
    .from(questionnaireResponses)
    .where(eq(questionnaireResponses.questionnaireId, questionnaire.id))
    .limit(1);

  const locations = await tx
    .select({
      id: shootLocations.id,
      name: shootLocations.name,
    })
    .from(shootLocations)
    .where(eq(shootLocations.shootId, shoot.id))
    .orderBy(asc(shootLocations.order));

  const existingItems = await tx
    .select({
      id: shootTimelineItems.id,
      order: shootTimelineItems.order,
    })
    .from(shootTimelineItems)
    .where(eq(shootTimelineItems.shootId, shoot.id))
    .orderBy(asc(shootTimelineItems.order));

  const preview = buildTimelineSyncPreview({
    questionnaireId: questionnaire.id,
    schemaSnapshot: questionnaire.schemaSnapshot,
    submittedAnswers: responseRow?.submittedAnswers ?? null,
    shoot,
    shootLocations: locations,
    existingTimelineItems: existingItems,
    mode,
  });

  return {
    questionnaire,
    shoot,
    preview,
  };
}

/**
 * Generates an explicit preview diff of repeatable timeline answers against a project shoot
 * without mutating `shoot_timeline_items` (AC-6, AC-7).
 */
export async function previewQuestionnaireTimelineSync(
  rawInput: QuestionnaireTimelineSyncInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PreviewQuestionnaireTimelineSyncResult> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireTimelineSyncSchema.parse(rawInput);

  const { preview } = await loadTimelineSyncContext(
    client,
    validated.questionnaireId,
    validated.shootId,
    validated.mode,
  );

  return preview;
}

/**
 * Atomically applies a completed questionnaire's repeatable timeline rows into `shoot_timeline_items`
 * inside a single PostgreSQL transaction, updates `timeline_synced_at`, and records
 * `questionnaire.timeline_synced` audit event (AC-6, AC-7).
 */
export async function syncQuestionnaireToShootTimeline(
  rawInput: QuestionnaireTimelineSyncInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SyncQuestionnaireToShootTimelineResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = questionnaireTimelineSyncSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const { questionnaire, shoot, preview } = await loadTimelineSyncContext(
      tx,
      validated.questionnaireId,
      validated.shootId,
      validated.mode,
    );

    const now = new Date();
    let replacedCount = 0;

    if (validated.mode === 'replace_all') {
      const deleted = await tx
        .delete(shootTimelineItems)
        .where(eq(shootTimelineItems.shootId, shoot.id))
        .returning({ id: shootTimelineItems.id });
      replacedCount = deleted.length;
    }

    if (preview.itemsToInsert.length > 0) {
      await tx.insert(shootTimelineItems).values(
        preview.itemsToInsert.map((item) => ({
          id: generateUuidV7(),
          shootId: shoot.id,
          locationId: item.locationId,
          startsAt: item.startsAt,
          endsAt: null,
          title: item.title,
          description: item.description,
          order: item.order,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }

    await tx
      .update(questionnaires)
      .set({
        timelineSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(questionnaires.id, questionnaire.id));

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'questionnaire.timeline_synced',
        targetType: 'questionnaire',
        targetId: questionnaire.id,
        outcome: 'success',
        metadata: {
          questionnaire_id: questionnaire.id,
          project_id: questionnaire.projectId,
          client_id: questionnaire.clientId,
          shoot_id: shoot.id,
          synced_item_count: preview.itemsToInsert.length,
          sync_mode: validated.mode,
        },
      },
      tx,
    );

    logger.info(
      {
        questionnaireId: questionnaire.id,
        shootId: shoot.id,
        mode: validated.mode,
        insertedCount: preview.itemsToInsert.length,
        replacedCount,
      },
      'Questionnaire timeline synced to shoot run-of-show',
    );

    return {
      questionnaireId: questionnaire.id,
      shootId: shoot.id,
      mode: validated.mode,
      insertedCount: preview.itemsToInsert.length,
      replacedCount,
      skippedCount: preview.skippedRows.length,
      timelineSyncedAt: now,
    };
  });
}
