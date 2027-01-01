import { NextRequest, NextResponse } from 'next/server';
import type { DbClient } from '@/server/db/client';
import type { StorageDriver } from '@/server/storage/driver';
import {
  handlePortalQuestionnaireFileDelete,
  handlePortalQuestionnaireFileDownload,
} from '@/server/portal/proxy-handlers';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ token: string; questionnaireId: string; fileId: string }>;
  client?: DbClient;
  fileDriver?: StorageDriver;
  storageDir?: string;
}

/**
 * Cookieless portal questionnaire file download proxy at
 * `GET /api/public/portal/[token]/questionnaires/[questionnaireId]/files/[fileId]`.
 */
export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { token, questionnaireId, fileId } = await context.params;
  return await handlePortalQuestionnaireFileDownload(
    request,
    'token',
    { token, questionnaireId, fileId },
    {
      client: context.client,
      fileDriver: context.fileDriver,
      storageDir: context.storageDir,
    },
  );
}

/**
 * Cookieless portal questionnaire file delete proxy at
 * `DELETE /api/public/portal/[token]/questionnaires/[questionnaireId]/files/[fileId]`.
 */
export async function DELETE(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { token, questionnaireId, fileId } = await context.params;
  return await handlePortalQuestionnaireFileDelete(
    request,
    'token',
    { token, questionnaireId, fileId },
    {
      client: context.client,
      fileDriver: context.fileDriver,
      storageDir: context.storageDir,
    },
  );
}
