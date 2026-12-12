import type * as React from 'react';
import {
  ALLOWLISTED_TOKENS_SET,
  resolveContractMergePreview,
  type AllowlistedMergeToken,
  type ResolveMergeFieldsResult,
} from '@/lib/contracts/merge-tokens';
import { formatCurrency, formatDate } from '@/lib/formatters';
import type { Contract, ContractStatus, ContractTemplate } from '@/server/db/schema/contracts';
import type {
  ContractCountersignatureMode,
  StudioSettings,
} from '@/server/db/schema/studio-settings';
import type { AcceptedProposalSummary } from '@/server/proposals/accepted-summary';
import type {
  ContractActionResult,
  CountersignContractResult,
  SaveContractDraftInput,
  SendContractInput,
  SendContractResult,
} from '@/server/contracts/actions';
import {
  contractComposerDraftSchema,
  countersignFormSchema,
  sendContractFormSchema,
  type ContractValidityMode,
} from './contract-composer-schema';

export interface ContractComposerProject {
  id: string;
  title: string;
  projectTypeKey?: string | null;
  currency?: string;
  priceMinor?: number | null;
  notes?: string | null;
}

export interface ContractComposerClient {
  id: string;
  displayName: string;
  email?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
  preferredLocale?: string | null;
}

export interface ContractComposerShoot {
  startsAt: Date | string;
  timezone: string;
  locationName?: string | null;
  locationAddress?: string | null;
}

export interface TokenFieldMeta {
  token: AllowlistedMergeToken;
  labelKey: string;
  multiline?: boolean;
}

export interface TokenGroupMeta {
  id: 'client' | 'project' | 'shoot' | 'package' | 'studio' | 'contract';
  titleKey: string;
  tokens: TokenFieldMeta[];
}

export const TOKEN_GROUPS: TokenGroupMeta[] = [
  {
    id: 'client',
    titleKey: 'tokens.categories.client',
    tokens: [
      { token: 'client.name', labelKey: 'tokens.client.name' },
      { token: 'client.company', labelKey: 'tokens.client.company' },
      { token: 'client.email', labelKey: 'tokens.client.email' },
      { token: 'client.phone', labelKey: 'tokens.client.phone' },
      { token: 'client.address', labelKey: 'tokens.client.address' },
      { token: 'client.city', labelKey: 'tokens.client.city' },
      { token: 'client.postal_code', labelKey: 'tokens.client.postal_code' },
      { token: 'client.country', labelKey: 'tokens.client.country' },
    ],
  },
  {
    id: 'project',
    titleKey: 'tokens.categories.project',
    tokens: [
      { token: 'project.title', labelKey: 'tokens.project.title' },
      { token: 'project.type', labelKey: 'tokens.project.type' },
      { token: 'project.price', labelKey: 'tokens.project.price' },
      { token: 'project.currency', labelKey: 'tokens.project.currency' },
      { token: 'project.notes', labelKey: 'tokens.project.notes', multiline: true },
    ],
  },
  {
    id: 'shoot',
    titleKey: 'tokens.categories.shoot',
    tokens: [
      { token: 'shoot.date', labelKey: 'tokens.shoot.date' },
      { token: 'shoot.time', labelKey: 'tokens.shoot.time' },
      { token: 'shoot.timezone', labelKey: 'tokens.shoot.timezone' },
      { token: 'shoot.location', labelKey: 'tokens.shoot.location' },
      { token: 'shoot.address', labelKey: 'tokens.shoot.address' },
    ],
  },
  {
    id: 'package',
    titleKey: 'tokens.categories.package',
    tokens: [
      { token: 'package.name', labelKey: 'tokens.package.name' },
      { token: 'package.deliverables', labelKey: 'tokens.package.deliverables', multiline: true },
      { token: 'package.addons', labelKey: 'tokens.package.addons', multiline: true },
      { token: 'package.subtotal', labelKey: 'tokens.package.subtotal' },
      { token: 'package.tax', labelKey: 'tokens.package.tax' },
      { token: 'package.total', labelKey: 'tokens.package.total' },
    ],
  },
  {
    id: 'studio',
    titleKey: 'tokens.categories.studio',
    tokens: [
      { token: 'studio.name', labelKey: 'tokens.studio.name' },
      { token: 'studio.owner_name', labelKey: 'tokens.studio.owner_name' },
      { token: 'studio.email', labelKey: 'tokens.studio.email' },
      { token: 'studio.phone', labelKey: 'tokens.studio.phone' },
      { token: 'studio.address', labelKey: 'tokens.studio.address' },
      { token: 'studio.tax_number', labelKey: 'tokens.studio.tax_number' },
      { token: 'studio.vat_id', labelKey: 'tokens.studio.vat_id' },
    ],
  },
  {
    id: 'contract',
    titleKey: 'tokens.categories.contract',
    tokens: [
      { token: 'contract.number', labelKey: 'tokens.contract.number' },
      { token: 'contract.issue_date', labelKey: 'tokens.contract.issue_date' },
      { token: 'contract.valid_until', labelKey: 'tokens.contract.valid_until' },
    ],
  },
];

