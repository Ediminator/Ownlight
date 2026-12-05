import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts } from '@/server/db/schema/contracts';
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

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

function isTokenSessionAuth(
  input: ContractServiceAuthInput | undefined,
): input is ContractTokenSessionAuth {
  return (
    input !== null &&
    input !== undefined &&
    typeof input === 'object' &&
    'tokenSession' in input &&
    typeof input.tokenSession === 'object'
  );
}

/**
 * Enforces contract PDF/storage access authorization (TASK-0067 AC-8 / ADR-0019 §3.3).
 * Access is restricted strictly to:
 * 1. An authenticated studio owner (`resolveRepoAuth` -> `requireOwner()`), OR
 * 2. A verified, unrevoked, non-expired public signing token session.
 */
export async function resolveContractServiceAuth(
  authOrOptions?: ContractServiceAuthInput,
  explicitClient?: DbClient,
): Promise<void> {
  if (isTokenSessionAuth(authOrOptions)) {
    const { contractId, tokenHash, client: tokenClient } = authOrOptions.tokenSession;
    if (!contractId || !tokenHash || !SHA256_HEX_REGEX.test(tokenHash)) {
      throw new ContractForbiddenError('Invalid contract signing token session');
    }

    const dbClient = tokenClient ?? explicitClient ?? defaultDb;
    const [row] = await dbClient
      .select({
        id: contracts.id,
        status: contracts.status,
        validUntil: contracts.validUntil,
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

    return;
  }

  await resolveRepoAuth(authOrOptions, explicitClient);
}
