import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { z } from 'zod';
import { requireOwner } from '@/server/auth/guards';
import { getProjectDetail } from '@/server/projects/service';
import { getClientById } from '@/server/clients/repo';
import { listQuestionnaireTemplates } from '@/server/questionnaires/template-repo';
import { QuestionnaireComposer } from '@/components/questionnaires/questionnaire-composer';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface NewQuestionnairePageProps {
  params: Promise<{ locale: string; id: string }>;
}

const uuidSchema = z.string().uuid();

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return { title: 'New Questionnaire · Ownlight' };
  }

  try {
    await requireOwner();
    const detail = await getProjectDetail(id);
    if (!detail) {
      return { title: 'Project Not Found · Ownlight' };
    }
    return {
      title: `New Questionnaire · ${detail.project.title} · Ownlight`,
    };
  } catch {
    return { title: 'New Questionnaire · Ownlight' };
  }
}

export default async function NewQuestionnairePage({ params }: NewQuestionnairePageProps) {
  const { locale, id } = await params;

  try {
    await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/projects/${id}/questionnaires/new`);
    return null;
  }

  if (!uuidSchema.safeParse(id).success) {
    notFound();
    return null;
  }

  const [projectDetail, templates] = await Promise.all([
    getProjectDetail(id),
    listQuestionnaireTemplates({ activeOnly: true }),
  ]);

  if (!projectDetail) {
    notFound();
    return null;
  }

  const clientDetail = await getClientById(projectDetail.client.id);

  return (
    <QuestionnaireComposer
      project={projectDetail.project}
      client={{
        ...projectDetail.client,
        preferredLocale: clientDetail?.client.preferredLocale ?? null,
      }}
      templates={templates}
      initialQuestionnaire={null}
      locale={locale}
    />
  );
}
