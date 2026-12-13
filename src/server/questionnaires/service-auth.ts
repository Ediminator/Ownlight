import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import {
  questionnaires,
  type QuestionnaireLocale,
  type QuestionnaireStatus,
} from '@/server/db/schema/questionnaires';
import { projects } from '@/server/db/schema/projects';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import { resolveRepoAuth, UnauthenticatedError, type RepoAuthInput } from '@/server/auth/repo-auth';
import { QuestionnaireForbiddenError } from './errors';

export { QuestionnaireForbiddenError };

export interface QuestionnaireTokenSessionAuth {
  tokenSession: {
    tokenHash: string;
    questionnaireId?: string;
    client?: DbClient;
  };
}

export interface QuestionnairePortalSessionAuth {
  portalSession: {
    projectId: string;
    clientId: string;
    questionnaireId?: string;
    client?: DbClient;
  };
}

export type QuestionnaireServiceAuthInput =
  RepoAuthInput | QuestionnaireTokenSessionAuth | QuestionnairePortalSessionAuth;

export interface AuthorizedPublicQuestionnaire {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  description: string | null;
  locale: QuestionnaireLocale;
  status: QuestionnaireStatus;
  schemaSnapshot: QuestionnaireFormSchema;
  schemaSha256: string;
  dueAt: Date | null;
  validUntil: Date | null;
}

export type QuestionnaireServiceAuthResult =
  | { kind: 'owner' }
  | { kind: 'token'; questionnaire: AuthorizedPublicQuestionnaire }
  | {
      kind: 'portalSession';
      projectId: string;
      clientId: string;
      questionnaire?: AuthorizedPublicQuestionnaire;
    };

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isTokenSessionAuth(
  input: QuestionnaireServiceAuthInput | undefined,
): input is QuestionnaireTokenSessionAuth {
  if (input === null || input === undefined || typeof input !== 'object') {
    return false;
  }
  if (!('tokenSession' in input)) {
    return false;
  }
  const maybeSession: unknown = input.tokenSession;
  return maybeSession !== null && maybeSession !== undefined && typeof maybeSession === 'object';
}

function isPortalSessionAuth(
  input: QuestionnaireServiceAuthInput | undefined,
): input is QuestionnairePortalSessionAuth {
  if (input === null || input === undefined || typeof input !== 'object') {
    return false;
  }
  if (!('portalSession' in input)) {
    return false;
  }
  const maybeSession: unknown = input.portalSession;
  return maybeSession !== null && maybeSession !== undefined && typeof maybeSession === 'object';
}

const PUBLIC_QUESTIONNAIRE_SELECT = {
  id: questionnaires.id,
  projectId: questionnaires.projectId,
  clientId: questionnaires.clientId,
  title: questionnaires.title,
  description: questionnaires.description,
  locale: questionnaires.locale,
  status: questionnaires.status,
  schemaSnapshot: questionnaires.schemaSnapshot,
  schemaSha256: questionnaires.schemaSha256,
  dueAt: questionnaires.dueAt,
  validUntil: questionnaires.validUntil,
};

/**
 * Enforces dual service authorization for questionnaire operations (TASK-0079 / ADR-0020 §3):
 * 1. Authenticated studio owner (`resolveRepoAuth` -> `requireOwner()`), OR
 * 2. Verified, unrevoked, non-expired, non-archived cookieless token session (`tokenSession`), OR
 * 3. Future E9 Client Portal session (`portalSession`) scoped strictly to `projectId` + `clientId`.
 *
 * Public projections intentionally omit `internalNotes`, `tokenEncrypted`, and `tokenHash`.
 */
export async function resolveQuestionnaireServiceAuth(
  authOrOptions?: QuestionnaireServiceAuthInput,
  explicitClient?: DbClient,
): Promise<QuestionnaireServiceAuthResult> {
  if (
    authOrOptions !== null &&
    authOrOptions !== undefined &&
    typeof authOrOptions === 'object' &&
    'tokenSession' in authOrOptions
  ) {
    if (!isTokenSessionAuth(authOrOptions)) {
      throw new QuestionnaireForbiddenError('Invalid questionnaire token session');
    }

    const { tokenHash, questionnaireId, client: tokenClient } = authOrOptions.tokenSession;
    if (!tokenHash || !SHA256_HEX_REGEX.test(tokenHash)) {
      throw new QuestionnaireForbiddenError('Invalid questionnaire token session');
    }
    if (questionnaireId !== undefined && !UUID_REGEX.test(questionnaireId)) {
      throw new QuestionnaireForbiddenError('Invalid questionnaire ID in token session');
    }

    const dbClient = tokenClient ?? explicitClient ?? defaultDb;
    const predicates = [
      eq(questionnaires.tokenHash, tokenHash.toLowerCase()),
      isNull(questionnaires.tokenRevokedAt),
    ];
    if (questionnaireId !== undefined) {
      predicates.push(eq(questionnaires.id, questionnaireId));
    }

    const [row] = await dbClient
      .select(PUBLIC_QUESTIONNAIRE_SELECT)
      .from(questionnaires)
      .where(and(...predicates))
      .limit(1);

    if (!row) {
      throw new QuestionnaireForbiddenError('Questionnaire access token is invalid or revoked');
    }

    if (row.status === 'draft' || row.status === 'expired' || row.status === 'archived') {
      throw new QuestionnaireForbiddenError('Questionnaire is not accessible via access token');
    }

    if (row.validUntil && row.validUntil.getTime() <= Date.now()) {
      throw new QuestionnaireForbiddenError('Questionnaire access token has expired');
    }

    return { kind: 'token', questionnaire: row };
  }

  if (
    authOrOptions !== null &&
    authOrOptions !== undefined &&
    typeof authOrOptions === 'object' &&
    'portalSession' in authOrOptions
  ) {
    if (!isPortalSessionAuth(authOrOptions)) {
      throw new QuestionnaireForbiddenError('Invalid questionnaire portal session');
    }

    const {
      projectId,
      clientId,
      questionnaireId,
      client: portalClient,
    } = authOrOptions.portalSession;
    if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(clientId)) {
      throw new QuestionnaireForbiddenError('Invalid project or client scope in portal session');
    }
    if (questionnaireId !== undefined && !UUID_REGEX.test(questionnaireId)) {
      throw new QuestionnaireForbiddenError('Invalid questionnaire ID in portal session');
    }

    const dbClient = portalClient ?? explicitClient ?? defaultDb;
    const [projectRow] = await dbClient
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.clientId, clientId)))
      .limit(1);

    if (!projectRow) {
      throw new QuestionnaireForbiddenError('Portal session does not own the requested project');
    }

    if (questionnaireId !== undefined) {
      const [qRow] = await dbClient
        .select(PUBLIC_QUESTIONNAIRE_SELECT)
        .from(questionnaires)
        .where(
          and(
            eq(questionnaires.id, questionnaireId),
            eq(questionnaires.projectId, projectId),
            eq(questionnaires.clientId, clientId),
          ),
        )
        .limit(1);

      if (!qRow || qRow.status === 'draft' || qRow.status === 'archived') {
        throw new QuestionnaireForbiddenError('Questionnaire is not accessible via portal session');
      }

      return { kind: 'portalSession', projectId, clientId, questionnaire: qRow };
    }

    return { kind: 'portalSession', projectId, clientId };
  }

  try {
    await resolveRepoAuth(authOrOptions, explicitClient);
    return { kind: 'owner' };
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      throw new QuestionnaireForbiddenError('Authentication required or access forbidden');
    }
    throw err;
  }
}
