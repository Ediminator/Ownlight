import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts, type ContractStatus } from '@/server/db/schema/contracts';
import { projects } from '@/server/db/schema/projects';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { ContractForbiddenError } from './repo';

export interface ContractTokenSessionAuth {
  tokenSession: {
    contractId: string;
    tokenHash: string;
    client?: DbClient;
  };
}

export interface ContractPortalSessionAuth {
  portalSession: {
    projectId: string;
    clientId: string;
    contractId?: string;
    client?: DbClient;
  };
}

export type ContractServiceAuthInput =
  RepoAuthInput | ContractTokenSessionAuth | ContractPortalSessionAuth;

export interface AuthorizedTokenContract {
  id: string;
  projectId: string;
  clientId: string;
  contractNumber: string;
  status: ContractStatus;
  validUntil: Date | null;
  pdfStorageKey: string | null;
  pdfSha256: string | null;
}

export type ContractServiceAuthResult =
  | { kind: 'owner' }
  | { kind: 'token'; contract: AuthorizedTokenContract }
  | {
      kind: 'portalSession';
      projectId: string;
      clientId: string;
      contract?: AuthorizedTokenContract;
    };

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isTokenSessionAuth(
  input: ContractServiceAuthInput | undefined,
): input is ContractTokenSessionAuth {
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
  input: ContractServiceAuthInput | undefined,
): input is ContractPortalSessionAuth {
  if (input === null || input === undefined || typeof input !== 'object') {
    return false;
  }
  if (!('portalSession' in input)) {
    return false;
  }
  const maybeSession: unknown = input.portalSession;
  return maybeSession !== null && maybeSession !== undefined && typeof maybeSession === 'object';
}

const PUBLIC_CONTRACT_SELECT = {
  id: contracts.id,
  projectId: contracts.projectId,
  clientId: contracts.clientId,
  contractNumber: contracts.contractNumber,
  status: contracts.status,
  validUntil: contracts.validUntil,
  pdfStorageKey: contracts.pdfStorageKey,
  pdfSha256: contracts.pdfSha256,
};

/**
 * Enforces contract PDF/storage & signing authorization (TASK-0067 AC-8 / TASK-0109 AC-4 / ADR-0019 §3.3 / ADR-0022 §3).
 * Access is restricted strictly to:
 * 1. An authenticated studio owner (`resolveRepoAuth` -> `requireOwner()`), OR
 * 2. A verified, unrevoked, non-expired public signing token session (`tokenSession`), OR
 * 3. A verified E9 Client Portal session (`portalSession`) scoped strictly to `projectId` + `clientId`.
 */
export async function resolveContractServiceAuth(
  authOrOptions?: ContractServiceAuthInput,
  explicitClient?: DbClient,
): Promise<ContractServiceAuthResult> {
  if (
    authOrOptions !== null &&
    authOrOptions !== undefined &&
    typeof authOrOptions === 'object' &&
    'tokenSession' in authOrOptions
  ) {
    if (!isTokenSessionAuth(authOrOptions)) {
      throw new ContractForbiddenError('Invalid contract signing token session');
    }
    const { contractId, tokenHash, client: tokenClient } = authOrOptions.tokenSession;
    if (!contractId || !tokenHash || !SHA256_HEX_REGEX.test(tokenHash)) {
      throw new ContractForbiddenError('Invalid contract signing token session');
    }

    const dbClient = tokenClient ?? explicitClient ?? defaultDb;
    const [row] = await dbClient
      .select(PUBLIC_CONTRACT_SELECT)
      .from(contracts)
      .where(
        and(
          eq(contracts.id, contractId),
          eq(contracts.tokenHash, tokenHash.toLowerCase()),
          isNull(contracts.tokenRevokedAt),
        ),
      )
      .limit(1);

    if (!row) {
      throw new ContractForbiddenError('Contract signing token is invalid or revoked');
    }

    if (
      row.status === 'draft' ||
      row.status === 'voided' ||
      row.status === 'declined' ||
      row.status === 'superseded'
    ) {
      throw new ContractForbiddenError('Contract is not accessible via signing token');
    }

    if (row.status !== 'signed' && row.validUntil && row.validUntil.getTime() <= Date.now()) {
      throw new ContractForbiddenError('Contract signing token has expired');
    }

    return { kind: 'token', contract: row };
  }

  if (
    authOrOptions !== null &&
    authOrOptions !== undefined &&
    typeof authOrOptions === 'object' &&
    'portalSession' in authOrOptions
  ) {
    if (!isPortalSessionAuth(authOrOptions)) {
      throw new ContractForbiddenError('Invalid contract portal session');
    }

    const { projectId, clientId, contractId, client: portalClient } = authOrOptions.portalSession;
    if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(clientId)) {
      throw new ContractForbiddenError('Invalid project or client scope in portal session');
    }
    if (contractId !== undefined && !UUID_REGEX.test(contractId)) {
      throw new ContractForbiddenError('Invalid contract ID in portal session');
    }

    const dbClient = portalClient ?? explicitClient ?? defaultDb;
    const [projectRow] = await dbClient
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.clientId, clientId)))
      .limit(1);

    if (!projectRow) {
      throw new ContractForbiddenError('Portal session does not own the requested project');
    }

    if (contractId !== undefined) {
      const [cRow] = await dbClient
        .select(PUBLIC_CONTRACT_SELECT)
        .from(contracts)
        .where(
          and(
            eq(contracts.id, contractId),
            eq(contracts.projectId, projectId),
            eq(contracts.clientId, clientId),
          ),
        )
        .limit(1);

      if (
        !cRow ||
        cRow.status === 'draft' ||
        cRow.status === 'voided' ||
        cRow.status === 'declined' ||
        cRow.status === 'superseded'
      ) {
        throw new ContractForbiddenError('Contract is not accessible via portal session');
      }

      return { kind: 'portalSession', projectId, clientId, contract: cRow };
    }

    return { kind: 'portalSession', projectId, clientId };
  }

  await resolveRepoAuth(authOrOptions, explicitClient);
  return { kind: 'owner' };
}
