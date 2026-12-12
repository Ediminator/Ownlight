import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockRedirect = vi.fn();
const mockNotFound = vi.fn();

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    mockRedirect(url);
  },
  notFound: () => {
    mockNotFound();
  },
}));

vi.mock('next-intl/server', () => ({
  getTranslations: vi
    .fn()
    .mockResolvedValue((key: string, values?: Record<string, unknown>) =>
      typeof values?.contractNumber === 'string' ? `${key}:${values.contractNumber}` : key,
    ),
}));

const mockRequireOwner = vi.fn();
vi.mock('@/server/auth/guards', () => ({
  requireOwner: (): Promise<unknown> => mockRequireOwner() as Promise<unknown>,
}));

const mockGetProjectDetail = vi.fn();
vi.mock('@/server/projects/service', () => ({
  getProjectDetail: (id: string): Promise<unknown> => mockGetProjectDetail(id) as Promise<unknown>,
}));

const mockGetClientById = vi.fn();
vi.mock('@/server/clients/repo', () => ({
  getClientById: (id: string): Promise<unknown> => mockGetClientById(id) as Promise<unknown>,
}));

const mockListContractTemplates = vi.fn();
vi.mock('@/server/contracts/template-repo', () => ({
  listContractTemplates: (opts: unknown): Promise<unknown> =>
    mockListContractTemplates(opts) as Promise<unknown>,
}));

const mockGetContractById = vi.fn();
vi.mock('@/server/contracts/repo', () => ({
  getContractById: (id: string): Promise<unknown> => mockGetContractById(id) as Promise<unknown>,
  ContractNotFoundError: class ContractNotFoundError extends Error {},
}));

const mockGetStudioSigningProfile = vi.fn();
vi.mock('@/server/studio/signing-settings', () => ({
  getStudioSigningProfile: (): Promise<unknown> =>
    mockGetStudioSigningProfile() as Promise<unknown>,
}));

const mockGetAcceptedProposalForProject = vi.fn();
vi.mock('@/server/proposals/accepted-summary', () => ({
  getAcceptedProposalForProject: (id: string): Promise<unknown> =>
    mockGetAcceptedProposalForProject(id) as Promise<unknown>,
}));

vi.mock('@/components/contracts/contract-composer', () => ({
  ContractComposer: () => <div data-testid="contract-composer" />,
}));

vi.mock('@/components/projects/project-detail-view', () => ({
  ProjectDetailView: () => <div data-testid="project-detail-view" />,
}));

import ContractNewPage, {
  generateMetadata as generateNewMetadata,
} from '@/app/[locale]/projects/[id]/contracts/new/page';
import ContractEditPage, {
  generateMetadata as generateEditMetadata,
} from '@/app/[locale]/projects/[id]/contracts/[contractId]/page';
import ProjectDetailPage from '@/app/[locale]/projects/[id]/page';

const PROJECT_ID = '01920000-0000-7000-8000-000000000071';
const CONTRACT_ID = '01920000-0000-7000-8000-000000000501';