export interface ContractComposerState {
  id?: string;
  contractNumber?: string;
  projectId: string;
  clientId: string;
  proposalId: string | null;
  templateId: string | null;
  selectedTemplateProjectTypeKey: string | null;
  templateTypeFilter: string;
  title: string;
  locale: 'en' | 'de';
  status: ContractStatus;
  clauses: string;
  internalNotes: string;

  // Merge inspector state
  baseMergeData: Record<string, string>;
  mergeOverrides: Record<string, string>;
  inspectorOpen: boolean;

  // Proposal bridge state
  acceptedProposal: AcceptedProposalSummary | null;
  isLoadingProposal: boolean;
  proposalApplied: boolean;

  // Modals state
  previewModalOpen: boolean;
  sendModalOpen: boolean;
  sendValidityMode: ContractValidityMode;
  sendModalDate: string;
  countersignModalOpen: boolean;

  // Countersign metadata (for signed_by_client / signed contracts)
  countersignatureMode: ContractCountersignatureMode;
  clientSignedAt: Date | string | null;
  clientSignerName: string | null;
  clientSignerEmail: string | null;
  clientSignatureType: 'drawn' | 'typed' | null;
  clientSignatureData: string | null;
  studioSignedAt: Date | string | null;
  studioSignerName: string | null;
  studioSignerTitle: string | null;
  pdfSha256: string | null;

  // Async flags & messages
  isSaving: boolean;
  isSending: boolean;
  isCountersigning: boolean;
  saveSuccess: boolean;
  generalError: string | null;
}

export interface ContractComposerErrors {
  title?: string;
  clauses?: string;
  internalNotes?: string;
  sendDate?: string;
  studioSignerName?: string;
  studioSignerTitle?: string;
}

export type ContractComposerAction =
  | { type: 'SET_TITLE'; title: string }
  | { type: 'SET_LOCALE'; locale: 'en' | 'de' }
  | { type: 'SET_TEMPLATE_TYPE_FILTER'; projectTypeKey: string }
  | { type: 'SELECT_TEMPLATE'; template: ContractTemplate | null }
  | { type: 'SET_CLAUSES'; clauses: string }
  | { type: 'SET_INTERNAL_NOTES'; notes: string }
  | { type: 'SET_MERGE_OVERRIDE'; token: string; value: string }
  | { type: 'RESET_MERGE_OVERRIDE'; token: string }
  | { type: 'SET_INSPECTOR_OPEN'; open: boolean }
  | { type: 'SET_LOADING_PROPOSAL'; loading: boolean }
  | {
      type: 'APPLY_PROPOSAL_BRIDGE';
      proposalId: string;
      proposal: AcceptedProposalSummary;
      fields: Record<string, string>;
    }
  | { type: 'SET_PREVIEW_MODAL_OPEN'; open: boolean }
  | { type: 'SET_SEND_MODAL_OPEN'; open: boolean }
  | { type: 'SET_SEND_VALIDITY_MODE'; mode: ContractValidityMode; date: string }
  | { type: 'SET_SEND_MODAL_DATE'; date: string }
  | { type: 'SET_COUNTERSIGN_MODAL_OPEN'; open: boolean }
  | { type: 'SET_SAVING'; saving: boolean }
  | { type: 'SET_SENDING'; sending: boolean }
  | { type: 'SET_COUNTERSIGNING'; countersigning: boolean }
  | { type: 'SET_GENERAL_ERROR'; error: string | null }
  | { type: 'SET_SAVED_CONTRACT'; contract: Contract }
  | {
      type: 'SET_COUNTERSIGNED';
      studioSignerName: string;
      studioSignerTitle: string | null;
      pdfSha256: string;
      signedAt: Date;
    };

export function getValidUntilDateForPreset(
  mode: Exclude<ContractValidityMode, 'custom'>,
  now: Date = new Date(),
): string {
  const days = Number.parseInt(mode, 10);
  const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return future.toISOString().split('T')[0] ?? '';
}

export function countWordsAndChars(text: string): { words: number; chars: number } {
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  return { words, chars: text.length };
}

