import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';
import { CheckCircle2 } from 'lucide-react';
import { requireOwner } from '@/server/auth/guards';
import { getProjectDetail } from '@/server/projects/service';
import { ProjectDetailView } from '@/components/projects/project-detail-view';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface ProjectDetailPageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams?: Promise<{ contractSent?: string; contractNumber?: string }>;
}

const uuidSchema = z.string().uuid();
const CONTRACT_NUMBER_REGEX = /^CTR-\d{4}-\d{4}$/;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const uuidParsed = uuidSchema.safeParse(id);
  if (!uuidParsed.success) {
    return { title: 'Project · Ownlight' };
  }

  try {
    const detail = await getProjectDetail(id);
    if (!detail) {
      return { title: 'Project Not Found · Ownlight' };
    }
    return {
      title: `${detail.project.title} · Ownlight`,
    };
  } catch {
    return { title: 'Project · Ownlight' };
  }
}

export default async function ProjectDetailPage({ params, searchParams }: ProjectDetailPageProps) {
  const { locale, id } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;

  try {
    await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/projects/${id}`);
    return null;
  }

  const uuidParsed = uuidSchema.safeParse(id);
  if (!uuidParsed.success) {
    notFound();
    return null;
  }

  const projectDetail = await getProjectDetail(id);
  if (!projectDetail) {
    notFound();
    return null;
  }

  const showContractSent = resolvedSearchParams?.contractSent === '1';
  const rawContractNumber = resolvedSearchParams?.contractNumber ?? '';
  const validContractNumber = CONTRACT_NUMBER_REGEX.test(rawContractNumber)
    ? rawContractNumber
    : null;

  let contractSentMessage: string | null = null;
  if (showContractSent) {
    const tDetail = await getTranslations({ locale, namespace: 'projects.detail' });
    contractSentMessage = validContractNumber
      ? tDetail('contractSentWithNumberNotification', { contractNumber: validContractNumber })
      : tDetail('contractSentNotification');
  }

  return (
    <div className="space-y-4">
      {contractSentMessage && (
        <div
          role="status"
          data-testid="contract-sent-notification"
          className="max-w-7xl mx-auto rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{contractSentMessage}</span>
        </div>
      )}
      <ProjectDetailView initialData={projectDetail} locale={locale} />
    </div>
  );
}
