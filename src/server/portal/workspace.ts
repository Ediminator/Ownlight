import 'server-only';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { portalLinks, portalMessages } from '@/server/db/schema/portal';
import { pipelineStages, projects, shootLocations, shoots } from '@/server/db/schema/projects';
import { clients, clientContacts, type ClientLocale } from '@/server/db/schema/clients';
import { getStudioSettings } from '@/server/settings/repo';
import {
  getAcceptedProposalForProject,
  type AcceptedProposalSummary,
} from '@/server/proposals/accepted-summary';
import type { PublicContractStudioContact } from '@/components/contracts/public-contract-helpers';
import { appointments, type BookingLocationType } from '@/server/db/schema/calendar';
import {
  proposalLineItems,
  proposals,
  type AcceptedOptionsSnapshot,
  type ProposalLineItemType,
  type ProposalStatus,
} from '@/server/db/schema/proposals';
import {
  contracts,
  type ContractSignatureType,
  type ContractStatus,
} from '@/server/db/schema/contracts';
import {
  questionnaireFiles,
  questionnaireResponses,
  questionnaires,
  type QuestionnaireLocale,
  type QuestionnaireStatus,
} from '@/server/db/schema/questionnaires';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import { getPublicPortalBranding, type PublicPortalBranding } from './branding-service';
import {
  PortalExpiredError,
  PortalForbiddenError,
  PortalUnauthorizedError,
  type PortalSessionContext,
} from './service-auth';
import { getPortalExtensionSummaries, type PortalSectionSummary } from './section-registry';
import type { PortalMessageView } from './service';

export interface PortalWorkspaceShootLocation {
  id: string;
  shootId: string;
  name: string;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string | null;
}

export interface PortalWorkspaceShoot {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  timezone: string;
  locations: PortalWorkspaceShootLocation[];
}

export interface PortalWorkspaceAppointment {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  locationType: BookingLocationType;
  locationDetails: string | null;
  meetUrl: string | null;
}

export interface PortalWorkspaceProposalLineItem {
  id: string;
  proposalId: string;
  itemType: ProposalLineItemType;
  name: string;
  description: string | null;
  unitPriceMinor: number;
  quantity: number;
  minQuantity: number;
  maxQuantity: number;
  taxRateBasisPoints: number;
  isOptional: boolean;
  isSelected: boolean;
  position: number;
}

export interface PortalWorkspaceProposal {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  status: ProposalStatus;
  version: number;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  pricesIncludeTax: boolean;
  isKleinunternehmer: boolean;
  taxNotice: string | null;
  validUntil: Date | null;
  sentAt: Date | null;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  acceptedByName: string | null;
  acceptedByEmail?: string | null;
  acceptedOptionsSnapshot: AcceptedOptionsSnapshot | null;
  createdAt: Date;
  updatedAt: Date;
  lineItems: PortalWorkspaceProposalLineItem[];
}