export function formatUtcTimestamp(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return '—';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '—';
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function buildProposalBridgeMergeFields(
  proposal: AcceptedProposalSummary,
  locale: 'en' | 'de',
): Record<string, string> {
  const intlLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const deliverables = proposal.includedItems.map((item) => `• ${item}`).join('\n');
  const addons = proposal.selectedAddons
    .map(
      (addon) =>
        `• ${addon.name} (${String(addon.quantity)}x): ${formatCurrency(
          addon.unitPriceMinor * addon.quantity,
          proposal.currency,
          intlLocale,
        )}`,
    )
    .join('\n');

  return {
    'package.name': proposal.packageName,
    'package.deliverables': deliverables,
    'package.addons': addons,
    'package.subtotal': formatCurrency(proposal.subtotalMinor, proposal.currency, intlLocale),
    'package.tax': formatCurrency(proposal.taxMinor, proposal.currency, intlLocale),
    'package.total': formatCurrency(proposal.totalMinor, proposal.currency, intlLocale),
  };
}

export interface BuildBaseMergeDataParams {
  project: ContractComposerProject;
  client: ContractComposerClient;
  primaryShoot?: ContractComposerShoot | null;
  studioSettings: StudioSettings;
  acceptedProposal?: AcceptedProposalSummary | null;
  contract?: Contract | null;
  routeLocale: 'en' | 'de';
  now?: Date;
}

export function buildInitialBaseMergeData({
  project,
  client,
  primaryShoot,
  studioSettings,
  acceptedProposal,
  contract,
  routeLocale,
  now = new Date(),
}: BuildBaseMergeDataParams): Record<string, string> {
  const intlLocale = routeLocale === 'de' ? 'de-DE' : 'en-US';
  const currency = acceptedProposal?.currency ?? project.currency ?? studioSettings.currency;

  const clientAddress = [client.addressLine1, client.addressLine2]
    .filter((p) => Boolean(p?.trim()))
    .join(', ');

  const studioAddress = [
    studioSettings.studio_address_line1,
    studioSettings.studio_address_line2,
    [studioSettings.studio_postal_code, studioSettings.studio_city].filter(Boolean).join(' '),
    studioSettings.studio_country_code,
  ]
    .filter((p) => Boolean(p?.trim()))
    .join(', ');

  let shootDate = '';
  let shootTime = '';
  if (primaryShoot?.startsAt) {
    const startDate =
      primaryShoot.startsAt instanceof Date
        ? primaryShoot.startsAt
        : new Date(primaryShoot.startsAt);
    if (!Number.isNaN(startDate.getTime())) {
      shootDate = formatDate(startDate, routeLocale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: primaryShoot.timezone || 'UTC',
      });
      shootTime = `${new Intl.DateTimeFormat(intlLocale, {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: primaryShoot.timezone || 'UTC',
      }).format(startDate)} (${primaryShoot.timezone || 'UTC'})`;
    }
  }

  const defaultValidUntil = contract?.validUntil
    ? new Date(contract.validUntil)
    : new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

  const map = new Map<string, string>([
    ['client.name', client.displayName],
    ['client.company', ''],
    ['client.email', client.email ?? ''],
    ['client.phone', client.phone ?? ''],
    ['client.address', clientAddress],
    ['client.city', client.city ?? ''],
    ['client.postal_code', client.postalCode ?? ''],
    ['client.country', client.countryCode ?? ''],
    ['project.title', project.title],
    ['project.type', project.projectTypeKey ?? ''],
    [
      'project.price',
      project.priceMinor !== null && project.priceMinor !== undefined
        ? formatCurrency(project.priceMinor, currency, intlLocale)
        : '',
    ],
    ['project.currency', currency],
    ['project.notes', project.notes ?? ''],
    ['shoot.date', shootDate],
    ['shoot.time', shootTime],
    ['shoot.timezone', primaryShoot?.timezone ?? ''],
    ['shoot.location', primaryShoot?.locationName ?? ''],
    ['shoot.address', primaryShoot?.locationAddress ?? ''],
    ['package.name', ''],
    ['package.deliverables', ''],
    ['package.addons', ''],
    ['package.subtotal', ''],
    ['package.tax', ''],
    ['package.total', ''],
    ['studio.name', studioSettings.studio_name],
    ['studio.owner_name', studioSettings.contract_signatory_name ?? ''],
    ['studio.email', studioSettings.studio_email ?? ''],
    ['studio.phone', studioSettings.studio_phone ?? ''],
    ['studio.address', studioAddress],
    ['studio.tax_number', studioSettings.tax_number ?? ''],
    ['studio.vat_id', studioSettings.vat_id ?? ''],
    ['contract.number', contract?.contractNumber ?? 'CTR-DRAFT'],
    ['contract.issue_date', formatDate(now, routeLocale)],
    ['contract.valid_until', formatDate(defaultValidUntil, routeLocale)],
  ]);

  if (acceptedProposal) {
    const bridgeFields = buildProposalBridgeMergeFields(acceptedProposal, routeLocale);
    for (const [k, v] of Object.entries(bridgeFields)) {
      map.set(k, v);
    }
  }

  return Object.fromEntries(map);
}

export function extractMergeOverridesFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): Record<string, string> {
  if (!snapshot) return {};
  const overrides = new Map<string, string>();
  for (const [key, val] of Object.entries(snapshot)) {
    if (ALLOWLISTED_TOKENS_SET.has(key) && typeof val === 'string') {
      overrides.set(key, val);
    }
  }
  return Object.fromEntries(overrides);
}

export function computeEffectiveMergeData(
  baseMergeData: Record<string, string>,
  mergeOverrides: Record<string, string>,
): Record<string, string> {
  const merged = new Map<string, string>(Object.entries(baseMergeData));
  for (const [key, val] of Object.entries(mergeOverrides)) {
    if (ALLOWLISTED_TOKENS_SET.has(key)) {
      merged.set(key, val);
    }
  }
  return Object.fromEntries(merged);
}

export function renderLiveContractPreview(
  clauses: string,
  effectiveMergeData: Record<string, string>,
): ResolveMergeFieldsResult {
  return resolveContractMergePreview(clauses, effectiveMergeData, { keepUnmappedTokens: true });
}