describe('Contract Composer Route Pages & Project Notification Banner (TASK-0069)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireOwner.mockResolvedValue({ user: { id: 'owner-1', role: 'owner' } });
    mockGetProjectDetail.mockResolvedValue({
      project: {
        id: PROJECT_ID,
        title: 'Emma & Liam Wedding',
        projectTypeKey: 'wedding',
        currency: 'EUR',
      },
      client: { id: 'client-1', displayName: 'Emma Watson', email: 'emma@example.com' },
      shoots: [
        {
          id: 'shoot-1',
          startsAt: new Date('2026-08-15T14:00:00Z'),
          timezone: 'Europe/Berlin',
        },
      ],
      locations: [
        {
          id: 'loc-1',
          shootId: 'shoot-1',
          name: 'Orangerie',
          addressLine1: 'Spandauer Damm 10',
          addressLine2: null,
          postalCode: '14059',
          city: 'Berlin',
          countryCode: 'DE',
        },
      ],
    });
    mockGetClientById.mockResolvedValue({
      client: { id: 'client-1', preferredLocale: 'en' },
      addresses: [
        {
          line1: 'Friedrichstraße 42',
          line2: null,
          city: 'Berlin',
          postalCode: '10117',
          countryCode: 'DE',
        },
      ],
    });
    mockListContractTemplates.mockResolvedValue([]);
    mockGetStudioSigningProfile.mockResolvedValue({ studio_name: 'Lumière' });
    mockGetAcceptedProposalForProject.mockResolvedValue(null);
    mockGetContractById.mockResolvedValue({
      id: CONTRACT_ID,
      projectId: PROJECT_ID,
      title: 'Wedding Contract',
    });
  });

  it('AC-7: redirects unauthenticated visitor from ContractNewPage and ContractEditPage to sign-in', async () => {
    mockRequireOwner.mockRejectedValue(new Error('UNAUTHENTICATED'));

    await ContractNewPage({ params: Promise.resolve({ locale: 'en', id: PROJECT_ID }) });
    expect(mockRedirect).toHaveBeenCalledWith(
      `/en/sign-in?callbackUrl=/en/projects/${PROJECT_ID}/contracts/new`,
    );

    await ContractEditPage({
      params: Promise.resolve({ locale: 'de', id: PROJECT_ID, contractId: CONTRACT_ID }),
    });
    expect(mockRedirect).toHaveBeenCalledWith(
      `/de/sign-in?callbackUrl=/de/projects/${PROJECT_ID}/contracts/${CONTRACT_ID}`,
    );
  });

  it('renders ContractNewPage and ContractEditPage for authenticated owner and handles invalid UUIDs', async () => {
    const newEl = await ContractNewPage({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID }),
    });
    expect(newEl).toBeTruthy();

    const editEl = await ContractEditPage({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID, contractId: CONTRACT_ID }),
    });
    expect(editEl).toBeTruthy();

    await ContractNewPage({ params: Promise.resolve({ locale: 'en', id: 'bad-id' }) });
    expect(mockNotFound).toHaveBeenCalled();

    const newMeta = await generateNewMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID }),
    });
    expect(newMeta.title).toContain('Emma & Liam Wedding');

    const editMeta = await generateEditMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID, contractId: CONTRACT_ID }),
    });
    expect(editMeta.title).toContain('Wedding Contract');
  });

  it('I1-S01 & I1-V01: generateMetadata enforces requireOwner() before querying DB and checks projectId match', async () => {
    mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    const unauthNewMeta = await generateNewMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID }),
    });
    expect(unauthNewMeta.title).toBe('New Contract · Ownlight');
    expect(mockGetProjectDetail).not.toHaveBeenCalled();

    mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    const unauthEditMeta = await generateEditMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID, contractId: CONTRACT_ID }),
    });
    expect(unauthEditMeta.title).toBe('Contract · Ownlight');
    expect(mockGetContractById).not.toHaveBeenCalled();

    mockGetContractById.mockResolvedValueOnce({
      id: CONTRACT_ID,
      projectId: '01920000-0000-7000-8000-000000000999',
      title: 'Leaked Other Project Title',
    });
    const mismatchedMeta = await generateEditMetadata({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID, contractId: CONTRACT_ID }),
    });
    expect(mismatchedMeta.title).toBe('Contract · Ownlight');
  });

  it('AC-5: renders contractSent notification banner on ProjectDetailPage with validated contract number', async () => {
    const el = await ProjectDetailPage({
      params: Promise.resolve({ locale: 'en', id: PROJECT_ID }),
      searchParams: Promise.resolve({ contractSent: '1', contractNumber: 'CTR-2026-0042' }),
    });
    const html = renderToStaticMarkup(el as React.ReactElement);
    expect(html).toContain('data-testid="contract-sent-notification"');
    expect(html).toContain('contractSentWithNumberNotification:CTR-2026-0042');
  });
});
