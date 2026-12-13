import { inArray, gte, and, eq } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { questionnaires, questionnaireResponses } from '@/server/db/schema/questionnaires';
import type { ActivityProvider } from '@/server/clients/activity';

/**
 * Retention sweep activity provider for questionnaires (TASK-0079 / ADR-0020 §8.3).
 * Identifies clients with recent draft autosaves (`draft_saved_at >= since`) or
 * questionnaire submissions (`submitted_at >= since`), protecting active client
 * relationships from premature inactivity deletion.
 */
export const questionnairesActivityProvider: ActivityProvider = {
  id: 'questionnaires',

  activeClientIds: async (
    tx: DbClient,
    since: Date,
    candidateIds: readonly string[],
  ): Promise<string[]> => {
    if (candidateIds.length === 0) {
      return [];
    }

    const activeIds = new Set<string>();
    const candidateList = [...candidateIds];

    const submittedRows = await tx
      .selectDistinct({ clientId: questionnaires.clientId })
      .from(questionnaires)
      .where(
        and(
          inArray(questionnaires.clientId, candidateList),
          gte(questionnaires.submittedAt, since),
        ),
      );

    for (const row of submittedRows) {
      activeIds.add(row.clientId);
    }

    const draftSavedRows = await tx
      .selectDistinct({ clientId: questionnaires.clientId })
      .from(questionnaireResponses)
      .innerJoin(questionnaires, eq(questionnaireResponses.questionnaireId, questionnaires.id))
      .where(
        and(
          inArray(questionnaires.clientId, candidateList),
          gte(questionnaireResponses.draftSavedAt, since),
        ),
      );

    for (const row of draftSavedRows) {
      activeIds.add(row.clientId);
    }

    return [...activeIds];
  },
};
