import { NextRequest, NextResponse } from 'next/server';
import type { DbClient } from '@/server/db/client';
import type { StorageDriver } from '@/server/storage/driver';
import { handlePortalQuestionnaireFileUpload } from '@/server/portal/proxy-handlers';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ token: string; questionnaireId: string }>;
  client?: DbClient;
  fileDriver?: StorageDriver;
  storageDir?: string;
}

/**
 * Cookieless portal questionnaire file upload proxy at
 * `POST /api/public/portal/[token]/questionnaires/[questionnaireId]/files`.
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { token, questionnaireId } = await context.params;
  return await handlePortalQuestionnaireFileUpload(
    request,
    'token',
    { token, questionnaireId },
    {
      client: context.client,
      fileDriver: context.fileDriver,
      storageDir: context.storageDir,
    },
  );
}