export function filterTemplatesByProjectType(
  templates: ContractTemplate[],
  projectTypeFilter: string,
): ContractTemplate[] {
  const active = templates.filter((t) => t.isActive);
  const filtered =
    projectTypeFilter && projectTypeFilter !== 'all'
      ? active.filter((t) => t.projectTypeKey === projectTypeFilter || !t.projectTypeKey)
      : active;

  return [...filtered].sort((a, b) => {
    if (a.isDefault && !b.isDefault) return -1;
    if (!a.isDefault && b.isDefault) return 1;
    return a.name.localeCompare(b.name);
  });
}

export interface InitialContractComposerParams {
  project: ContractComposerProject;
  client: ContractComposerClient;
  primaryShoot?: ContractComposerShoot | null;
  templates: ContractTemplate[];
  studioSettings: StudioSettings;
  acceptedProposal?: AcceptedProposalSummary | null;
  contract?: Contract | null;
  routeLocale: 'en' | 'de';
  defaultTitle?: string;
}

export function createInitialContractComposerState({
  project,
  client,
  primaryShoot,
  templates,
  studioSettings,
  acceptedProposal = null,
  contract = null,
  routeLocale,
  defaultTitle,
}: InitialContractComposerParams): ContractComposerState {
  const contractLocale: 'en' | 'de' =
    contract?.locale === 'de' || (contract === null && routeLocale === 'de') ? 'de' : 'en';

  const baseMergeData = buildInitialBaseMergeData({
    project,
    client,
    primaryShoot,
    studioSettings,
    acceptedProposal,
    contract,
    routeLocale: contractLocale,
  });

  if (contract) {
    const matchedTemplate = contract.templateId
      ? (templates.find((t) => t.id === contract.templateId) ?? null)
      : null;

    return {
      id: contract.id,
      contractNumber: contract.contractNumber,
      projectId: contract.projectId,
      clientId: contract.clientId,
      proposalId: contract.proposalId,
      templateId: contract.templateId,
      selectedTemplateProjectTypeKey: matchedTemplate?.projectTypeKey ?? null,
      templateTypeFilter: 'all',
      title: contract.title,
      locale: contractLocale,
      status: contract.status,
      clauses: contract.renderedBody,
      internalNotes: contract.internalNotes ?? '',
      baseMergeData,
      mergeOverrides: extractMergeOverridesFromSnapshot(contract.mergeValuesSnapshot),
      inspectorOpen: true,
      acceptedProposal,
      isLoadingProposal: false,
      proposalApplied: Boolean(contract.proposalId),
      previewModalOpen: false,
      sendModalOpen: false,
      sendValidityMode: contract.validUntil ? 'custom' : '14',
      sendModalDate: contract.validUntil
        ? (new Date(contract.validUntil).toISOString().split('T')[0] ??
          getValidUntilDateForPreset('14'))
        : getValidUntilDateForPreset('14'),
      countersignModalOpen: false,
      countersignatureMode: studioSettings.contract_countersignature_mode,
      clientSignedAt: contract.clientSignedAt,
      clientSignerName: contract.clientSignerName,
      clientSignerEmail: contract.clientSignerEmail,
      clientSignatureType: contract.clientSignatureType,
      clientSignatureData: contract.clientSignatureData,
      studioSignedAt: contract.studioSignedAt,
      studioSignerName: contract.studioSignerName,
      studioSignerTitle: contract.studioSignerTitle,
      pdfSha256: contract.pdfSha256,
      isSaving: false,
      isSending: false,
      isCountersigning: false,
      saveSuccess: false,
      generalError: null,
    };
  }

  // New contract: find default matching template if available
  const matchingDefault =
    templates.find(
      (t) => t.isActive && t.projectTypeKey === project.projectTypeKey && t.isDefault,
    ) ??
    templates.find((t) => t.isActive && t.projectTypeKey === project.projectTypeKey) ??
    templates.find((t) => t.isActive && t.isDefault) ??
    null;

  const initialClauses = matchingDefault
    ? contractLocale === 'de'
      ? matchingDefault.contentDe
      : matchingDefault.contentEn
    : '';

  return {
    projectId: project.id,
    clientId: client.id,
    proposalId: null,
    templateId: matchingDefault?.id ?? null,
    selectedTemplateProjectTypeKey: matchingDefault?.projectTypeKey ?? null,
    templateTypeFilter: 'all',
    title: defaultTitle ?? `${project.title} — Contract`,
    locale: contractLocale,
    status: 'draft',
    clauses: initialClauses,
    internalNotes: '',
    baseMergeData,
    mergeOverrides: {},
    inspectorOpen: true,
    acceptedProposal,
    isLoadingProposal: false,
    proposalApplied: false,
    previewModalOpen: false,
    sendModalOpen: false,
    sendValidityMode: '14',
    sendModalDate: getValidUntilDateForPreset('14'),
    countersignModalOpen: false,
    countersignatureMode: studioSettings.contract_countersignature_mode,
    clientSignedAt: null,
    clientSignerName: null,
    clientSignerEmail: null,
    clientSignatureType: null,
    clientSignatureData: null,
    studioSignedAt: null,
    studioSignerName: null,
    studioSignerTitle: null,
    pdfSha256: null,
    isSaving: false,
    isSending: false,
    isCountersigning: false,
    saveSuccess: false,
    generalError: null,
  };
}

