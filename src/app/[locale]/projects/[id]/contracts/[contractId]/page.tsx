import type { Metadata } from 'next';
import { redirect, notFound } from 'next/navigation';
import { z } from 'zod';
import { requireOwner } from '@/server/auth/guards';
import { getProjectDetail } from '@/server/projects/service';
import { getClientById } from '@/server/clients/repo';
import { getContractById, ContractNotFoundError } from '@/server/contracts/repo';
import { listContractTemplates } from '@/server/contracts/template-repo';
import { getStudioSigningProfile } from '@/server/studio/signing-settings';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';
import { ContractComposer } from '@/components/contracts/contract-composer';
import type { ContractComposerShoot } from '@/components/contracts/contract-composer-helpers';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface ContractEditPageProps {
  params: Promise<{ locale: string; id: string; contractId: string }>;
}

const uuidSchema = z.string().uuid();

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string; contractId: string }>;
}): Promise<Metadata> {
  const { id, contractId } = await params;
  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(contractId).success) {
    return { title: 'Contract · Ownlight' };
  }

  try {
    await requireOwner();
    const contract = await getContractById(contractId);
    if (contract.projectId !== id) {
      return { title: 'Contract · Ownlight' };
    }
    return {
      title: `${contract.title} · Ownlight`,
    };
  } catch {
    return { title: 'Contract · Ownlight' };
  }
}

export default async function ContractEditPage({ params }: ContractEditPageProps) {
  const { locale, id, contractId } = await params;

  try {
    await requireOwner();
  } catch {
    redirect(`/${locale}/sign-in?callbackUrl=/${locale}/projects/${id}/contracts/${contractId}`);
    return null;
  }

  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(contractId).success) {
    notFound();
    return null;
  }

  let contract;
  try {
    contract = await getContractById(contractId);
  } catch (err) {
    if (err instanceof ContractNotFoundError) {
      notFound();
      return null;
    }
    throw err;
  }

  if (contract.projectId !== id) {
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
      initialContract={contract}
      locale={locale}
    />
  );
}
