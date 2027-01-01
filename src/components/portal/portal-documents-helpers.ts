import type {
  ProposalAcceptActionFn,
  PublicLineItem,
} from '@/components/proposals/public/public-proposal-helpers';
import type { PublicProposalViewProps } from '@/components/proposals/public/public-proposal-view';
import {
  extractContractPricingSummary,
  type PublicContractData,
  type PublicContractPricingSummary,
  type PublicContractStudioContact,
  type SignContractActionFn,
} from '@/components/contracts/public-contract-helpers';
import type {
  PublicQuestionnaireDto,
  PublicQuestionnaireFileDto,
  SaveDraftFn,
  SubmitQuestionnaireFn,
} from '@/components/questionnaires/public-form-helpers';
import type { PortalWorkspaceData } from '@/server/portal/workspace';
import type { PublicPortalActionOutcome } from '@/server/portal/service';
import type { SignContractResult } from '@/server/contracts/service';
import type {
  SaveQuestionnaireDraftResult,
  SubmitQuestionnaireResult,
} from '@/server/questionnaires/public-service';

export interface PortalDocumentsContractItem {
  contract: PublicContractData;
  pricingSummary: PublicContractPricingSummary | null;
}

export interface PortalDocumentsQuestionnaireItem {
  questionnaire: PublicQuestionnaireDto;
  files: PublicQuestionnaireFileDto[];
}

export interface PortalDocumentsDto {
  proposals: PublicProposalViewProps['proposal'][];
  contracts: PortalDocumentsContractItem[];
  questionnaires: PortalDocumentsQuestionnaireItem[];
  studioContact: PublicContractStudioContact;
  clientContactName: string;
  clientContactEmail: string;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toIsoOrNow(value: Date | string | null | undefined): string {
  return toIsoOrNull(value) ?? new Date().toISOString();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Serializes server-side `PortalWorkspaceData` into a JSON-safe `PortalDocumentsDto`
 * for inline E5/E6/E7 rendering inside `PortalShell`.
 */
export function serializePortalDocumentsData(data: PortalWorkspaceData): PortalDocumentsDto {
  const studioContact: PublicContractStudioContact = data.studioContact ?? {
    studioName: data.branding.studioName,
    email: null,
    phone: null,
    address: null,
    countersignatureMode: 'pre_signed',
    signatoryName: null,
    signatoryTitle: null,
  };

  const taxSettings = data.taxSettings ?? {
    isKleinunternehmer: false,
    kleinunternehmerNotice: null,
  };

  const proposals: PublicProposalViewProps['proposal'][] = data.proposals.map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    currency: p.currency,
    subtotalMinor: p.subtotalMinor,
    taxMinor: p.taxMinor,
    totalMinor: p.totalMinor,
    pricesIncludeTax: p.pricesIncludeTax,
    isKleinunternehmer: p.isKleinunternehmer,
    taxNotice: p.taxNotice,
    validUntil: toIsoOrNull(p.validUntil),
    tokenRevokedAt: null,
    acceptedAt: toIsoOrNull(p.acceptedAt),
    acceptedByName: p.acceptedByName,
    acceptedByEmail: p.acceptedByEmail ?? null,
    lineItems: p.lineItems.map((item): PublicLineItem => ({
      id: item.id,
      itemType: item.itemType,
      name: item.name,
      description: item.description,
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
      minQuantity: item.minQuantity,
      maxQuantity: item.maxQuantity,
      taxRateBasisPoints: item.taxRateBasisPoints,
      isOptional: item.isOptional,
      isSelected: item.isSelected,
      position: item.position,
    })),
  }));

  const contracts: PortalDocumentsContractItem[] = data.contracts.map((c) => {
    const pricingSummary = extractContractPricingSummary(
      c.mergeValuesSnapshot ?? null,
      data.acceptedProposalSummary ?? null,
      data.locale,
      taxSettings,
    );

    const hasPricing =
      (pricingSummary.packageName ?? '').length > 0 ||
      pricingSummary.deliverables.length > 0 ||
      pricingSummary.addons.length > 0 ||
      (pricingSummary.totalText ?? '').length > 0;

    return {
      contract: {
        id: c.id,
        contractNumber: c.contractNumber,
        title: c.title,
        locale: c.locale,
        status: c.status,
        renderedBody: c.renderedBody,
        canonicalBodySha256: c.canonicalBodySha256,
        sentAt: toIsoOrNull(c.sentAt),
        validUntil: toIsoOrNull(c.validUntil),
        tokenRevokedAt: null,
        clientSignedAt: toIsoOrNull(c.clientSignedAt),
        clientSignerName: c.clientSignerName,
        clientSignerEmail: c.clientSignerEmail ?? null,
        clientSignatureType: c.clientSignatureType,
        studioSignedAt: toIsoOrNull(c.studioSignedAt),
        studioSignerName: c.studioSignerName,
        studioSignerTitle: c.studioSignerTitle,
        pdfSha256: c.pdfSha256 ?? (c.pdfAvailable ? 'available' : null),
      },
      pricingSummary: hasPricing ? pricingSummary : null,
    };
  });

  const questionnaires: PortalDocumentsQuestionnaireItem[] = data.questionnaires.map((q) => {
    const resp = q.response;
    const status: PublicQuestionnaireDto['status'] =
      q.status === 'completed' ? 'completed' : q.status === 'in_progress' ? 'in_progress' : 'sent';

    return {
      questionnaire: {
        id: q.id,
        title: q.title,
        description: q.description,
        locale: q.locale,
        status,
        schemaSnapshot: q.schemaSnapshot,
        dueAt: toIsoOrNull(q.dueAt),
        validUntil: toIsoOrNull(q.validUntil),
        submittedAt: toIsoOrNull(q.submittedAt),
        draftRevision: resp?.draftRevision ?? 0,
        draftSavedAt: toIsoOrNull(resp?.draftSavedAt),
        draftAnswers: isPlainRecord(resp?.draftAnswers) ? resp.draftAnswers : {},
        submittedAnswers: isPlainRecord(resp?.submittedAnswers) ? resp.submittedAnswers : null,
      },
      files: q.files.map((f) => ({
        id: f.id,
        fieldId: f.fieldId,
        originalFilename: f.originalFilename,
        mimeType: f.mimeType,
        byteSize: f.byteSize,
        exifStripped: f.exifStripped,
        createdAt: toIsoOrNow(f.createdAt),
      })),
    };
  });

  return {
    proposals,
    contracts,
    questionnaires,
    studioContact,
    clientContactName: data.clientContact?.name ?? '',
    clientContactEmail: data.clientContact?.email ?? '',
  };
}