export function contractComposerReducer(
  state: ContractComposerState,
  action: ContractComposerAction,
): ContractComposerState {
  switch (action.type) {
    case 'SET_TITLE':
      return { ...state, title: action.title, saveSuccess: false, generalError: null };

    case 'SET_LOCALE':
      return { ...state, locale: action.locale, saveSuccess: false };

    case 'SET_TEMPLATE_TYPE_FILTER':
      return { ...state, templateTypeFilter: action.projectTypeKey };

    case 'SELECT_TEMPLATE': {
      const tpl = action.template;
      if (!tpl) {
        return {
          ...state,
          templateId: null,
          selectedTemplateProjectTypeKey: null,
          saveSuccess: false,
        };
      }
      const nextClauses = state.locale === 'de' ? tpl.contentDe : tpl.contentEn;
      return {
        ...state,
        templateId: tpl.id,
        selectedTemplateProjectTypeKey: tpl.projectTypeKey ?? null,
        clauses: nextClauses,
        saveSuccess: false,
        generalError: null,
      };
    }

    case 'SET_CLAUSES':
      return { ...state, clauses: action.clauses, saveSuccess: false, generalError: null };

    case 'SET_INTERNAL_NOTES':
      return { ...state, internalNotes: action.notes, saveSuccess: false };

    case 'SET_MERGE_OVERRIDE': {
      const nextMap = new Map<string, string>(Object.entries(state.mergeOverrides));
      nextMap.set(action.token, action.value);
      return {
        ...state,
        mergeOverrides: Object.fromEntries(nextMap),
        saveSuccess: false,
      };
    }

    case 'RESET_MERGE_OVERRIDE': {
      const nextMap = new Map<string, string>(Object.entries(state.mergeOverrides));
      nextMap.delete(action.token);
      return {
        ...state,
        mergeOverrides: Object.fromEntries(nextMap),
        saveSuccess: false,
      };
    }

    case 'SET_INSPECTOR_OPEN':
      return { ...state, inspectorOpen: action.open };

    case 'SET_LOADING_PROPOSAL':
      return { ...state, isLoadingProposal: action.loading };

    case 'APPLY_PROPOSAL_BRIDGE': {
      const nextOverrides = new Map<string, string>(Object.entries(state.mergeOverrides));
      for (const [k, v] of Object.entries(action.fields)) {
        nextOverrides.set(k, v);
      }
      return {
        ...state,
        proposalId: action.proposalId,
        acceptedProposal: action.proposal,
        mergeOverrides: Object.fromEntries(nextOverrides),
        proposalApplied: true,
        isLoadingProposal: false,
        saveSuccess: false,
        generalError: null,
      };
    }

    case 'SET_PREVIEW_MODAL_OPEN':
      return { ...state, previewModalOpen: action.open };

    case 'SET_SEND_MODAL_OPEN':
      return { ...state, sendModalOpen: action.open, generalError: null };

    case 'SET_SEND_VALIDITY_MODE':
      return { ...state, sendValidityMode: action.mode, sendModalDate: action.date };

    case 'SET_SEND_MODAL_DATE':
      return { ...state, sendValidityMode: 'custom', sendModalDate: action.date };

    case 'SET_COUNTERSIGN_MODAL_OPEN':
      return { ...state, countersignModalOpen: action.open, generalError: null };

    case 'SET_SAVING':
      return { ...state, isSaving: action.saving };

    case 'SET_SENDING':
      return { ...state, isSending: action.sending };

    case 'SET_COUNTERSIGNING':
      return { ...state, isCountersigning: action.countersigning };

    case 'SET_GENERAL_ERROR':
      return { ...state, generalError: action.error };

    case 'SET_SAVED_CONTRACT':
      return {
        ...state,
        id: action.contract.id,
        contractNumber: action.contract.contractNumber,
        status: action.contract.status,
        saveSuccess: true,
        generalError: null,
      };

    case 'SET_COUNTERSIGNED':
      return {
        ...state,
        status: 'signed',
        studioSignerName: action.studioSignerName,
        studioSignerTitle: action.studioSignerTitle,
        studioSignedAt: action.signedAt,
        pdfSha256: action.pdfSha256,
        countersignModalOpen: false,
        generalError: null,
      };

    default:
      return state;
  }
}

export function validateContractComposer(
  state: Pick<
    ContractComposerState,
    'title' | 'locale' | 'templateId' | 'proposalId' | 'clauses' | 'internalNotes'
  >,
  t: (key: string) => string,
): { isValid: boolean; errors: ContractComposerErrors } {
  const errors: ContractComposerErrors = {};

  if (!state.title.trim()) {
    errors.title = t('validation.titleRequired');
  } else if (state.title.trim().length > 200) {
    errors.title = t('validation.titleTooLong');
  }

  if (!state.clauses.trim()) {
    errors.clauses = t('validation.clausesRequired');
  } else if (state.clauses.length > 512_000) {
    errors.clauses = t('validation.clausesTooLong');
  }

  if (state.internalNotes.length > 5000) {
    errors.internalNotes = t('validation.internalNotesTooLong');
  }

  const schemaResult = contractComposerDraftSchema.safeParse({
    title: state.title,
    locale: state.locale,
    templateId: state.templateId,
    proposalId: state.proposalId,
    clauses: state.clauses,
    internalNotes: state.internalNotes || null,
  });

  const isValid = schemaResult.success && !errors.title && !errors.clauses && !errors.internalNotes;
  return { isValid, errors };
}

