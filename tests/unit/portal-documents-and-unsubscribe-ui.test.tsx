import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/portal/sample-token',
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

let currentLocale: 'en' | 'de' = 'en';

function translateStrict(
  locale: 'en' | 'de',
  namespace: string | undefined,
  key: string,
  values?: Record<string, unknown>,
): string {
  const messages = locale === 'de' ? deMessages : enMessages;
  const fullPath = namespace ? `${namespace}.${key}` : key;
  const raw = getNestedValue(messages, fullPath);
  if (typeof raw !== 'string') {
    throw new Error(`Missing translation key: ${fullPath} in locale: ${locale}`);
  }
  let text = raw;
  if (values) {
    for (const [vKey, vVal] of Object.entries(values)) {
      text = text.replaceAll(`{${vKey}}`, String(vVal));
    }
  }
  return text;
}

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) =>
    translateStrict(currentLocale, namespace, key, values),
  useLocale: () => currentLocale,
}));

import { PublicProposalView } from '@/components/proposals/public/public-proposal-view';
import { PublicContractView } from '@/components/contracts/public-contract-view';
import { PublicQuestionnaireForm } from '@/components/questionnaires/public-questionnaire-form';
import { PortalShell } from '@/components/portal/portal-shell';
import { PortalDocumentsTabs } from '@/components/portal/portal-documents-tabs';
import {
  createPortalContractSignAdapter,
  createPortalProposalAcceptAdapter,
  createPortalQuestionnaireDraftAdapter,
  createPortalQuestionnaireSubmitAdapter,
  resolvePortalContractPdfPath,
  resolvePortalQuestionnaireUploadBasePath,
  serializePortalDocumentsData,
  type PortalDocumentsDto,
} from '@/components/portal/portal-documents-helpers';
import { UnsubscribeConfirmCard } from '@/components/portal/unsubscribe-confirm-card';
import {
  buildUnsubscribeLocaleHref,
  createUnsubscribeController,
  mapUnsubscribeErrorCode,
} from '@/components/portal/unsubscribe-helpers';
import type { PortalWorkspaceDto } from '@/components/portal/portal-shell-helpers';
import type { PortalWorkspaceData } from '@/server/portal/workspace';

const basePortalWorkspace: PortalWorkspaceDto = {
  accessMode: 'token',
  portalLinkId: '01920000-0000-7000-8000-000000000101',
  locale: 'en',
  branding: {
    studioName: 'Lichtwerk Studio',
    hasLogo: true,
    logoSha256: 'a'.repeat(64),
    accentHex: '#1D4ED8',
    accentFgHex: '#FFFFFF',
    darkAccentHex: '#60A5FA',
    darkAccentFgHex: '#09090B',
    welcomeText: 'Welcome to your personal wedding portal.',
  },
  project: {
    id: '01920000-0000-7000-8000-000000000201',
    clientId: '01920000-0000-7000-8000-000000000301',
    clientDisplayName: 'Clara & Jonas',
    title: 'Summer Estate Wedding',
    projectTypeKey: 'wedding',
    stageKey: 'booked',
    stageName: 'Booked',
    stageCategory: 'active',
    currency: 'EUR',
    priceMinor: 320000,
    primaryShootStartsAt: '2027-07-12T14:00:00Z',
    primaryShootTimezone: 'Europe/Berlin',
  },
  keyDates: { shoots: [], appointments: [] },
  proposals: [
    {
      id: '01920000-0000-7000-8000-000000000401',
      title: 'Wedding Collection',
      status: 'sent',
      totalMinor: 250000,
      currency: 'EUR',
      validUntil: '2099-01-01T00:00:00Z',
    },
  ],
  contracts: [
    {
      id: '01920000-0000-7000-8000-000000000501',
      contractNumber: 'CTR-2027-001',
      title: 'Wedding Photography Agreement',
      status: 'signed',
      validUntil: '2099-01-01T00:00:00Z',
    },
  ],
  questionnaires: [
    {
      id: '01920000-0000-7000-8000-000000000601',
      title: 'Day-Of Timeline',
      status: 'sent',
      dueAt: '2099-01-01T00:00:00Z',
    },
  ],
  messages: [],
  unreadOwnerMessagesCount: 0,
  extensions: [],
};