/**
 * Resolves the dual-auth portal proxy download path for a signed contract PDF.
 */
export function resolvePortalContractPdfPath(
  accessMode: 'token' | 'session',
  contractId: string,
  portalToken?: string,
): string {
  const safeContractId = encodeURIComponent(contractId);
  if (accessMode === 'token' && portalToken && portalToken.trim().length > 0) {
    return `/api/public/portal/${encodeURIComponent(portalToken.trim())}/contracts/${safeContractId}/pdf`;
  }
  return `/api/portal/session/contracts/${safeContractId}/pdf`;
}

/**
 * Resolves the dual-auth portal proxy base path for questionnaire file upload/download/delete.
 */
export function resolvePortalQuestionnaireUploadBasePath(
  accessMode: 'token' | 'session',
  questionnaireId: string,
  portalToken?: string,
): string {
  const safeQId = encodeURIComponent(questionnaireId);
  if (accessMode === 'token' && portalToken && portalToken.trim().length > 0) {
    return `/api/public/portal/${encodeURIComponent(portalToken.trim())}/questionnaires/${safeQId}/files`;
  }
  return `/api/portal/session/questionnaires/${safeQId}/files`;
}

export type PortalAcceptProposalServerAction = (rawInput: unknown) => Promise<
  PublicPortalActionOutcome<{
    proposalId: string;
    status: string;
    totalMinor: number;
    currency: string;
  }>
>;

export type PortalSignContractServerAction = (
  rawInput: unknown,
) => Promise<PublicPortalActionOutcome<SignContractResult>>;

export type PortalSaveDraftServerAction = (
  rawInput: unknown,
) => Promise<PublicPortalActionOutcome<SaveQuestionnaireDraftResult>>;

export type PortalSubmitQuestionnaireServerAction = (
  rawInput: unknown,
) => Promise<PublicPortalActionOutcome<SubmitQuestionnaireResult>>;

export function createPortalProposalAcceptAdapter(
  proposalId: string,
  portalToken: string | undefined,
  action: PortalAcceptProposalServerAction,
  onMutated?: () => void,
): ProposalAcceptActionFn {
  return async (payload) => {
    const cleanToken = portalToken?.trim();
    const res = await action({
      ...(cleanToken ? { portalToken: cleanToken } : {}),
      proposalId,
      acceptedByName: payload.acceptedByName,
      acceptedByEmail: payload.acceptedByEmail,
      selectedOptions: payload.selectedOptions,
      agreementConfirmed: payload.agreementConfirmed,
    });
    if (res.success) {
      onMutated?.();
    }
    return res;
  };
}

export function createPortalContractSignAdapter(
  contractId: string,
  portalToken: string | undefined,
  action: PortalSignContractServerAction,
  onMutated?: () => void,
): SignContractActionFn {
  return async (payload) => {
    const cleanToken = portalToken?.trim();
    const res = await action({
      ...(cleanToken ? { portalToken: cleanToken } : {}),
      contractId,
      signerName: payload.signerName,
      signerEmail: payload.signerEmail,
      signatureType: payload.signatureType,
      signatureData: payload.signatureData,
      consentConfirmed: payload.consentConfirmed,
    });
    if (res.success) {
      onMutated?.();
    }
    return res;
  };
}

export function createPortalQuestionnaireDraftAdapter(
  questionnaireId: string,
  portalToken: string | undefined,
  action: PortalSaveDraftServerAction,
): SaveDraftFn {
  return async (payload) => {
    const cleanToken = portalToken?.trim();
    return await action({
      ...(cleanToken ? { portalToken: cleanToken } : {}),
      questionnaireId,
      expectedRevision: payload.expectedRevision,
      answers: payload.answers,
    });
  };
}

export function createPortalQuestionnaireSubmitAdapter(
  questionnaireId: string,
  portalToken: string | undefined,
  action: PortalSubmitQuestionnaireServerAction,
  onMutated?: () => void,
): SubmitQuestionnaireFn {
  return async (payload) => {
    const cleanToken = portalToken?.trim();
    const res = await action({
      ...(cleanToken ? { portalToken: cleanToken } : {}),
      questionnaireId,
      expectedRevision: payload.expectedRevision,
      answers: payload.answers,
    });
    if (res.success) {
      onMutated?.();
    }
    return res;
  };
}
