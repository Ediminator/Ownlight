import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts, type ContractStatus } from '@/server/db/schema/contracts';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { ContractForbiddenError } from './repo';

export interface ContractTokenSessionAuth {
  tokenSession: {
    contractId: string;
    tokenHash: string;
    client?: DbClient;
  };
}

export type ContractServiceAuthInput = RepoAuthInput | ContractTokenSessionAuth;

export interface AuthorizedTokenContract {
  id: string;
  contractNumber: string;
  status: ContractStatus;
  validUntil: Date | null;
  pdfStorageKey: string | null;
  pdfSha256: string | null;
}

export type ContractServiceAuthResult =
  { kind: 'owner' } | { kind: 'token'; contract: AuthorizedTokenContract };

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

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

/**
 * Enforces contract PDF/storage access authorization (TASK-0067 AC-8 / ADR-0019 §3.3).
 * Access is restricted strictly to:
 * 1. An authenticated studio owner (`resolveRepoAuth` -> `requireOwner()`), OR
 * 2. A verified, unrevoked, non-expired public signing token session, returning the bound
 *    contract record so callers can enforce object-level ownership (`I1-S01`, `I1-V01`).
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
      .select({
        id: contracts.id,
        contractNumber: contracts.contractNumber,
        status: contracts.status,
        validUntil: contracts.validUntil,
        pdfStorageKey: contracts.pdfStorageKey,
        pdfSha256: contracts.pdfSha256,
      })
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

  await resolveRepoAuth(authOrOptions, explicitClient);
  return { kind: 'owner' };
}
