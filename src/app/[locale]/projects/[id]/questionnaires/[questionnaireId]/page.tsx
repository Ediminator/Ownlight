import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { z } from 'zod';
import { requireOwner } from '@/server/auth/guards';
import { getProjectDetail } from '@/server/projects/service';
import { getClientById } from '@/server/clients/repo';
import { getStudioSettings } from '@/server/settings/repo';
import {
  getQuestionnaireDetailForOwner,
  QuestionnaireNotFoundError,
} from '@/server/questionnaires/repo';
import { listQuestionnaireTemplates } from '@/server/questionnaires/template-repo';
import { QuestionnaireWorkspace } from '@/components/questionnaires/questionnaire-response-viewer';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface QuestionnaireDetailPageProps {
  params: Promise<{ locale: string; id: string; questionnaireId: string }>;
}

const uuidSchema = z.string().uuid();

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string; questionnaireId: string }>;
}): Promise<Metadata> {
  const { id, questionnaireId } = await params;
  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(questionnaireId).success) {
    return { title: 'Questionnaire · Ownlight' };
  }

  try {
    await requireOwner();
    const detail = await getQuestionnaireDetailForOwner(questionnaireId);
    if (detail.questionnaire.projectId !== id) {
      return { title: 'Questionnaire · Ownlight' };
    }
    return {
      title: `${detail.questionnaire.title} · Ownlight`,
    };
  } catch {
    return { title: 'Questionnaire · Ownlight' };
  }
}

export default async function QuestionnaireDetailPage({ params }: QuestionnaireDetailPageProps) {
  const { locale, id, questionnaireId } = await params;

  try {
    await requireOwner();
  } catch {
    redirect(
      `/${locale}/sign-in?callbackUrl=/${locale}/projects/${id}/questionnaires/${questionnaireId}`,
    );
    return null;
  }

  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(questionnaireId).success) {
    notFound();
    return null;
  }

  let detail;
  try {
    detail = await getQuestionnaireDetailForOwner(questionnaireId);
  } catch (err) {
    if (err instanceof QuestionnaireNotFoundError) {
      notFound();
      return null;
    }
    throw err;
  }

  if (detail.questionnaire.projectId !== id) {
    notFound();
    return null;
  }

  const [projectDetail, studioSettings] = await Promise.all([
    getProjectDetail(id),
    getStudioSettings(),
  ]);

  if (!projectDetail) {
    notFound();
    return null;
  }

  const clientDetail = await getClientById(projectDetail.client.id);
  const templates =
    detail.questionnaire.status === 'draft'
      ? await listQuestionnaireTemplates({ activeOnly: true })
      : [];

  return (
    <QuestionnaireWorkspace
      questionnaire={detail.questionnaire}
      response={detail.response}
      files={detail.files}
      project={projectDetail.project}
      client={{
        ...projectDetail.client,
        preferredLocale: clientDetail?.client.preferredLocale ?? null,
      }}
      templates={templates}
      studioTimezone={studioSettings.timezone}
      locale={locale}
    />
  );
}