export interface PortalWorkspaceContract {
  id: string;
  projectId: string;
  clientId: string;
  proposalId: string | null;
  contractNumber: string;
  title: string;
  locale: string;
  status: ContractStatus;
  renderedBody: string;
  canonicalBodySha256: string;
  validUntil: Date | null;
  sentAt: Date | null;
  clientSignedAt: Date | null;
  clientSignerName: string | null;
  clientSignerEmail?: string | null;
  clientSignatureType: ContractSignatureType | null;
  studioSignedAt: Date | null;
  studioSignerName: string | null;
  studioSignerTitle: string | null;
  pdfAvailable: boolean;
  pdfSha256?: string | null;
  pdfGeneratedAt: Date | null;
  mergeValuesSnapshot?: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PortalWorkspaceQuestionnaireFile {
  id: string;
  questionnaireId: string;
  fieldId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  exifStripped: boolean;
  createdAt: Date;
}

export interface PortalWorkspaceQuestionnaireResponse {
  draftAnswers: Record<string, unknown>;
  draftRevision: number;
  draftSavedAt: Date | null;
  submittedAnswers: Record<string, unknown> | null;
  submissionCount: number;
}

export interface PortalWorkspaceQuestionnaire {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  description: string | null;
  locale: QuestionnaireLocale;
  status: QuestionnaireStatus;
  schemaSnapshot: QuestionnaireFormSchema;
  schemaSha256: string;
  dueAt: Date | null;
  validUntil: Date | null;
  sentAt: Date | null;
  startedAt: Date | null;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  response: PortalWorkspaceQuestionnaireResponse | null;
  files: PortalWorkspaceQuestionnaireFile[];
}

export interface PortalWorkspaceData {
  accessMode: 'token' | 'session';
  portalLinkId: string;
  locale: ClientLocale;
  branding: PublicPortalBranding;
  project: {
    id: string;
    clientId: string;
    clientDisplayName: string;
    title: string;
    projectTypeKey: string;
    stageKey: string;
    stageName: string;
    stageCategory: string;
    currency: string;
    priceMinor: number | null;
    primaryShootStartsAt: Date | null;
    primaryShootTimezone: string | null;
  };
  keyDates: {
    shoots: PortalWorkspaceShoot[];
    appointments: PortalWorkspaceAppointment[];
  };
  proposals: PortalWorkspaceProposal[];
  contracts: PortalWorkspaceContract[];
  questionnaires: PortalWorkspaceQuestionnaire[];
  messages: PortalMessageView[];
  unreadOwnerMessagesCount: number;
  extensions: PortalSectionSummary[];
  studioContact?: PublicContractStudioContact;
  clientContact?: { name: string; email: string };
  acceptedProposalSummary?: AcceptedProposalSummary | null;
  taxSettings?: { isKleinunternehmer: boolean; kleinunternehmerNotice: string | null };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Loads the complete, strictly project-scoped portal workspace payload for a verified
 * `PortalSessionContext` (ADR-0022 §3 / TASK-0109 AC-4).
 * Uses explicit column projections so zero internal notes, raw/encrypted tokens,
 * storage keys, or IP addresses are ever exposed.
 */
export async function getPortalWorkspaceData(
  session: PortalSessionContext,
  locale?: ClientLocale,
  explicitClient: DbClient = defaultDb,
  options?: { assetBasePath?: string },
): Promise<PortalWorkspaceData> {
  if (
    !UUID_REGEX.test(session.projectId) ||
    !UUID_REGEX.test(session.clientId) ||
    !UUID_REGEX.test(session.portalLinkId)
  ) {
    throw new PortalForbiddenError('Invalid portal session scope');
  }

  const [linkRow] = await explicitClient
    .select({
      id: portalLinks.id,
      projectId: portalLinks.projectId,
      clientId: portalLinks.clientId,
      isEnabled: portalLinks.isEnabled,
      revokedAt: portalLinks.revokedAt,
      expiresAt: portalLinks.expiresAt,
    })
    .from(portalLinks)
    .where(eq(portalLinks.id, session.portalLinkId))
    .limit(1);

  if (!linkRow) {
    throw new PortalUnauthorizedError();
  }

  if (linkRow.projectId !== session.projectId || linkRow.clientId !== session.clientId) {
    throw new PortalForbiddenError('Portal session does not own the requested project');
  }

  if (!linkRow.isEnabled || linkRow.revokedAt !== null) {
    throw new PortalUnauthorizedError();
  }

  const now = new Date();
  if (linkRow.expiresAt !== null && linkRow.expiresAt.getTime() <= now.getTime()) {
    throw new PortalExpiredError();
  }

  const [projectRow] = await explicitClient
    .select({
      id: projects.id,
      clientId: projects.clientId,
      clientDisplayName: clients.displayName,
      clientPreferredLocale: clients.preferredLocale,
      title: projects.title,
      projectTypeKey: projects.projectTypeKey,
      stageKey: pipelineStages.key,
      stageName: pipelineStages.name,
      stageCategory: pipelineStages.category,
      currency: projects.currency,
      priceMinor: projects.priceMinor,
      primaryShootStartsAt: projects.primaryShootStartsAt,
      primaryShootTimezone: projects.primaryShootTimezone,
    })
    .from(projects)
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(and(eq(projects.id, session.projectId), eq(projects.clientId, session.clientId)))
    .limit(1);

  if (!projectRow) {
    throw new PortalForbiddenError('Portal session does not own the requested project');
  }

  const activeLocale: ClientLocale = locale ?? session.locale ?? projectRow.clientPreferredLocale;

  await explicitClient
    .update(portalLinks)
    .set({ lastAccessedAt: now, updatedAt: now })
    .where(eq(portalLinks.id, linkRow.id));

  const [
    branding,
    studioSettingsRow,
    primaryContactRow,
    acceptedProposalSummary,
    shootRows,
    appointmentRows,
    proposalRows,
    contractRows,
    questionnaireRows,
    messageRows,
  ] = await Promise.all([
    getPublicPortalBranding(activeLocale, explicitClient),
    getStudioSettings(explicitClient).catch(() => null),
    explicitClient
      .select({
        givenName: clientContacts.givenName,
        familyName: clientContacts.familyName,
        email: clientContacts.email,
      })
      .from(clientContacts)
      .where(eq(clientContacts.clientId, projectRow.clientId))
      .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    getAcceptedProposalForProject(projectRow.id, explicitClient).catch(() => null),
    explicitClient
      .select({
        id: shoots.id,
        title: shoots.title,
        startsAt: shoots.startsAt,
        endsAt: shoots.endsAt,
        timezone: shoots.timezone,
      })
      .from(shoots)
      .where(eq(shoots.projectId, projectRow.id))
      .orderBy(asc(shoots.startsAt)),
    explicitClient
      .select({
        id: appointments.id,
        title: appointments.title,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        timezone: appointments.timezone,
        locationType: appointments.locationType,
        locationDetails: appointments.locationDetails,
        meetUrl: appointments.meetUrl,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.projectId, projectRow.id),
          eq(appointments.clientId, projectRow.clientId),
          eq(appointments.status, 'scheduled'),
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    explicitClient
      .select({
        id: proposals.id,
        projectId: proposals.projectId,
        clientId: proposals.clientId,
        title: proposals.title,
        status: proposals.status,
        version: proposals.version,
        currency: proposals.currency,
        subtotalMinor: proposals.subtotalMinor,
        taxMinor: proposals.taxMinor,
        totalMinor: proposals.totalMinor,
        pricesIncludeTax: proposals.pricesIncludeTax,
        isKleinunternehmer: proposals.isKleinunternehmer,
        taxNotice: proposals.taxNotice,
        validUntil: proposals.validUntil,
        sentAt: proposals.sentAt,
        acceptedAt: proposals.acceptedAt,
        declinedAt: proposals.declinedAt,
        acceptedByName: proposals.acceptedByName,
        acceptedByEmail: proposals.acceptedByEmail,
        acceptedOptionsSnapshot: proposals.acceptedOptionsSnapshot,
        createdAt: proposals.createdAt,
        updatedAt: proposals.updatedAt,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.projectId, projectRow.id),
          eq(proposals.clientId, projectRow.clientId),
          ne(proposals.status, 'draft'),
          ne(proposals.status, 'superseded'),
        ),
      )
      .orderBy(desc(proposals.createdAt)),
    explicitClient
      .select({
        id: contracts.id,
        projectId: contracts.projectId,
        clientId: contracts.clientId,
        proposalId: contracts.proposalId,
        contractNumber: contracts.contractNumber,
        title: contracts.title,
        locale: contracts.locale,
        status: contracts.status,
        renderedBody: contracts.renderedBody,
        mergeValuesSnapshot: contracts.mergeValuesSnapshot,
        canonicalBodySha256: contracts.canonicalBodySha256,
        validUntil: contracts.validUntil,
        sentAt: contracts.sentAt,
        clientSignedAt: contracts.clientSignedAt,
        clientSignerName: contracts.clientSignerName,
        clientSignerEmail: contracts.clientSignerEmail,
        clientSignatureType: contracts.clientSignatureType,
        studioSignedAt: contracts.studioSignedAt,
        studioSignerName: contracts.studioSignerName,
        studioSignerTitle: contracts.studioSignerTitle,
        pdfStorageKey: contracts.pdfStorageKey,
        pdfSha256: contracts.pdfSha256,
        pdfGeneratedAt: contracts.pdfGeneratedAt,
        createdAt: contracts.createdAt,
        updatedAt: contracts.updatedAt,
      })
      .from(contracts)
      .where(
        and(
          eq(contracts.projectId, projectRow.id),
          eq(contracts.clientId, projectRow.clientId),
          inArray(contracts.status, ['sent', 'signed_by_client', 'signed']),
        ),
      )
      .orderBy(desc(contracts.createdAt)),
    explicitClient
      .select({
        id: questionnaires.id,
        projectId: questionnaires.projectId,
        clientId: questionnaires.clientId,
        title: questionnaires.title,
        description: questionnaires.description,
        locale: questionnaires.locale,
        status: questionnaires.status,
        schemaSnapshot: questionnaires.schemaSnapshot,
        schemaSha256: questionnaires.schemaSha256,
        dueAt: questionnaires.dueAt,
        validUntil: questionnaires.validUntil,
        sentAt: questionnaires.sentAt,
        startedAt: questionnaires.startedAt,
        submittedAt: questionnaires.submittedAt,
        createdAt: questionnaires.createdAt,
        updatedAt: questionnaires.updatedAt,
      })
      .from(questionnaires)
      .where(
        and(
          eq(questionnaires.projectId, projectRow.id),
          eq(questionnaires.clientId, projectRow.clientId),
          ne(questionnaires.status, 'draft'),
          ne(questionnaires.status, 'archived'),
        ),
      )
      .orderBy(desc(questionnaires.createdAt)),
    explicitClient
      .select({
        id: portalMessages.id,
        projectId: portalMessages.projectId,
        clientId: portalMessages.clientId,
        authorRole: portalMessages.authorRole,
        contactId: portalMessages.contactId,
        body: portalMessages.body,
        readByOwnerAt: portalMessages.readByOwnerAt,
        readByClientAt: portalMessages.readByClientAt,
        createdAt: portalMessages.createdAt,
      })
      .from(portalMessages)
      .where(
        and(
          eq(portalMessages.projectId, projectRow.id),
          eq(portalMessages.clientId, projectRow.clientId),
        ),
      )
      .orderBy(asc(portalMessages.createdAt), asc(portalMessages.id)),
  ]);

  // Load shoot locations
  const shootIds = shootRows.map((s) => s.id);
  const locationRows =
    shootIds.length > 0
      ? await explicitClient
          .select({
            id: shootLocations.id,
            shootId: shootLocations.shootId,
            name: shootLocations.name,
            addressLine1: shootLocations.addressLine1,
            addressLine2: shootLocations.addressLine2,
            postalCode: shootLocations.postalCode,
            city: shootLocations.city,
            countryCode: shootLocations.countryCode,
          })
          .from(shootLocations)
          .where(inArray(shootLocations.shootId, shootIds))
          .orderBy(asc(shootLocations.order))
      : [];

  const locationsByShoot = new Map<string, PortalWorkspaceShootLocation[]>();
  for (const loc of locationRows) {
    const existing = locationsByShoot.get(loc.shootId) ?? [];
    existing.push(loc);
    locationsByShoot.set(loc.shootId, existing);
  }

  // Load proposal line items
  const proposalIds = proposalRows.map((p) => p.id);
  const lineItemRows =
    proposalIds.length > 0
      ? await explicitClient
          .select({
            id: proposalLineItems.id,
            proposalId: proposalLineItems.proposalId,
            itemType: proposalLineItems.itemType,
            name: proposalLineItems.name,
            description: proposalLineItems.description,
            unitPriceMinor: proposalLineItems.unitPriceMinor,
            quantity: proposalLineItems.quantity,
            minQuantity: proposalLineItems.minQuantity,
            maxQuantity: proposalLineItems.maxQuantity,
            taxRateBasisPoints: proposalLineItems.taxRateBasisPoints,
            isOptional: proposalLineItems.isOptional,
            isSelected: proposalLineItems.isSelected,
            position: proposalLineItems.position,
          })
          .from(proposalLineItems)
          .where(inArray(proposalLineItems.proposalId, proposalIds))
          .orderBy(asc(proposalLineItems.position), asc(proposalLineItems.createdAt))
      : [];

  const lineItemsByProposal = new Map<string, PortalWorkspaceProposalLineItem[]>();
  for (const item of lineItemRows) {
    const existing = lineItemsByProposal.get(item.proposalId) ?? [];
    existing.push(item);
    lineItemsByProposal.set(item.proposalId, existing);
  }

  // Load questionnaire responses and file metadata
  const questionnaireIds = questionnaireRows.map((q) => q.id);
  const [responseRows, fileRows] =
    questionnaireIds.length > 0
      ? await Promise.all([
          explicitClient
            .select({
              questionnaireId: questionnaireResponses.questionnaireId,
              draftAnswers: questionnaireResponses.draftAnswers,
              draftRevision: questionnaireResponses.draftRevision,
              draftSavedAt: questionnaireResponses.draftSavedAt,
              submittedAnswers: questionnaireResponses.submittedAnswers,
              submissionCount: questionnaireResponses.submissionCount,
            })
            .from(questionnaireResponses)
            .where(inArray(questionnaireResponses.questionnaireId, questionnaireIds)),
          explicitClient
            .select({
              id: questionnaireFiles.id,
              questionnaireId: questionnaireFiles.questionnaireId,
              fieldId: questionnaireFiles.fieldId,
              originalFilename: questionnaireFiles.originalFilename,
              mimeType: questionnaireFiles.mimeType,
              byteSize: questionnaireFiles.byteSize,
              exifStripped: questionnaireFiles.exifStripped,
              createdAt: questionnaireFiles.createdAt,
            })
            .from(questionnaireFiles)
            .where(inArray(questionnaireFiles.questionnaireId, questionnaireIds))
            .orderBy(asc(questionnaireFiles.createdAt)),
        ])
      : [[], []];

  const responseByQ = new Map<string, PortalWorkspaceQuestionnaireResponse>();
  for (const resp of responseRows) {
    responseByQ.set(resp.questionnaireId, {
      draftAnswers: resp.draftAnswers,
      draftRevision: resp.draftRevision,
      draftSavedAt: resp.draftSavedAt,
      submittedAnswers: resp.submittedAnswers,
      submissionCount: resp.submissionCount,
    });
  }

  const filesByQ = new Map<string, PortalWorkspaceQuestionnaireFile[]>();
  for (const file of fileRows) {
    const existing = filesByQ.get(file.questionnaireId) ?? [];
    existing.push(file);
    filesByQ.set(file.questionnaireId, existing);
  }

  const defaultAssetBasePath =
    session.accessMode === 'session' ? '/api/portal/session' : '/api/public/portal';
  const extensions = await getPortalExtensionSummaries(
    {
      projectId: projectRow.id,
      clientId: projectRow.clientId,
      portalLinkId: linkRow.id,
      locale: activeLocale,
      accessMode: session.accessMode,
      assetBasePath: options?.assetBasePath ?? defaultAssetBasePath,
    },
    explicitClient,
  );

  const unreadOwnerMessagesCount = messageRows.filter(
    (m) => m.authorRole === 'owner' && m.readByClientAt === null,
  ).length;

  const formattedStudioAddress = studioSettingsRow
    ? [
        studioSettingsRow.studio_address_line1,
        studioSettingsRow.studio_address_line2,
        [studioSettingsRow.studio_postal_code, studioSettingsRow.studio_city]
          .filter(Boolean)
          .join(' '),
        studioSettingsRow.studio_country_code,
      ]
        .filter((part) => Boolean(part?.trim()))
        .join(', ')
    : '';

  const studioContact: PublicContractStudioContact = {
    studioName: branding.studioName,
    email: studioSettingsRow?.studio_email ?? null,
    phone: studioSettingsRow?.studio_phone ?? null,
    address: formattedStudioAddress || null,
    countersignatureMode:
      studioSettingsRow?.contract_countersignature_mode === 'explicit' ? 'explicit' : 'pre_signed',
    signatoryName: studioSettingsRow?.contract_signatory_name ?? null,
    signatoryTitle: studioSettingsRow?.contract_signatory_title ?? null,
  };

  const clientContactName = primaryContactRow
    ? [primaryContactRow.givenName, primaryContactRow.familyName].filter(Boolean).join(' ').trim()
    : '';
  const clientContactEmail = primaryContactRow?.email?.trim() ?? '';

  return {
    accessMode: session.accessMode,
    portalLinkId: linkRow.id,
    locale: activeLocale,
    branding,
    project: {
      id: projectRow.id,
      clientId: projectRow.clientId,
      clientDisplayName: projectRow.clientDisplayName,
      title: projectRow.title,
      projectTypeKey: projectRow.projectTypeKey,
      stageKey: projectRow.stageKey,
      stageName: projectRow.stageName,
      stageCategory: projectRow.stageCategory,
      currency: projectRow.currency,
      priceMinor: projectRow.priceMinor,
      primaryShootStartsAt: projectRow.primaryShootStartsAt,
      primaryShootTimezone: projectRow.primaryShootTimezone,
    },
    keyDates: {
      shoots: shootRows.map((s) => ({
        ...s,
        locations: locationsByShoot.get(s.id) ?? [],
      })),
      appointments: appointmentRows,
    },
    proposals: proposalRows.map((p) => ({
      ...p,
      lineItems: lineItemsByProposal.get(p.id) ?? [],
    })),
    contracts: contractRows.map((c) => ({
      id: c.id,
      projectId: c.projectId,
      clientId: c.clientId,
      proposalId: c.proposalId,
      contractNumber: c.contractNumber,
      title: c.title,
      locale: c.locale,
      status: c.status,
      renderedBody: c.renderedBody,
      canonicalBodySha256: c.canonicalBodySha256,
      validUntil: c.validUntil,
      sentAt: c.sentAt,
      clientSignedAt: c.clientSignedAt,
      clientSignerName: c.clientSignerName,
      clientSignatureType: c.clientSignatureType,
      studioSignedAt: c.studioSignedAt,
      studioSignerName: c.studioSignerName,
      studioSignerTitle: c.studioSignerTitle,
      pdfAvailable: Boolean(c.pdfStorageKey && c.pdfSha256),
      pdfSha256: c.pdfSha256,
      pdfGeneratedAt: c.pdfGeneratedAt,
      mergeValuesSnapshot: c.mergeValuesSnapshot,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })),
    questionnaires: questionnaireRows.map((q) => ({
      ...q,
      response: responseByQ.get(q.id) ?? null,
      files: filesByQ.get(q.id) ?? [],
    })),
    messages: messageRows,
    unreadOwnerMessagesCount,
    extensions,
    studioContact,
    clientContact: {
      name: clientContactName,
      email: clientContactEmail,
    },
    acceptedProposalSummary,
    taxSettings: {
      isKleinunternehmer: studioSettingsRow?.is_kleinunternehmer ?? false,
      kleinunternehmerNotice: studioSettingsRow?.kleinunternehmer_notice ?? null,
    },
  };
}