const sampleDocuments: PortalDocumentsDto = {
  studioContact: {
    studioName: 'Lichtwerk Studio',
    email: 'studio@example.org',
    phone: '+49 30 000000',
    address: 'Studio Way 1, 10115 Berlin, DE',
    countersignatureMode: 'pre_signed',
    signatoryName: 'Elena Studio',
    signatoryTitle: 'Founder',
  },
  clientContactName: 'Clara Berger',
  clientContactEmail: 'clara@example.org',
  proposals: [
    {
      id: '01920000-0000-7000-8000-000000000401',
      title: 'Wedding Collection',
      status: 'sent',
      currency: 'EUR',
      subtotalMinor: 210084,
      taxMinor: 39916,
      totalMinor: 250000,
      pricesIncludeTax: true,
      isKleinunternehmer: false,
      taxNotice: null,
      validUntil: '2099-01-01T00:00:00.000Z',
      tokenRevokedAt: null,
      acceptedAt: null,
      acceptedByName: null,
      acceptedByEmail: null,
      lineItems: [
        {
          id: '01920000-0000-7000-8000-000000000411',
          itemType: 'base_package',
          name: '8 Hours Coverage',
          description: 'Full day wedding photography',
          unitPriceMinor: 220000,
          quantity: 1,
          minQuantity: 1,
          maxQuantity: 1,
          taxRateBasisPoints: 1900,
          isOptional: false,
          isSelected: true,
          position: 0,
        },
        {
          id: '01920000-0000-7000-8000-000000000412',
          itemType: 'addon',
          name: 'Second Shooter',
          description: 'Additional photographer',
          unitPriceMinor: 30000,
          quantity: 1,
          minQuantity: 1,
          maxQuantity: 2,
          taxRateBasisPoints: 1900,
          isOptional: true,
          isSelected: false,
          position: 1,
        },
      ],
    },
  ],
  contracts: [
    {
      contract: {
        id: '01920000-0000-7000-8000-000000000501',
        contractNumber: 'CTR-2027-001',
        title: 'Wedding Photography Agreement',
        locale: 'en',
        status: 'signed',
        renderedBody: '## Section 1\n\nServices will be provided as agreed.',
        canonicalBodySha256: 'b'.repeat(64),
        sentAt: '2027-01-10T10:00:00.000Z',
        validUntil: '2099-01-01T00:00:00.000Z',
        tokenRevokedAt: null,
        clientSignedAt: '2027-01-12T10:00:00.000Z',
        clientSignerName: 'Clara Berger',
        clientSignerEmail: 'clara@example.org',
        clientSignatureType: 'typed',
        studioSignedAt: '2027-01-12T10:00:00.000Z',
        studioSignerName: 'Elena Studio',
        studioSignerTitle: 'Founder',
        pdfSha256: 'c'.repeat(64),
      },
      pricingSummary: {
        packageName: '8 Hours Coverage',
        deliverables: ['Online gallery'],
        addons: [],
        subtotalText: '€2,100.84',
        taxText: '€399.16',
        totalText: '€2,500.00',
        isKleinunternehmer: false,
        kleinunternehmerNotice: null,
      },
    },
  ],
  questionnaires: [
    {
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000601',
        title: 'Day-Of Timeline',
        description: 'Share your key times.',
        locale: 'en',
        status: 'sent',
        schemaSnapshot: {
          version: 1,
          fields: [
            {
              id: 'ceremony_notes',
              type: 'short_text',
              label_en: 'Ceremony Location',
              label_de: 'Trauort',
              required: true,
              maxLength: 200,
            },
            {
              id: 'moodboard_file',
              type: 'file_upload',
              label_en: 'Moodboard',
              label_de: 'Moodboard',
              required: false,
              allowedMimeTypes: ['image/png', 'image/jpeg'],
              maxFiles: 3,
              maxFileSizeMb: 5,
            },
          ],
        },
        dueAt: '2099-01-01T00:00:00.000Z',
        validUntil: '2099-01-01T00:00:00.000Z',
        submittedAt: null,
        draftRevision: 0,
        draftSavedAt: null,
        draftAnswers: {},
        submittedAnswers: null,
      },
      files: [],
    },
  ],
};