export function validateSendContractForm(
  state: Pick<ContractComposerState, 'id' | 'sendValidityMode' | 'sendModalDate'>,
  t: (key: string) => string,
): { isValid: boolean; errors: ContractComposerErrors } {
  const errors: ContractComposerErrors = {};

  if (!state.sendModalDate) {
    errors.sendDate = t('validation.dateInPast');
  } else {
    const target = new Date(`${state.sendModalDate}T23:59:59.999Z`);
    if (Number.isNaN(target.getTime()) || target.getTime() <= Date.now()) {
      errors.sendDate = t('validation.dateInPast');
    }
  }

  if (state.id) {
    const parsed = sendContractFormSchema.safeParse({
      contractId: state.id,
      validityMode: state.sendValidityMode,
      validUntilDate: state.sendModalDate,
    });
    if (!parsed.success && !errors.sendDate) {
      errors.sendDate = t('validation.dateInPast');
    }
  }

  return { isValid: !errors.sendDate, errors };
}

export function validateCountersignForm(
  values: { studioSignerName: string; studioSignerTitle: string },
  t: (key: string) => string,
): { isValid: boolean; errors: ContractComposerErrors } {
  const errors: ContractComposerErrors = {};

  if (!values.studioSignerName.trim()) {
    errors.studioSignerName = t('validation.signatoryNameRequired');
  } else if (values.studioSignerName.trim().length > 200) {
    errors.studioSignerName = t('validation.signatoryNameTooLong');
  }

  if (values.studioSignerTitle.trim().length > 100) {
    errors.studioSignerTitle = t('validation.signatoryTitleTooLong');
  }

  const parsed = countersignFormSchema.safeParse({
    contractId: '01920000-0000-7000-8000-000000000001',
    studioSignerName: values.studioSignerName,
    studioSignerTitle: values.studioSignerTitle.trim() || undefined,
  });

  return {
    isValid: parsed.success && !errors.studioSignerName && !errors.studioSignerTitle,
    errors,
  };
}

export function buildSaveContractDraftPayload(
  state: ContractComposerState,
): SaveContractDraftInput {
  return {
    id: state.id,
    projectId: state.projectId,
    clientId: state.clientId,
    templateId: state.templateId,
    proposalId: state.proposalId,
    title: state.title.trim(),
    locale: state.locale,
    renderedBody: state.clauses,
    mergeValuesSnapshot: state.mergeOverrides,
    internalNotes: state.internalNotes.trim() ? state.internalNotes.trim() : null,
  };
}

export function buildSendContractPayload(
  state: ContractComposerState,
  contractId: string,
): SendContractInput {
  const validUntil = state.sendModalDate
    ? new Date(`${state.sendModalDate}T23:59:59.999Z`)
    : undefined;

  return {
    contractId,
    validUntil,
    mergeData: state.mergeOverrides,
  };
}

export interface ContractComposerActionHandlersParams {
  state: ContractComposerState;
  getState?: () => ContractComposerState;
  dispatch: React.Dispatch<ContractComposerAction>;
  t: (key: string) => string;
  router: { push: (url: string) => void; refresh: () => void };
  loadProposalAction: (input: {
    projectId: string;
  }) => Promise<ContractActionResult<AcceptedProposalSummary | null>>;
  saveDraftAction: (input: unknown) => Promise<ContractActionResult<Contract>>;
  sendAction: (input: unknown) => Promise<ContractActionResult<SendContractResult>>;
  countersignAction: (input: unknown) => Promise<ContractActionResult<CountersignContractResult>>;
}

