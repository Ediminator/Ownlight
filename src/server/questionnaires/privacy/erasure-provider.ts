import 'server-only';
import { eq, inArray, count } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import type { ErasureProvider, ErasureSubject } from '@/server/privacy/erasure/types';
import { createQuestionnaireErasureStorageDeleter } from '../storage';

export interface QuestionnairesErasureProviderOptions {
  deleteStorageAsset?: (storageKey: string) => Promise<void>;
}

/**
 * Factory for the Questionnaires GDPR Art. 17 Erasure Provider (TASK-0079 / ADR-0020 §8.3).
 * Registered before `projectsErasureProvider` so private storage files are purged prior to
 * project SQL cascades. Imposes no 10-year §147 AO hold (active shoots remain protected by
 * `projectsHoldProvider`).
 */
export function createQuestionnairesErasureProvider(
  options: QuestionnairesErasureProviderOptions = {},
): ErasureProvider {
  return {
    id: 'questionnaires',
    category: 'questionnaires',
    coveredTables: ['questionnaires', 'questionnaire_responses', 'questionnaire_files'] as const,
    subjectKinds: ['client', 'contact'] as const,

    plan: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
      if (subject.kind !== 'client') {
        return 0;
      }

      const [res] = await tx
        .select({ count: count() })
        .from(questionnaires)
        .where(eq(questionnaires.clientId, subject.clientId));

      return res?.count ?? 0;
    },

    erase: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
      if (subject.kind !== 'client') {
        return 0;
      }

      const qRows = await tx
        .select({ id: questionnaires.id })
        .from(questionnaires)
        .where(eq(questionnaires.clientId, subject.clientId));

      const questionnaireIds = qRows.map((row) => row.id);

      const fileRows =
        questionnaireIds.length > 0
          ? await tx
              .select({ id: questionnaireFiles.id, storageKey: questionnaireFiles.storageKey })
              .from(questionnaireFiles)
              .where(inArray(questionnaireFiles.questionnaireId, questionnaireIds))
          : await tx
              .select({ id: questionnaireFiles.id, storageKey: questionnaireFiles.storageKey })
              .from(questionnaireFiles)
              .where(eq(questionnaireFiles.clientId, subject.clientId));

      if (options.deleteStorageAsset) {
        for (const file of fileRows) {
          await options.deleteStorageAsset(file.storageKey);
        }
      }

      await tx.delete(questionnaireFiles).where(eq(questionnaireFiles.clientId, subject.clientId));

      if (questionnaireIds.length === 0) {
        return 0;
      }

      await tx
        .delete(questionnaireResponses)
        .where(inArray(questionnaireResponses.questionnaireId, questionnaireIds));

      const deleted = await tx
        .delete(questionnaires)
        .where(eq(questionnaires.clientId, subject.clientId))
        .returning({ id: questionnaires.id });

      return deleted.length;
    },
  };
}

/**
 * Default Questionnaires Erasure Provider registered in the erasure registry.
 */
export const questionnairesErasureProvider: ErasureProvider = createQuestionnairesErasureProvider({
  deleteStorageAsset: createQuestionnaireErasureStorageDeleter(),
});