describe('TASK-0114: Inline E5/E6/E7 Portal Documents & Cookieless /u/[token] UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
  });

  it('AC-1 & AC-2: PublicProposalView & PublicContractView support embeddedMode, onAccept/onSign, and custom pdfDownloadPath while preserving standalone defaults', () => {
    currentLocale = 'en';
    const firstProposal = sampleDocuments.proposals[0];
    const firstContract = sampleDocuments.contracts[0];
    if (!firstProposal || !firstContract) {
      throw new Error('Expected sample proposal and contract');
    }

    const proposalEmbedded = renderToStaticMarkup(
      <PublicProposalView
        proposal={firstProposal}
        studioName="Lichtwerk Studio"
        token="portal-tok-123"
        locale="en"
        clientContactName="Clara Berger"
        clientContactEmail="clara@example.org"
        embeddedMode
        onAccept={vi.fn()}
      />,
    );
    expect(proposalEmbedded).toContain('Wedding Collection');
    expect(proposalEmbedded).toContain('data-testid="accept-proposal-btn"');
    expect(proposalEmbedded).not.toContain('<footer');

    const proposalStandalone = renderToStaticMarkup(
      <PublicProposalView
        proposal={firstProposal}
        studioName="Lichtwerk Studio"
        token="standalone-prop-tok"
        locale="en"
      />,
    );
    expect(proposalStandalone).toContain('<footer');
    expect(proposalStandalone).toContain('Lichtwerk Studio');

    const contractEmbedded = renderToStaticMarkup(
      <PublicContractView
        contract={firstContract.contract}
        studioContact={sampleDocuments.studioContact}
        pricingSummary={firstContract.pricingSummary}
        token="portal-tok-123"
        locale="en"
        pdfDownloadPath="/api/public/portal/portal-tok-123/contracts/01920000-0000-7000-8000-000000000501/pdf"
        embeddedMode
        onSign={vi.fn()}
      />,
    );
    expect(contractEmbedded).toContain(
      'href="/api/public/portal/portal-tok-123/contracts/01920000-0000-7000-8000-000000000501/pdf"',
    );
    expect(contractEmbedded).not.toContain('<footer');

    const contractStandalone = renderToStaticMarkup(
      <PublicContractView
        contract={firstContract.contract}
        studioContact={sampleDocuments.studioContact}
        pricingSummary={firstContract.pricingSummary}
        token="standalone-ctr-tok"
        locale="en"
      />,
    );
    expect(contractStandalone).toContain('href="/c/standalone-ctr-tok/pdf"');
    expect(contractStandalone).toContain('<footer');
  });

  it('I1-U01 & I1-U02: embeddedMode renders non-sticky contract signing-action-bar, single h1 in PortalShell Questionnaires tab, h2/h3/h4 questionnaire headings, and omits duplicate chrome while preserving standalone /c/[token] & /q/[token]', () => {
    currentLocale = 'en';
    const firstContract = sampleDocuments.contracts[0];
    const firstQuestionnaire = sampleDocuments.questionnaires[0];
    if (!firstContract || !firstQuestionnaire) {
      throw new Error('Expected sample contract and questionnaire');
    }

    const activeContract = {
      ...firstContract.contract,
      status: 'sent' as const,
      clientSignedAt: null,
      clientSignerName: null,
      clientSignerEmail: null,
      clientSignatureType: null,
      pdfSha256: null,
    };

    const embeddedActiveContractHtml = renderToStaticMarkup(
      <PublicContractView
        contract={activeContract}
        studioContact={sampleDocuments.studioContact}
        pricingSummary={firstContract.pricingSummary}
        token="portal-tok-123"
        locale="en"
        embeddedMode
        onSign={vi.fn()}
      />,
    );
    expect(embeddedActiveContractHtml).toContain('data-testid="signing-action-bar"');
    expect(embeddedActiveContractHtml).not.toContain('sticky bottom-4');
    expect(embeddedActiveContractHtml).toContain('bg-muted/30');

    const standaloneActiveContractHtml = renderToStaticMarkup(
      <PublicContractView
        contract={activeContract}
        studioContact={sampleDocuments.studioContact}
        pricingSummary={firstContract.pricingSummary}
        token="standalone-ctr-tok"
        locale="en"
      />,
    );
    expect(standaloneActiveContractHtml).toContain('data-testid="signing-action-bar"');
    expect(standaloneActiveContractHtml).toContain('sticky bottom-4 z-30');

    const embeddedQuestionnaireHtml = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={firstQuestionnaire.questionnaire}
        initialFiles={[]}
        token="portal-tok-123"
        locale="en"
        studioName="Lichtwerk Studio"
        studioEmail="hello@lichtwerk.example.org"
        embeddedMode
      />,
    );
    expect(embeddedQuestionnaireHtml).not.toContain('<h1');
    expect(embeddedQuestionnaireHtml).toContain('<h2');
    expect(embeddedQuestionnaireHtml).toContain('Day-Of Timeline');
    expect(embeddedQuestionnaireHtml).not.toContain('<footer');
    expect(embeddedQuestionnaireHtml).not.toContain('Lichtwerk Studio');
    expect(embeddedQuestionnaireHtml).toContain('p-4 sm:p-6');

    const completedSchema = {
      version: 1 as const,
      fields: [
        {
          id: 'schedule_sec',
          type: 'section' as const,
          title_en: 'Schedule Details',
          title_de: 'Zeitplan',
          label_en: 'Schedule Details',
          label_de: 'Zeitplan',
          required: false,
        },
        ...firstQuestionnaire.questionnaire.schemaSnapshot.fields,
      ],
    };

    const embeddedCompletedHtml = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={{
          ...firstQuestionnaire.questionnaire,
          status: 'completed',
          schemaSnapshot: completedSchema,
          submittedAt: '2027-02-01T12:00:00.000Z',
          submittedAnswers: { ceremony_notes: 'Botanical Garden' },
        }}
        initialFiles={[]}
        token="portal-tok-123"
        locale="en"
        studioName="Lichtwerk Studio"
        studioEmail="hello@lichtwerk.example.org"
        embeddedMode
      />,
    );
    expect(embeddedCompletedHtml).not.toContain('<h1');
    expect(embeddedCompletedHtml).toContain('<h2');
    expect(embeddedCompletedHtml).toContain('<h3');
    expect(embeddedCompletedHtml).toContain('<h4');
    expect(embeddedCompletedHtml).toContain('Schedule Details');
    expect(embeddedCompletedHtml).not.toContain('<footer');

    const standaloneQuestionnaireHtml = renderToStaticMarkup(
      <PublicQuestionnaireForm
        questionnaire={firstQuestionnaire.questionnaire}
        initialFiles={[]}
        token="standalone-q-tok"
        locale="en"
        studioName="Lichtwerk Studio"
        studioEmail="hello@lichtwerk.example.org"
      />,
    );
    expect(standaloneQuestionnaireHtml.match(/<h1\b/g)?.length).toBe(1);
    expect(standaloneQuestionnaireHtml).toContain('<footer');
    expect(standaloneQuestionnaireHtml).toContain('Lichtwerk Studio');

    const shellQuestionnairesHtml = renderToStaticMarkup(
      <PortalShell
        workspace={basePortalWorkspace}
        portalToken="tok-portal-1"
        initialTab="questionnaires"
        enableDocumentTabs
        documents={sampleDocuments}
      />,
    );
    expect(shellQuestionnairesHtml.match(/<h1\b/g)?.length).toBe(1);
    expect(shellQuestionnairesHtml).not.toContain('hello@lichtwerk.example.org');
  });

  it('AC-1 & AC-5: PortalShell + PortalDocumentsTabs render Proposals, Contracts, and Questionnaires inline and localized empty states in EN and DE', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const ws = { ...basePortalWorkspace, locale };

      const proposalsHtml = renderToStaticMarkup(
        <PortalShell
          workspace={ws}
          portalToken="tok-portal-1"
          initialTab="proposals"
          enableDocumentTabs
          documents={sampleDocuments}
        />,
      );
      expect(proposalsHtml).toContain('data-testid="portal-documents-proposals"');
      expect(proposalsHtml).toContain('Wedding Collection');

      const contractsHtml = renderToStaticMarkup(
        <PortalShell
          workspace={{ ...ws, accessMode: 'session' }}
          initialTab="contracts"
          enableDocumentTabs
          documents={sampleDocuments}
        />,
      );
      expect(contractsHtml).toContain('data-testid="portal-documents-contracts"');
      expect(contractsHtml).toContain(
        '/api/portal/session/contracts/01920000-0000-7000-8000-000000000501/pdf',
      );

      const questionnairesHtml = renderToStaticMarkup(
        <PortalShell
          workspace={ws}
          portalToken="tok-portal-1"
          initialTab="questionnaires"
          enableDocumentTabs
          documents={sampleDocuments}
        />,
      );
      expect(questionnairesHtml).toContain('data-testid="portal-documents-questionnaires"');
      expect(questionnairesHtml).toContain('Day-Of Timeline');
      expect(questionnairesHtml).toContain('data-testid="submit-questionnaire-btn"');

      const emptyHtml = renderToStaticMarkup(
        <PortalDocumentsTabs
          tab="proposals"
          accessMode="token"
          portalToken="tok-portal-1"
          locale={locale}
          studioName="Lichtwerk Studio"
        />,
      );
      expect(emptyHtml).toContain('data-testid="portal-documents-empty-proposals"');

      const emptyDocs: PortalDocumentsDto = {
        ...sampleDocuments,
        proposals: [],
        contracts: [],
        questionnaires: [],
      };
      for (const tab of ['proposals', 'contracts', 'questionnaires'] as const) {
        const emptyTabHtml = renderToStaticMarkup(
          <PortalDocumentsTabs
            tab={tab}
            documents={emptyDocs}
            accessMode="token"
            portalToken="tok-portal-1"
            locale={locale}
            studioName="Lichtwerk Studio"
          />,
        );
        expect(emptyTabHtml).toContain(`data-testid="portal-documents-empty-${tab}"`);
      }
    }
  });

  it('AC-1: portal-documents-helpers resolve proxy paths, serialize PortalWorkspaceData edge cases, and wire portal action adapters (success & error)', async () => {
    expect(resolvePortalContractPdfPath('token', 'ctr-1', 'tok abc')).toBe(
      '/api/public/portal/tok%20abc/contracts/ctr-1/pdf',
    );
    expect(resolvePortalContractPdfPath('session', 'ctr-1')).toBe(
      '/api/portal/session/contracts/ctr-1/pdf',
    );
    expect(resolvePortalQuestionnaireUploadBasePath('token', 'q-1', 'tok abc')).toBe(
      '/api/public/portal/tok%20abc/questionnaires/q-1/files',
    );
    expect(resolvePortalQuestionnaireUploadBasePath('session', 'q-1')).toBe(
      '/api/portal/session/questionnaires/q-1/files',
    );

    const rawServerData: PortalWorkspaceData = {
      accessMode: 'session',
      portalLinkId: '01920000-0000-7000-8000-000000000101',
      locale: 'de',
      branding: {
        studioName: 'Lichtwerk Studio',
        hasLogo: false,
        logoSha256: null,
        accentHex: '#1D4ED8',
        accentFgHex: '#FFFFFF',
        darkAccentHex: '#60A5FA',
        darkAccentFgHex: '#09090B',
        welcomeText: null,
      },
      project: {
        id: '01920000-0000-7000-8000-000000000201',
        clientId: '01920000-0000-7000-8000-000000000301',
        clientDisplayName: 'Clara',
        title: 'Hochzeit',
        projectTypeKey: 'wedding',
        stageKey: 'booked',
        stageName: 'Gebucht',
        stageCategory: 'active',
        currency: 'EUR',
        priceMinor: 200000,
        primaryShootStartsAt: new Date('2027-06-15T14:00:00Z'),
        primaryShootTimezone: 'Europe/Berlin',
      },
      keyDates: { shoots: [], appointments: [] },
      proposals: [
        {
          id: 'p1',
          projectId: 'proj1',
          clientId: 'cli1',
          title: 'Paket',
          status: 'sent',
          version: 1,
          currency: 'EUR',
          subtotalMinor: 100000,
          taxMinor: 19000,
          totalMinor: 119000,
          pricesIncludeTax: false,
          isKleinunternehmer: false,
          taxNotice: null,
          validUntil: new Date('2099-01-01T00:00:00Z'),
          sentAt: new Date('2027-01-01T00:00:00Z'),
          acceptedAt: null,
          declinedAt: null,
          acceptedByName: null,
          acceptedByEmail: null,
          acceptedOptionsSnapshot: null,
          createdAt: new Date('2027-01-01T00:00:00Z'),
          updatedAt: new Date('2027-01-01T00:00:00Z'),
          lineItems: [],
        },
      ],
      contracts: [
        {
          id: 'c1',
          projectId: 'proj1',
          clientId: 'cli1',
          proposalId: 'p1',
          contractNumber: 'CTR-1',
          title: 'Vertrag',
          locale: 'de',
          status: 'signed',
          renderedBody: 'Text',
          canonicalBodySha256: 'a'.repeat(64),
          validUntil: null,
          sentAt: new Date('2027-01-01T00:00:00Z'),
          clientSignedAt: new Date('2027-01-02T00:00:00Z'),
          clientSignerName: 'Clara',
          clientSignerEmail: 'clara@example.org',
          clientSignatureType: 'typed',
          studioSignedAt: new Date('2027-01-02T00:00:00Z'),
          studioSignerName: 'Elena',
          studioSignerTitle: 'Owner',
          pdfAvailable: true,
          pdfSha256: 'b'.repeat(64),
          pdfGeneratedAt: new Date('2027-01-02T00:00:00Z'),
          mergeValuesSnapshot: { 'package.name': 'Basis Paket' },
          createdAt: new Date('2027-01-01T00:00:00Z'),
          updatedAt: new Date('2027-01-02T00:00:00Z'),
        },
      ],
      questionnaires: [
        {
          id: 'q1',
          projectId: 'proj1',
          clientId: 'cli1',
          title: 'Fragebogen',
          description: null,
          locale: 'de',
          status: 'in_progress',
          schemaSnapshot: { version: 1, fields: [] },
          schemaSha256: 'c'.repeat(64),
          dueAt: null,
          validUntil: null,
          sentAt: new Date('2027-01-01T00:00:00Z'),
          startedAt: new Date('2027-01-02T00:00:00Z'),
          submittedAt: null,
          createdAt: new Date('2027-01-01T00:00:00Z'),
          updatedAt: new Date('2027-01-02T00:00:00Z'),
          response: {
            draftAnswers: { note: 'hi' },
            draftRevision: 2,
            draftSavedAt: new Date('2027-01-02T00:00:00Z'),
            submittedAnswers: null,
            submissionCount: 0,
          },
          files: [],
        },
      ],
      messages: [],
      unreadOwnerMessagesCount: 0,
      extensions: [],
      studioContact: sampleDocuments.studioContact,
      clientContact: { name: 'Clara', email: 'clara@example.org' },
    };

    const serialized = serializePortalDocumentsData(rawServerData);
    expect(serialized.proposals[0]?.title).toBe('Paket');
    expect(serialized.contracts[0]?.pricingSummary?.packageName).toBe('Basis Paket');
    expect(serialized.questionnaires[0]?.questionnaire.draftRevision).toBe(2);
    expect(serialized.clientContactEmail).toBe('clara@example.org');

    const rawProposal = rawServerData.proposals[0];
    const rawContract = rawServerData.contracts[0];
    const rawQuestionnaire = rawServerData.questionnaires[0];
    if (!rawProposal || !rawContract || !rawQuestionnaire) {
      throw new Error('Expected raw server fixtures');
    }

    // Serialize fallback paths: no studioContact/taxSettings/response, completed questionnaire, invalid date, files
    const fallbackSerialized = serializePortalDocumentsData({
      ...rawServerData,
      studioContact: undefined,
      clientContact: undefined,
      taxSettings: undefined,
      proposals: [
        {
          ...rawProposal,
          validUntil: 'not-a-date' as unknown as Date,
          lineItems: [
            {
              id: 'li-1',
              proposalId: 'p1',
              itemType: 'base_package',
              name: 'Base',
              description: null,
              unitPriceMinor: 10000,
              quantity: 1,
              minQuantity: 1,
              maxQuantity: 1,
              taxRateBasisPoints: 1900,
              isOptional: false,
              isSelected: true,
              position: 0,
            },
          ],
        },
      ],
      contracts: [
        {
          ...rawContract,
          pdfAvailable: false,
          pdfSha256: null,
          mergeValuesSnapshot: null,
        },
      ],
      questionnaires: [
        {
          ...rawQuestionnaire,
          status: 'completed',
          submittedAt: new Date('2027-01-03T00:00:00Z'),
          response: null,
          files: [
            {
              id: 'f1',
              questionnaireId: 'q1',
              fieldId: 'upload1',
              originalFilename: 'photo.png',
              mimeType: 'image/png',
              byteSize: 123,
              exifStripped: true,
              createdAt: new Date('2027-01-02T00:00:00Z'),
            },
          ],
        },
        {
          ...rawQuestionnaire,
          id: 'q2',
          status: 'sent',
          response: {
            draftAnswers: ['invalid-array'] as unknown as Record<string, unknown>,
            draftRevision: 0,
            draftSavedAt: null,
            submittedAnswers: { q: 'done' },
            submissionCount: 1,
          },
        },
      ],
    });
    expect(fallbackSerialized.studioContact.studioName).toBe('Lichtwerk Studio');
    expect(fallbackSerialized.contracts[0]?.pricingSummary).toBeNull();
    expect(fallbackSerialized.questionnaires[0]?.questionnaire.status).toBe('completed');
    expect(fallbackSerialized.questionnaires[0]?.files).toHaveLength(1);
    expect(fallbackSerialized.questionnaires[1]?.questionnaire.draftAnswers).toEqual({});
    expect(fallbackSerialized.questionnaires[1]?.questionnaire.submittedAnswers).toEqual({
      q: 'done',
    });

    const onMutated = vi.fn();
    const acceptMock = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: { proposalId: 'p1', status: 'accepted', totalMinor: 119000, currency: 'EUR' },
      })
      .mockResolvedValueOnce({ success: false, error: 'Failed' });
    const acceptAdapter = createPortalProposalAcceptAdapter('p1', 'tok-1', acceptMock, onMutated);
    const acceptRes = await acceptAdapter({
      token: 'ignored',
      acceptedByName: 'Clara',
      acceptedByEmail: 'clara@example.org',
      selectedOptions: [{ id: 'opt1', quantity: 1 }],
      agreementConfirmed: true,
    });
    expect(acceptRes.success).toBe(true);
    const acceptFail = await createPortalProposalAcceptAdapter(
      'p1',
      undefined,
      acceptMock,
      onMutated,
    )({
      token: '',
      acceptedByName: 'Clara',
      acceptedByEmail: 'clara@example.org',
      selectedOptions: [],
      agreementConfirmed: true,
    });
    expect(acceptFail.success).toBe(false);
    expect(onMutated).toHaveBeenCalledTimes(1);

    const signMock = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: {
          contractId: 'c1',
          contractNumber: 'CTR-1',
          status: 'signed',
          clientSignedAt: '2027-01-02T00:00:00.000Z',
          studioSignedAt: '2027-01-02T00:00:00.000Z',
          pdfAvailable: true,
        },
      })
      .mockResolvedValueOnce({ success: false, code: 'EXPIRED', error: 'Expired' });
    const signAdapter = createPortalContractSignAdapter('c1', undefined, signMock, onMutated);
    const signRes = await signAdapter({
      token: '',
      signerName: 'Clara',
      signerEmail: 'clara@example.org',
      signatureType: 'typed',
      signatureData: 'Clara',
      consentConfirmed: true,
    });
    expect(signRes.success).toBe(true);
    const signFail = await createPortalContractSignAdapter(
      'c1',
      'tok-1',
      signMock,
      onMutated,
    )({
      token: '',
      signerName: 'Clara',
      signerEmail: 'clara@example.org',
      signatureType: 'typed',
      signatureData: 'Clara',
      consentConfirmed: true,
    });
    expect(signFail.success).toBe(false);
    expect(onMutated).toHaveBeenCalledTimes(2);

    const draftMock = vi.fn().mockResolvedValue({
      success: true,
      data: {
        questionnaireId: 'q1',
        status: 'in_progress',
        draftRevision: 3,
        draftSavedAt: '2027-01-02T00:00:00.000Z',
        startedAt: '2027-01-02T00:00:00.000Z',
      },
    });
    const draftAdapter = createPortalQuestionnaireDraftAdapter('q1', 'tok-1', draftMock);
    await draftAdapter({ token: '', answers: { a: 'b' }, expectedRevision: 2 });
    await createPortalQuestionnaireDraftAdapter(
      'q1',
      undefined,
      draftMock,
    )({
      token: '',
      answers: { a: 'c' },
      expectedRevision: 3,
    });

    const submitMock = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: {
          questionnaireId: 'q1',
          status: 'completed',
          submittedAt: '2027-01-02T00:00:00.000Z',
          submissionCount: 1,
          completedTaskCount: 1,
        },
      })
      .mockResolvedValueOnce({ success: false, code: 'CONFLICT', error: 'Conflict' });
    const submitAdapter = createPortalQuestionnaireSubmitAdapter(
      'q1',
      undefined,
      submitMock,
      onMutated,
    );
    await submitAdapter({ token: '', answers: { a: 'b' }, expectedRevision: 3 });
    await createPortalQuestionnaireSubmitAdapter(
      'q1',
      'tok-1',
      submitMock,
      onMutated,
    )({
      token: '',
      answers: { a: 'b' },
      expectedRevision: 3,
    });
    expect(onMutated).toHaveBeenCalledTimes(3);
  });

  it('AC-4 & AC-5: UnsubscribeConfirmCard renders cookieless two-step confirmation, confirmed, alreadyWithdrawn, and invalid states in EN and DE', async () => {
    expect(buildUnsubscribeLocaleHref('de', 'u tok')).toBe('/de/u/u%20tok');

    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;

      const confirmHtml = renderToStaticMarkup(
        <UnsubscribeConfirmCard
          locale={locale}
          token="u-tok-1"
          info={{ valid: true, studioName: 'Lichtwerk Studio', alreadyWithdrawn: false }}
          branding={basePortalWorkspace.branding}
        />,
      );
      expect(confirmHtml).toContain('data-testid="unsubscribe-confirm-card"');
      expect(confirmHtml).toContain('data-testid="unsubscribe-confirm-btn"');
      expect(confirmHtml).toContain('Lichtwerk Studio');
      expect(confirmHtml).toContain(`href="/en/u/u-tok-1"`);
      expect(confirmHtml).toContain(`href="/de/u/u-tok-1"`);

      const alreadyHtml = renderToStaticMarkup(
        <UnsubscribeConfirmCard
          locale={locale}
          token="u-tok-1"
          info={{ valid: true, studioName: 'Lichtwerk Studio', alreadyWithdrawn: true }}
          branding={basePortalWorkspace.branding}
        />,
      );
      expect(alreadyHtml).toContain('data-testid="unsubscribe-confirmed-banner"');
      expect(alreadyHtml).not.toContain('data-testid="unsubscribe-confirm-btn"');

      const confirmErrorHtml = renderToStaticMarkup(
        <UnsubscribeConfirmCard
          locale={locale}
          token="u-tok-1"
          info={{ valid: true, studioName: '', alreadyWithdrawn: false }}
          branding={{ ...basePortalWorkspace.branding, hasLogo: false, logoSha256: null }}
          initialServerError="Error banner text"
        />,
      );
      expect(confirmErrorHtml).toContain('data-testid="unsubscribe-error-banner"');
      expect(confirmErrorHtml).toContain('Error banner text');

      const invalidHtml = renderToStaticMarkup(
        <UnsubscribeConfirmCard
          locale={locale}
          token="bad-tok"
          info={{ valid: false, studioName: 'Lichtwerk Studio', alreadyWithdrawn: false }}
          branding={basePortalWorkspace.branding}
        />,
      );
      expect(invalidHtml).toContain('data-testid="unsubscribe-invalid-banner"');
      expect(invalidHtml).not.toContain('data-testid="unsubscribe-confirm-btn"');
    }

    const tUnsub = (k: string) => translateStrict('en', 'unsubscribe', k);
    expect(mapUnsubscribeErrorCode('RATE_LIMITED', tUnsub)).toBe(tUnsub('errors.RATE_LIMITED'));
    expect(mapUnsubscribeErrorCode('SERVICE_UNAVAILABLE', tUnsub)).toBe(
      tUnsub('errors.SERVICE_UNAVAILABLE'),
    );
    expect(mapUnsubscribeErrorCode('NOT_FOUND', tUnsub)).toBe(tUnsub('errors.NOT_FOUND'));
    expect(mapUnsubscribeErrorCode('UNKNOWN', tUnsub)).toBe(tUnsub('errors.GENERIC'));

    const setStatus = vi.fn();
    const setServerError = vi.fn();
    const setIsSubmitting = vi.fn();
    const confirmMock = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: { withdrawn: true, alreadyWithdrawn: false, studioName: 'Lichtwerk Studio' },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { withdrawn: true, alreadyWithdrawn: true, studioName: 'Lichtwerk Studio' },
      })
      .mockResolvedValueOnce({
        success: false,
        code: 'NOT_FOUND',
        error: 'Not found',
      })
      .mockResolvedValueOnce({
        success: false,
        code: 'RATE_LIMITED',
        error: 'Rate limited',
      })
      .mockRejectedValueOnce(new Error('Network down'));

    const controller = createUnsubscribeController({
      token: 'u-tok-1',
      setStatus,
      setServerError,
      setIsSubmitting,
      confirmAction: confirmMock,
      t: tUnsub,
    });

    controller.handleFormSubmitSync({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmMock).toHaveBeenCalledWith({ token: 'u-tok-1' });
    expect(setStatus).toHaveBeenCalledWith('confirmed');

    await controller.handleConfirm();
    expect(setStatus).toHaveBeenCalledWith('already_withdrawn');

    await controller.handleConfirm();
    expect(setStatus).toHaveBeenCalledWith('invalid');

    await controller.handleConfirm();
    expect(setServerError).toHaveBeenCalledWith(tUnsub('errors.RATE_LIMITED'));

    await controller.handleConfirm();
    expect(setServerError).toHaveBeenCalledWith(tUnsub('errors.GENERIC'));
    expect(setIsSubmitting).toHaveBeenLastCalledWith(false);
  });
});
