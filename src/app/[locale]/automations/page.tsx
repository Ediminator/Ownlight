import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireOwner } from '@/server/auth/guards';
import {
  listAutomationsService,
  getPendingAutomationRunCountsService,
  listAutomationRunsService,
  listEmailMessagesService,
  listAutomationProjectOptionsService,
} from '@/server/automations/service';
import { listEmailTemplates } from '@/server/email/templates-repo';
import { getPipelineStages } from '@/server/projects/stages';
import { listContractTemplates } from '@/server/contracts/template-repo';
import { listQuestionnaireTemplates } from '@/server/questionnaires/template-repo';
import { getStudioSettings } from '@/server/settings/repo';
import { AutomationsWorkspace } from '@/components/automations/automations-workspace';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AutomationsPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: AutomationsPageProps): Promise<Metadata> {
  const { locale } = await params;
  try {
    const t = await getTranslations({ locale, namespace: 'pages.automations' });
    return {
      title: `${t('title')} · Ownlight`,
    };
  } catch {
    return {
      title: locale === 'de' ? 'Automatisierungen · Ownlight' : 'Automations · Ownlight',
    };
  }
}

export default async function AutomationsPage({ params }: AutomationsPageProps) {
  const { locale } = await params;

  let auth;
  try {
    auth = await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/automations`);
    return null;
  }

  const resolvedLocale = locale === 'de' ? 'de' : 'en';
  const [
    tPages,
    initialAutomations,
    initialPendingCounts,
    runsResult,
    emailMessagesResult,
    projects,
    rawEmailTemplates,
    rawStages,
    rawContractTemplates,
    rawQuestionnaireTemplates,
    studioSettings,
  ] = await Promise.all([
    getTranslations({ locale: resolvedLocale, namespace: 'pages.automations' }),
    listAutomationsService({}, { auth }),
    getPendingAutomationRunCountsService({ auth }),
    listAutomationRunsService({ limit: 50, offset: 0 }, { auth }),
    listEmailMessagesService({ limit: 50, offset: 0 }, { auth }),
    listAutomationProjectOptionsService({ auth }),
    listEmailTemplates({}, auth),
    getPipelineStages(),
    listContractTemplates({ activeOnly: true }, auth),
    listQuestionnaireTemplates({ activeOnly: true }, auth),
    getStudioSettings(),
  ]);

  const stages = rawStages.map((s) => ({
    id: s.id,
    key: s.key,
    name: s.name,
  }));

  const emailTemplates = rawEmailTemplates.map((tpl) => ({
    id: tpl.id,
    name: tpl.name,
    slug: tpl.slug,
    category: tpl.category,
    isActive: tpl.isActive,
  }));

  const contractTemplates = rawContractTemplates.map((tpl) => ({
    id: tpl.id,
    name: tpl.name,
  }));

  const questionnaireTemplates = rawQuestionnaireTemplates.map((tpl) => ({
    id: tpl.id,
    name: tpl.name,
  }));

  return (
    <div className="container mx-auto px-4 py-6 max-w-6xl space-y-6" data-testid="automations-page">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          {tPages('title')}
        </h1>
        <p className="text-sm text-muted-foreground max-w-2xl">{tPages('description')}</p>
      </header>

      <AutomationsWorkspace
        initialAutomations={initialAutomations}
        initialPendingCounts={initialPendingCounts}
        initialRuns={runsResult.items}
        initialEmailMessages={emailMessagesResult.items}
        projects={projects}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        locale={resolvedLocale}
        studioTimezone={studioSettings.timezone}
      />
    </div>
  );
}
