'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ClipboardList, FileSignature, FileText } from 'lucide-react';
import { PublicProposalView } from '@/components/proposals/public/public-proposal-view';
import { PublicContractView } from '@/components/contracts/public-contract-view';
import { PublicQuestionnaireForm } from '@/components/questionnaires/public-questionnaire-form';
import {
  acceptProposalFromPortalAction,
  saveQuestionnaireDraftFromPortalAction,
  signContractFromPortalAction,
  submitQuestionnaireFromPortalAction,
} from '@/server/portal/public-actions';
import {
  createPortalContractSignAdapter,
  createPortalProposalAcceptAdapter,
  createPortalQuestionnaireDraftAdapter,
  createPortalQuestionnaireSubmitAdapter,
  resolvePortalContractPdfPath,
  resolvePortalQuestionnaireUploadBasePath,
  type PortalDocumentsDto,
} from './portal-documents-helpers';

export interface PortalDocumentsTabsProps {
  tab: 'proposals' | 'contracts' | 'questionnaires';
  documents?: PortalDocumentsDto;
  accessMode: 'token' | 'session';
  portalToken?: string;
  locale: 'en' | 'de';
  studioName: string;
}

const EMPTY_DOCUMENTS: PortalDocumentsDto = {
  proposals: [],
  contracts: [],
  questionnaires: [],
  studioContact: {
    studioName: '',
    email: null,
    phone: null,
    address: null,
    countersignatureMode: 'pre_signed',
    signatoryName: null,
    signatoryTitle: null,
  },
  clientContactName: '',
  clientContactEmail: '',
};

export function PortalDocumentsTabs({
  tab,
  documents = EMPTY_DOCUMENTS,
  accessMode,
  portalToken,
  locale,
  studioName,
}: PortalDocumentsTabsProps) {
  const t = useTranslations('portal');
  const router = useRouter();

  const handleMutated = React.useCallback(() => {
    router.refresh();
  }, [router]);

  if (tab === 'proposals') {
    if (documents.proposals.length === 0) {
      return (
        <section
          data-testid="portal-documents-empty-proposals"
          className="rounded-xl border border-border bg-card p-6 sm:p-8 text-center shadow-xs space-y-2"
        >
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted portal-accent-text">
            <FileText className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold text-foreground">
            {t('documents.empty.proposalsTitle')}
          </h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {t('documents.empty.proposalsDescription')}
          </p>
        </section>
      );
    }

    return (
      <div data-testid="portal-documents-proposals" className="space-y-6 min-w-0">
        {documents.proposals.map((proposal) => (
          <PublicProposalView
            key={proposal.id}
            proposal={proposal}
            studioName={studioName}
            token={portalToken ?? ''}
            locale={locale}
            clientContactName={documents.clientContactName}
            clientContactEmail={documents.clientContactEmail}
            embeddedMode
            onAccept={createPortalProposalAcceptAdapter(
              proposal.id,
              portalToken,
              acceptProposalFromPortalAction,
              handleMutated,
            )}
          />
        ))}
      </div>
    );
  }

  if (tab === 'contracts') {
    if (documents.contracts.length === 0) {
      return (
        <section
          data-testid="portal-documents-empty-contracts"
          className="rounded-xl border border-border bg-card p-6 sm:p-8 text-center shadow-xs space-y-2"
        >
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted portal-accent-text">
            <FileSignature className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold text-foreground">
            {t('documents.empty.contractsTitle')}
          </h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {t('documents.empty.contractsDescription')}
          </p>
        </section>
      );
    }

    return (
      <div data-testid="portal-documents-contracts" className="space-y-6 min-w-0">
        {documents.contracts.map((item) => (
          <PublicContractView
            key={item.contract.id}
            contract={item.contract}
            studioContact={documents.studioContact}
            pricingSummary={item.pricingSummary}
            token={portalToken ?? ''}
            locale={locale}
            clientContactName={documents.clientContactName}
            clientContactEmail={documents.clientContactEmail}
            pdfDownloadPath={resolvePortalContractPdfPath(
              accessMode,
              item.contract.id,
              portalToken,
            )}
            embeddedMode
            onSign={createPortalContractSignAdapter(
              item.contract.id,
              portalToken,
              signContractFromPortalAction,
              handleMutated,
            )}
          />
        ))}
      </div>
    );
  }

  if (documents.questionnaires.length === 0) {
    return (
      <section
        data-testid="portal-documents-empty-questionnaires"
        className="rounded-xl border border-border bg-card p-6 sm:p-8 text-center shadow-xs space-y-2"
      >
        <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted portal-accent-text">
          <ClipboardList className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="text-base font-semibold text-foreground">
          {t('documents.empty.questionnairesTitle')}
        </h2>
        <p className="text-sm text-muted-foreground max-w-md mx-auto">
          {t('documents.empty.questionnairesDescription')}
        </p>
      </section>
    );
  }

  return (
    <div data-testid="portal-documents-questionnaires" className="space-y-6 min-w-0">
      {documents.questionnaires.map((item) => (
        <div
          key={item.questionnaire.id}
          className="rounded-xl border border-border bg-card shadow-xs min-w-0"
        >
          <PublicQuestionnaireForm
            questionnaire={item.questionnaire}
            initialFiles={item.files}
            token={portalToken ?? ''}
            locale={locale}
            studioName={studioName}
            studioEmail={documents.studioContact.email}
            embeddedMode
            onSaveDraft={createPortalQuestionnaireDraftAdapter(
              item.questionnaire.id,
              portalToken,
              saveQuestionnaireDraftFromPortalAction,
            )}
            onSubmit={createPortalQuestionnaireSubmitAdapter(
              item.questionnaire.id,
              portalToken,
              submitQuestionnaireFromPortalAction,
              handleMutated,
            )}
            uploadBasePath={resolvePortalQuestionnaireUploadBasePath(
              accessMode,
              item.questionnaire.id,
              portalToken,
            )}
          />
        </div>
      ))}
    </div>
  );
}
