import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { z } from 'zod';
import { requireOwner } from '@/server/auth/guards';
import { getProjectDetail } from '@/server/projects/service';
import { getClientById } from '@/server/clients/repo';
import { listContractTemplates } from '@/server/contracts/template-repo';
import { getStudioSigningProfile } from '@/server/studio/signing-settings';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';
import { ContractComposer } from '@/components/contracts/contract-composer';
import type { ContractComposerShoot } from '@/components/contracts/contract-composer-helpers';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface ContractNewPageProps {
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
    return { title: 'New Contract · Ownlight' };
  }

  try {
    await requireOwner();
    const detail = await getProjectDetail(id);
    if (!detail) {
      return { title: 'Project Not Found · Ownlight' };
    }
    return {
      title: `New Contract · ${detail.project.title} · Ownlight`,
    };
  } catch {
    return { title: 'New Contract · Ownlight' };
  }
}

export default async function ContractNewPage({ params }: ContractNewPageProps) {
  const { locale, id } = await params;

  try {
    await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/projects/${id}/contracts/new`);
    return null;
  }

  if (!uuidSchema.safeParse(id).success) {
    notFound();
    return null;
  }

  const [projectDetail, templates, studioSettings, acceptedProposal] = await Promise.all([
    getProjectDetail(id),
    listContractTemplates({ activeOnly: true }),
    getStudioSigningProfile(),
    getAcceptedProposalForProject(id),
  ]);

  if (!projectDetail) {
    notFound();
    return null;
  }

  const clientDetail = await getClientById(projectDetail.client.id);
  const primaryAddress = clientDetail?.addresses[0];
  const firstShoot = projectDetail.shoots[0];
  const firstLocation = firstShoot
    ? projectDetail.locations.find((l) => l.shootId === firstShoot.id)
    : undefined;

  const primaryShoot: ContractComposerShoot | null = firstShoot
    ? {
        startsAt: firstShoot.startsAt,
        timezone: firstShoot.timezone,
        locationName: firstLocation?.name ?? null,
        locationAddress: firstLocation
          ? [
              firstLocation.addressLine1,
              firstLocation.addressLine2,
              [firstLocation.postalCode, firstLocation.city].filter(Boolean).join(' '),
              firstLocation.countryCode,
            ]
              .filter((p) => Boolean(p?.trim()))
              .join(', ')
          : null,
      }
    : null;

  return (
    <ContractComposer
      project={projectDetail.project}
      client={{
        ...projectDetail.client,
        addressLine1: primaryAddress?.line1 ?? null,
        addressLine2: primaryAddress?.line2 ?? null,
        city: primaryAddress?.city ?? null,
        postalCode: primaryAddress?.postalCode ?? null,
        countryCode: primaryAddress?.countryCode ?? null,
        preferredLocale: clientDetail?.client.preferredLocale ?? null,
      }}
      primaryShoot={primaryShoot}
      templates={templates}
      studioSettings={studioSettings}
      acceptedProposal={acceptedProposal}
      initialContract={null}
      locale={locale}
    />
  );
}