export function createContractComposerActionHandlers({
  state: initialState,
  getState,
  dispatch,
  t,
  router,
  loadProposalAction,
  saveDraftAction,
  sendAction,
  countersignAction,
}: ContractComposerActionHandlersParams) {
  const getCurrentState = () => (getState ? getState() : initialState);

  const onGenerateFromProposal = async () => {
    const state = getCurrentState();
    dispatch({ type: 'SET_LOADING_PROPOSAL', loading: true });
    dispatch({ type: 'SET_GENERAL_ERROR', error: null });

    try {
      const result = await loadProposalAction({ projectId: state.projectId });
      if (!result.success) {
        dispatch({ type: 'SET_GENERAL_ERROR', error: result.error });
        dispatch({ type: 'SET_LOADING_PROPOSAL', loading: false });
        return;
      }

      const summary = result.data ?? state.acceptedProposal;
      if (!summary) {
        dispatch({ type: 'SET_LOADING_PROPOSAL', loading: false });
        dispatch({ type: 'SET_GENERAL_ERROR', error: t('proposalBridge.noneFound') });
        return;
      }

      const fields = buildProposalBridgeMergeFields(summary, state.locale);
      dispatch({
        type: 'APPLY_PROPOSAL_BRIDGE',
        proposalId: summary.proposalId,
        proposal: summary,
        fields,
      });
    } catch (err) {
      dispatch({
        type: 'SET_LOADING_PROPOSAL',
        loading: false,
      });
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: err instanceof Error ? err.message : t('errors.proposalLoadFailed'),
      });
    }
  };

  const onSaveDraft = async (): Promise<Contract | null> => {
    const state = getCurrentState();
    const { isValid, errors } = validateContractComposer(state, t);
    if (!isValid) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: errors.title ?? errors.clauses ?? errors.internalNotes ?? null,
      });
      return null;
    }

    dispatch({ type: 'SET_SAVING', saving: true });
    dispatch({ type: 'SET_GENERAL_ERROR', error: null });

    try {
      const payload = buildSaveContractDraftPayload(state);
      const result = await saveDraftAction(payload);
      if (result.success) {
        dispatch({ type: 'SET_SAVED_CONTRACT', contract: result.data });
        if (!state.id) {
          router.push(`/projects/${state.projectId}/contracts/${result.data.id}`);
        } else {
          router.refresh();
        }
        return result.data;
      }
      dispatch({ type: 'SET_GENERAL_ERROR', error: result.error });
      return null;
    } catch (err) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: err instanceof Error ? err.message : t('errors.saveFailed'),
      });
      return null;
    } finally {
      dispatch({ type: 'SET_SAVING', saving: false });
    }
  };

  const onOpenSendModal = async () => {
    const state = getCurrentState();
    const { isValid, errors } = validateContractComposer(state, t);
    if (!isValid) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: errors.title ?? errors.clauses ?? errors.internalNotes ?? null,
      });
      return;
    }

    // Persist draft before opening send modal so contractId exists and latest edits are stored
    dispatch({ type: 'SET_SAVING', saving: true });
    dispatch({ type: 'SET_GENERAL_ERROR', error: null });
    try {
      const payload = buildSaveContractDraftPayload(state);
      const result = await saveDraftAction(payload);
      if (result.success) {
        dispatch({ type: 'SET_SAVED_CONTRACT', contract: result.data });
        dispatch({ type: 'SET_SEND_MODAL_OPEN', open: true });
      } else {
        dispatch({ type: 'SET_GENERAL_ERROR', error: result.error });
      }
    } catch (err) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: err instanceof Error ? err.message : t('errors.saveFailed'),
      });
    } finally {
      dispatch({ type: 'SET_SAVING', saving: false });
    }
  };

  const onSubmitSendContract = async () => {
    const state = getCurrentState();
    const { isValid, errors } = validateSendContractForm(state, t);
    if (!isValid) {
      dispatch({ type: 'SET_GENERAL_ERROR', error: errors.sendDate ?? null });
      return;
    }
    if (!state.id) {
      dispatch({ type: 'SET_GENERAL_ERROR', error: t('errors.saveBeforeSend') });
      return;
    }

    dispatch({ type: 'SET_SENDING', sending: true });
    dispatch({ type: 'SET_GENERAL_ERROR', error: null });

    try {
      const payload = buildSendContractPayload(state, state.id);
      const result = await sendAction(payload);
      if (result.success) {
        dispatch({ type: 'SET_SEND_MODAL_OPEN', open: false });
        router.push(
          `/projects/${state.projectId}?contractSent=1&contractNumber=${encodeURIComponent(
            result.data.contractNumber,
          )}`,
        );
      } else {
        dispatch({ type: 'SET_GENERAL_ERROR', error: result.error });
      }
    } catch (err) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: err instanceof Error ? err.message : t('errors.sendFailed'),
      });
    } finally {
      dispatch({ type: 'SET_SENDING', sending: false });
    }
  };

  const onSubmitCountersign = async (values: {
    studioSignerName: string;
    studioSignerTitle: string;
  }) => {
    const state = getCurrentState();
    const { isValid, errors } = validateCountersignForm(values, t);
    if (!isValid) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: errors.studioSignerName ?? errors.studioSignerTitle ?? null,
      });
      return;
    }
    if (!state.id) return;

    dispatch({ type: 'SET_COUNTERSIGNING', countersigning: true });
    dispatch({ type: 'SET_GENERAL_ERROR', error: null });

    try {
      const result = await countersignAction({
        contractId: state.id,
        studioSignerName: values.studioSignerName.trim(),
        studioSignerTitle: values.studioSignerTitle.trim() || undefined,
      });

      if (result.success) {
        dispatch({
          type: 'SET_COUNTERSIGNED',
          studioSignerName: values.studioSignerName.trim(),
          studioSignerTitle: values.studioSignerTitle.trim() || null,
          pdfSha256: result.data.pdfSha256,
          signedAt: new Date(),
        });
        router.refresh();
      } else {
        dispatch({ type: 'SET_GENERAL_ERROR', error: result.error });
      }
    } catch (err) {
      dispatch({
        type: 'SET_GENERAL_ERROR',
        error: err instanceof Error ? err.message : t('errors.countersignFailed'),
      });
    } finally {
      dispatch({ type: 'SET_COUNTERSIGNING', countersigning: false });
    }
  };

  return {
    onGenerateFromProposal,
    onSaveDraft,
    onOpenSendModal,
    onSubmitSendContract,
    onSubmitCountersign,
    handleGenerateProposalClick: () => {
      void onGenerateFromProposal();
    },
    handleSaveDraftClick: () => {
      void onSaveDraft();
    },
    handleOpenSendClick: () => {
      void onOpenSendModal();
    },
  };
}

