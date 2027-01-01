import { NextRequest, NextResponse } from 'next/server';
import type { DbClient } from '@/server/db/client';
import type { ContractStorageDriver } from '@/server/contracts/storage';
import { handlePortalContractPdfDownload } from '@/server/portal/proxy-handlers';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ contractId: string }>;
  client?: DbClient;
  contractDriver?: ContractStorageDriver;
  storageDir?: string;
}

/**
 * Cookie-session portal contract PDF proxy at `GET /api/portal/session/contracts/[contractId]/pdf`.
 */
export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { contractId } = await context.params;
  return await handlePortalContractPdfDownload(
    request,
    'session',
    { contractId },
    {
      client: context.client,
      contractDriver: context.contractDriver,
      storageDir: context.storageDir,
    },
  );
}
