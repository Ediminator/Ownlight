import 'server-only';
import { inArray, gte, or, and, eq } from 'drizzle-orm';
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

    const rows = await tx
      .selectDistinct({ clientId: questionnaires.clientId })
      .from(questionnaires)
      .leftJoin(
        questionnaireResponses,
        eq(questionnaireResponses.questionnaireId, questionnaires.id),
      )
      .where(
        and(
          inArray(questionnaires.clientId, [...candidateIds]),
          or(
            gte(questionnaireResponses.draftSavedAt, since),
            gte(questionnaires.submittedAt, since),
          ),
        ),
      );

    return rows.map((r) => r.clientId);
  },
};