export function createContractComposerViewHandlers(
  dispatch: React.Dispatch<ContractComposerAction>,
  templates: ContractTemplate[],
) {
  return {
    handleTitleChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'SET_TITLE', title: e.target.value });
    },
    handleLocaleChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      const locale = e.target.value === 'de' ? 'de' : 'en';
      dispatch({ type: 'SET_LOCALE', locale });
    },
    handleTemplateTypeFilterChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      dispatch({ type: 'SET_TEMPLATE_TYPE_FILTER', projectTypeKey: e.target.value });
    },
    handleTemplateSelectChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      const tplId = e.target.value;
      const found = tplId ? (templates.find((t) => t.id === tplId) ?? null) : null;
      dispatch({ type: 'SELECT_TEMPLATE', template: found });
    },
    handleClausesChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      dispatch({ type: 'SET_CLAUSES', clauses: e.target.value });
    },
    handleInternalNotesChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      dispatch({ type: 'SET_INTERNAL_NOTES', notes: e.target.value });
    },
    handleOverrideChange: (token: string, value: string) => {
      dispatch({ type: 'SET_MERGE_OVERRIDE', token, value });
    },
    handleResetOverride: (token: string) => {
      dispatch({ type: 'RESET_MERGE_OVERRIDE', token });
    },
    handleToggleInspector: (currentOpen: boolean) => () => {
      dispatch({ type: 'SET_INSPECTOR_OPEN', open: !currentOpen });
    },
    handleOpenPreviewModal: () => {
      dispatch({ type: 'SET_PREVIEW_MODAL_OPEN', open: true });
    },
    handleClosePreviewModal: () => {
      dispatch({ type: 'SET_PREVIEW_MODAL_OPEN', open: false });
    },
    handlePreviewDialogOpenChange: (open: boolean) => {
      if (!open) {
        dispatch({ type: 'SET_PREVIEW_MODAL_OPEN', open: false });
      }
    },
    handleCloseSendModal: () => {
      dispatch({ type: 'SET_SEND_MODAL_OPEN', open: false });
    },
    handleSendValidityModeChange: (currentDate: string) => (mode: ContractValidityMode) => {
      const nextDate = mode === 'custom' ? currentDate : getValidUntilDateForPreset(mode);
      dispatch({ type: 'SET_SEND_VALIDITY_MODE', mode, date: nextDate });
    },
    handleSendDateChange: (date: string) => {
      dispatch({ type: 'SET_SEND_MODAL_DATE', date });
    },
    handleOpenCountersignModal: () => {
      dispatch({ type: 'SET_COUNTERSIGN_MODAL_OPEN', open: true });
    },
    handleCloseCountersignModal: () => {
      dispatch({ type: 'SET_COUNTERSIGN_MODAL_OPEN', open: false });
    },
  };
}

export function createMergeOverrideRowHandlers(
  token: string,
  onOverrideChange: (token: string, value: string) => void,
  onResetOverride: (token: string) => void,
) {
  return {
    handleChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onOverrideChange(token, e.target.value);
    },
    handleReset: () => {
      onResetOverride(token);
    },
  };
}

export function createPreviewDialogController(
  onClose: () => void,
  triggerRef?: React.RefObject<HTMLElement | null>,
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) {
        onClose();
      }
    },
    handleCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      triggerRef?.current?.focus();
    },
  };
}

export function createSendContractModalController(
  onClose: () => void,
  onPresetChange: (mode: ContractValidityMode) => void,
  onDateChange: (date: string) => void,
  triggerRef?: React.RefObject<HTMLElement | null>,
  onSubmit?: () => void | Promise<void>,
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) {
        onClose();
      }
    },
    handleCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      triggerRef?.current?.focus();
    },
    handlePresetSelectChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      const val = e.target.value;
      const mode: ContractValidityMode =
        val === '7' || val === '14' || val === '30' || val === 'custom' ? val : '14';
      onPresetChange(mode);
    },
    handleDateInputChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      onDateChange(e.target.value);
    },
    handleSubmitClick: () => {
      void onSubmit?.();
    },
  };
}

export function createCountersignModalController(
  onClose: () => void,
  triggerRef?: React.RefObject<HTMLElement | null>,
  setName?: (val: string) => void,
  setTitle?: (val: string) => void,
  submitParams?: {
    isValid: boolean;
    isCountersigning: boolean;
    signerName: string;
    signerTitle: string;
    onSubmit: (values: {
      studioSignerName: string;
      studioSignerTitle: string;
    }) => void | Promise<void>;
  },
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) {
        onClose();
      }
    },
    handleCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      triggerRef?.current?.focus();
    },
    handleNameChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setName?.(e.target.value);
    },
    handleTitleChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setTitle?.(e.target.value);
    },
    handleFormSubmit: (e: React.SyntheticEvent) => {
      e.preventDefault();
      if (!submitParams || !submitParams.isValid || submitParams.isCountersigning) return;
      void submitParams.onSubmit({
        studioSignerName: submitParams.signerName,
        studioSignerTitle: submitParams.signerTitle,
      });
    },
  };
}
