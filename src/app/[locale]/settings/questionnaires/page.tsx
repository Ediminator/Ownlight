import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireOwner } from '@/server/auth/guards';
import { listQuestionnaireTemplates } from '@/server/questionnaires/template-repo';
import { SettingsNav } from '@/components/settings/settings-nav';
import { QuestionnaireTemplatesList } from '@/components/settings/questionnaire-templates-list';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  try {
    const t = await getTranslations({ locale, namespace: 'settings.questionnaires' });
    return {
      title: `${t('title')} · Ownlight`,
    };
  } catch {
    return {
      title:
        locale === 'de' ? 'Fragebogen-Vorlagen · Ownlight' : 'Questionnaire Templates · Ownlight',
    };
  }
}

export default async function QuestionnaireTemplatesSettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  try {
    await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/settings/questionnaires`);
  }

  const templates = await listQuestionnaireTemplates();
  const resolvedLocale = locale === 'de' ? 'de' : 'en';

  return (
    <div className="container mx-auto px-4 py-6">
      <SettingsNav />
      <QuestionnaireTemplatesList initialTemplates={templates} locale={resolvedLocale} />
    </div>
  );
}
