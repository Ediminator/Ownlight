'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import {
  ChevronRight,
  FileSignature,
  Sparkles,
  Save,
  Eye,
  Send,
  User,
  CheckCircle2,
  AlertTriangle,
  SlidersHorizontal,
  RotateCcw,
  Stamp,
  Lock,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  getAcceptedProposalForContractAction,
  saveContractDraftAction,
  sendContractAction,
  countersignContractAction,
} from '@/server/contracts/actions';
import type { Contract, ContractTemplate } from '@/server/db/schema/contracts';
import type { StudioSettings } from '@/server/db/schema/studio-settings';
import type { AcceptedProposalSummary } from '@/server/proposals/accepted-summary';
import { formatCurrency } from '@/lib/formatters';
import {
  TOKEN_GROUPS,
  computeEffectiveMergeData,
  contractComposerReducer,
  countWordsAndChars,
  createContractComposerActionHandlers,
  createContractComposerViewHandlers,
  createInitialContractComposerState,
  createMergeOverrideRowHandlers,
  createPreviewDialogController,
  filterTemplatesByProjectType,
  formatUtcTimestamp,
  renderLiveContractPreview,
  validateContractComposer,
  type ContractComposerClient,
  type ContractComposerProject,
  type ContractComposerShoot,
} from './contract-composer-helpers';
import { SendContractModal } from './send-contract-modal';
import { StudioCountersignModal } from './studio-countersign-modal';
import { ContractFormattedBody } from './contract-formatted-body';

const PROJECT_TYPE_OPTIONS = [
  'wedding',
  'portrait',
  'commercial',
  'event',
  'video',
  'engagement',
  'editorial',
] as const;

interface MergeOverrideFieldRowProps {
  token: string;
  label: string;
  baseValue: string;
  overrideValue: string | undefined;
  multiline?: boolean;
  disabled: boolean;
  overriddenBadgeLabel: string;
  resetLabel: string;
  notSetLabel: string;
  onOverrideChange: (token: string, value: string) => void;
  onResetOverride: (token: string) => void;
}

function MergeOverrideFieldRow({
  token,
  label,
  baseValue,
  overrideValue,
  multiline,
  disabled,
  overriddenBadgeLabel,
  resetLabel,
  notSetLabel,
  onOverrideChange,
  onResetOverride,
}: MergeOverrideFieldRowProps) {
  const inputId = `merge-override-${token.replace('.', '-')}`;
  const isOverridden = overrideValue !== undefined;
  const displayValue = isOverridden ? overrideValue : baseValue;
  const rowHandlers = createMergeOverrideRowHandlers(token, onOverrideChange, onResetOverride);

  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 min-w-0">
        <label
          htmlFor={inputId}
          className="text-xs font-medium text-foreground min-w-0 break-words"
        >
          {label}
          <span className="ml-1.5 font-mono text-[11px] text-muted-foreground break-all">
            {`{{${token}}}`}
          </span>
        </label>
        {isOverridden && !disabled && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full">
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
              {overriddenBadgeLabel}
            </span>
            <button
              type="button"
              data-testid={`reset-override-${token.replace('.', '-')}`}
              onClick={rowHandlers.handleReset}
              className="inline-flex items-center justify-center gap-1 min-h-6 min-w-6 px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
            >
              <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{resetLabel}</span>
            </button>
          </div>
        )}
      </div>

      {multiline ? (
        <textarea
          id={inputId}
          data-testid={inputId}
          rows={2}
          disabled={disabled}
          value={displayValue}
          placeholder={notSetLabel}
          onChange={rowHandlers.handleChange}
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
        />
      ) : (
        <input
          id={inputId}
          data-testid={inputId}
          type="text"
          disabled={disabled}
          value={displayValue}
          placeholder={notSetLabel}
          onChange={rowHandlers.handleChange}
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
        />
      )}
    </div>
  );
}

export interface ClientPreviewDialogProps {
  open: boolean;
  studioName: string;
  clientName: string;
  renderedText: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}

export function ClientPreviewDialog({
  open,
  studioName,
  clientName,
  renderedText,
  triggerRef,
  onClose,
}: ClientPreviewDialogProps) {
  const t = useTranslations('contracts.composer');
  const controller = createPreviewDialogController(onClose, triggerRef);

  return (
    <Dialog open={open} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="client-preview-modal"
        closeAriaLabel={t('closeModalAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="flex flex-col sm:max-w-2xl max-h-[85vh] overflow-hidden"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-lg font-semibold text-foreground">
            {t('previewModal.title')}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {t('previewModal.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div>
              <p className="font-semibold text-muted-foreground uppercase">
                {t('previewModal.studioHeading')}
              </p>
              <p className="font-medium text-foreground">{studioName}</p>
            </div>
            <div>
              <p className="font-semibold text-muted-foreground uppercase">
                {t('previewModal.clientHeading')}
              </p>
              <p className="font-medium text-foreground">{clientName}</p>
            </div>
          </div>

          <div
            data-testid="client-preview-body"
            className="rounded-lg border border-border bg-background p-4 text-sm leading-relaxed text-foreground"
          >
            <ContractFormattedBody text={renderedText} />
          </div>

          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            {t('previewModal.signaturePlaceholder')}
          </div>
        </div>

        <DialogFooter className="shrink-0 pt-3 border-t border-border">
          <Button
            type="button"
            variant="outline"
            data-testid="close-client-preview-btn"
            onClick={onClose}
            className="w-full sm:w-auto"
          >
            {t('previewModal.closeButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ContractComposerProps {
  project: ContractComposerProject;
  client: ContractComposerClient;
  primaryShoot?: ContractComposerShoot | null;
  templates: ContractTemplate[];
  studioSettings: StudioSettings;
  acceptedProposal?: AcceptedProposalSummary | null;
  initialContract?: Contract | null;
  locale?: string;
}

export function ContractComposer({
  project,
  client,
  primaryShoot = null,
  templates,
  studioSettings,
  acceptedProposal = null,
  initialContract = null,
  locale = 'en',
}: ContractComposerProps) {
  const t = useTranslations('contracts.composer');
  const router = useRouter();
  const routeLocale: 'en' | 'de' = locale === 'de' ? 'de' : 'en';

  const previewButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const sendButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const countersignButtonRef = React.useRef<HTMLButtonElement | null>(null);

  const [state, dispatch] = React.useReducer(
    contractComposerReducer,
    {
      project,
      client,
      primaryShoot,
      templates,
      studioSettings,
      acceptedProposal,
      contract: initialContract,
      routeLocale,
      defaultTitle: t('defaultTitle', { projectTitle: project.title }),
    },
    createInitialContractComposerState,
  );

  const isDraft = state.status === 'draft';
  const { isValid, errors } = validateContractComposer(state, t);
  const filteredTemplates = filterTemplatesByProjectType(templates, state.templateTypeFilter);
  const effectiveMergeData = computeEffectiveMergeData(state.baseMergeData, state.mergeOverrides);
  const livePreview = isDraft
    ? renderLiveContractPreview(state.clauses, effectiveMergeData)
    : { renderedText: state.clauses, evaluatedValues: effectiveMergeData, unmappedTokens: [] };

  const { words, chars } = countWordsAndChars(state.clauses);

  const actionHandlers = createContractComposerActionHandlers({
    state,
    dispatch,
    t,
    router,
    loadProposalAction: getAcceptedProposalForContractAction,
    saveDraftAction: saveContractDraftAction,
    sendAction: sendContractAction,
    countersignAction: countersignContractAction,
  });

  const viewHandlers = createContractComposerViewHandlers(dispatch, templates);

  const templateTypeBadgeLabel = state.selectedTemplateProjectTypeKey
    ? PROJECT_TYPE_OPTIONS.includes(
        state.selectedTemplateProjectTypeKey as (typeof PROJECT_TYPE_OPTIONS)[number],
      )
      ? t(`templateSelector.projectTypes.${state.selectedTemplateProjectTypeKey}`)
      : state.selectedTemplateProjectTypeKey
    : t('templateSelector.projectTypeNone');

  const intlLocale = routeLocale === 'de' ? 'de-DE' : 'en-US';
  const acceptedProposalTotal = state.acceptedProposal
    ? formatCurrency(state.acceptedProposal.totalMinor, state.acceptedProposal.currency, intlLocale)
    : null;

  const effectiveMergeMap = new Map<string, string>(Object.entries(effectiveMergeData));
  const baseMergeMap = new Map<string, string>(Object.entries(state.baseMergeData));
  const overrideMap = new Map<string, string>(Object.entries(state.mergeOverrides));

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12" data-testid="contract-composer">
      {/* Breadcrumb Navigation */}
      <nav
        aria-label={t('breadcrumbLabel')}
        className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
      >
        <Link
          href="/projects"
          data-testid="breadcrumb-projects"
          className="hover:text-foreground transition-colors"
        >
          {t('projectLabel')}
        </Link>
        <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        <Link
          href={`/projects/${project.id}`}
          data-testid="breadcrumb-project-detail"
          className="hover:text-foreground transition-colors truncate max-w-xs"
        >
          {project.title}
        </Link>
        <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="text-foreground font-medium truncate max-w-xs">
          {state.contractNumber ?? t('newContract')}
        </span>
      </nav>

      {/* Countersignature Required Banner */}
      {state.status === 'signed_by_client' && (
        <div
          role="region"
          aria-label={t('countersignBanner.title')}
          data-testid="countersign-banner"
          className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-amber-950 dark:text-amber-200 flex items-center gap-2">
              <Stamp className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('countersignBanner.title')}</span>
            </h2>
            <p className="text-xs text-amber-900 dark:text-amber-300">
              {t('countersignBanner.description', {
                signerName: state.clientSignerName ?? client.displayName,
                signedAt: formatUtcTimestamp(state.clientSignedAt),
              })}
            </p>
          </div>
          <Button
            ref={countersignButtonRef}
            type="button"
            data-testid="open-countersign-modal-btn"
            onClick={viewHandlers.handleOpenCountersignModal}
            className="w-full sm:w-auto shrink-0 flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Stamp className="h-4 w-4" aria-hidden="true" />
            <span>{t('actions.countersignButton')}</span>
          </Button>
        </div>
      )}

      {/* Executed & Sealed Banner */}
      {state.status === 'signed' && (
        <div
          role="status"
          data-testid="contract-signed-banner"
          className="rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 p-4 space-y-1"
        >
          <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('signedBanner.title')}</span>
          </p>
          <p className="text-xs text-emerald-800 dark:text-emerald-300">
            {t('signedBanner.description', {
              signerName: state.studioSignerName ?? studioSettings.studio_name,
              signedAt: formatUtcTimestamp(state.studioSignedAt),
            })}
          </p>
          {state.pdfSha256 && (
            <p className="text-xs font-mono text-emerald-800 dark:text-emerald-300 break-all">
              {t('signedBanner.shaLabel')} {state.pdfSha256}
            </p>
          )}
        </div>
      )}

      {/* Workspace Header Card */}
      <div className="rounded-xl border border-border bg-card p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <FileSignature className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                {state.id ? t('editTitle') : t('title')}
              </h1>
              <p className="text-xs text-muted-foreground">
                {project.title}
                {state.contractNumber ? ` · ${state.contractNumber}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            <span
              data-testid="contract-status-badge"
              className="text-xs font-semibold px-2.5 py-1 rounded-full uppercase tracking-wider bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-300 dark:border-zinc-700"
            >
              {t(`status.${state.status}`)}
            </span>
          </div>
        </div>

        {!isDraft && (
          <div
            data-testid="contract-readonly-notice"
            className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground flex items-center gap-2"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t('readOnlyNotice')}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {/* Contract Title */}
          <div className="md:col-span-2 space-y-1.5">
            <label
              htmlFor="contract-title-input"
              className="block text-sm font-medium text-foreground"
            >
              {t('contractTitleLabel')}
            </label>
            <input
              id="contract-title-input"
              data-testid="contract-title-input"
              type="text"
              disabled={!isDraft}
              placeholder={t('contractTitlePlaceholder')}
              value={state.title}
              onChange={viewHandlers.handleTitleChange}
              aria-invalid={Boolean(errors.title)}
              aria-describedby={errors.title ? 'contract-title-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
            />
            {errors.title && (
              <p
                id="contract-title-error"
                role="alert"
                data-testid="contract-title-error"
                className="text-xs text-red-600 dark:text-red-400 font-medium"
              >
                {errors.title}
              </p>
            )}
          </div>

          {/* Contract Language */}
          <div className="space-y-1.5">
            <label
              htmlFor="contract-locale-select"
              className="block text-sm font-medium text-foreground"
            >
              {t('contractLocaleLabel')}
            </label>
            <select
              id="contract-locale-select"
              data-testid="contract-locale-select"
              disabled={!isDraft}
              value={state.locale}
              onChange={viewHandlers.handleLocaleChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[38px] disabled:opacity-60"
            >
              <option value="en">{t('localeEn')}</option>
              <option value="de">{t('localeDe')}</option>
            </select>
          </div>

          {/* Client Summary */}
          <div
            className="rounded-lg bg-muted/30 border border-border p-3 space-y-0.5 text-xs"
            data-testid="contract-client-card"
          >
            <div className="flex items-center gap-1.5 text-muted-foreground font-medium">
              <User className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('clientLabel')}</span>
            </div>
            <p
              className="font-semibold text-foreground text-sm truncate"
              data-testid="contract-client-name"
            >
              {client.displayName}
            </p>
            {client.email && (
              <p className="text-muted-foreground truncate" data-testid="contract-client-email">
                {client.email}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Proposal Bridge, Template Selector, Clause Editor */}
        <div className="lg:col-span-7 space-y-6">
          {/* Proposal-to-Contract Bridge */}
          <section
            aria-labelledby="proposal-bridge-heading"
            data-testid="proposal-bridge-section"
            className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <h2
                  id="proposal-bridge-heading"
                  className="text-base font-semibold text-foreground flex items-center gap-2"
                >
                  <Sparkles className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  <span>{t('proposalBridge.title')}</span>
                </h2>
                <p className="text-xs text-muted-foreground">{t('proposalBridge.subtitle')}</p>
              </div>

              <Button
                type="button"
                variant="outline"
                data-testid="generate-from-proposal-btn"
                disabled={!isDraft || !state.acceptedProposal || state.isLoadingProposal}
                onClick={actionHandlers.handleGenerateProposalClick}
                className="w-full sm:w-auto shrink-0 flex items-center justify-center gap-2 whitespace-normal text-center h-auto min-h-9 py-2"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>
                  {state.isLoadingProposal
                    ? t('proposalBridge.loading')
                    : t('proposalBridge.button')}
                </span>
              </Button>
            </div>

            {state.acceptedProposal && acceptedProposalTotal ? (
              <p
                className="text-xs text-foreground font-medium"
                data-testid="accepted-proposal-summary"
              >
                {t('proposalBridge.availableSummary', {
                  packageName: state.acceptedProposal.packageName,
                  total: acceptedProposalTotal,
                })}
              </p>
            ) : (
              <p
                className="text-xs text-muted-foreground"
                data-testid="no-accepted-proposal-notice"
              >
                {t('proposalBridge.noneAvailable')}
              </p>
            )}

            {state.proposalApplied && (
              <div
                role="status"
                data-testid="proposal-bridge-success"
                className="rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('proposalBridge.applied')}</span>
              </div>
            )}
          </section>

          {/* Template Selector */}
          <section
            aria-labelledby="template-selector-heading"
            data-testid="template-selector-section"
            className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="template-selector-heading"
                className="text-base font-semibold text-foreground"
              >
                {t('templateSelector.title')}
              </h2>
              <span
                data-testid="selected-template-project-type"
                className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-muted text-foreground border border-border"
              >
                {t('templateSelector.projectTypeLabel')}: {templateTypeBadgeLabel}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="template-project-type-filter"
                  className="block text-xs font-medium text-foreground"
                >
                  {t('templateSelector.filterLabel')}
                </label>
                <select
                  id="template-project-type-filter"
                  data-testid="template-project-type-filter"
                  disabled={!isDraft}
                  value={state.templateTypeFilter}
                  onChange={viewHandlers.handleTemplateTypeFilterChange}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[38px] disabled:opacity-60"
                >
                  <option value="all">{t('templateSelector.filterAll')}</option>
                  {PROJECT_TYPE_OPTIONS.map((typeKey) => (
                    <option key={typeKey} value={typeKey}>
                      {t(`templateSelector.projectTypes.${typeKey}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="contract-template-select"
                  className="block text-xs font-medium text-foreground"
                >
                  {t('templateSelector.selectLabel')}
                </label>
                <select
                  id="contract-template-select"
                  data-testid="contract-template-select"
                  disabled={!isDraft}
                  value={state.templateId ?? ''}
                  onChange={viewHandlers.handleTemplateSelectChange}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[38px] disabled:opacity-60"
                >
                  <option value="">{t('templateSelector.selectPlaceholder')}</option>
                  {filteredTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Clause Editor */}
          <section
            aria-labelledby="clause-editor-heading"
            data-testid="clause-editor-section"
            className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="clause-editor-heading" className="text-base font-semibold text-foreground">
                {t('clauseEditor.title')}
              </h2>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span data-testid="clauses-word-count">
                  {t('clauseEditor.wordCount', { words })}
                </span>
                <span aria-hidden="true">·</span>
                <span data-testid="clauses-char-count">
                  {t('clauseEditor.charCount', { chars })}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="contract-clauses-editor"
                className="block text-xs font-medium text-foreground"
              >
                {t('clauseEditor.label')}
              </label>
              <textarea
                id="contract-clauses-editor"
                data-testid="contract-clauses-editor"
                rows={14}
                disabled={!isDraft}
                value={state.clauses}
                placeholder={t('clauseEditor.placeholder')}
                onChange={viewHandlers.handleClausesChange}
                aria-invalid={Boolean(errors.clauses)}
                aria-describedby={errors.clauses ? 'contract-clauses-error' : undefined}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
              />
              {errors.clauses && (
                <p
                  id="contract-clauses-error"
                  role="alert"
                  data-testid="contract-clauses-error"
                  className="text-xs text-red-600 dark:text-red-400 font-medium"
                >
                  {errors.clauses}
                </p>
              )}
            </div>

            {/* Studio Internal Notes */}
            <div className="space-y-1.5 pt-2 border-t border-border">
              <label
                htmlFor="contract-internal-notes"
                className="block text-xs font-medium text-foreground"
              >
                {t('clauseEditor.internalNotesLabel')}
              </label>
              <textarea
                id="contract-internal-notes"
                data-testid="contract-internal-notes"
                rows={2}
                disabled={!isDraft}
                value={state.internalNotes}
                placeholder={t('clauseEditor.internalNotesPlaceholder')}
                onChange={viewHandlers.handleInternalNotesChange}
                aria-invalid={Boolean(errors.internalNotes)}
                aria-describedby={errors.internalNotes ? 'contract-notes-error' : undefined}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
              />
              {errors.internalNotes && (
                <p
                  id="contract-notes-error"
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 font-medium"
                >
                  {errors.internalNotes}
                </p>
              )}
            </div>
          </section>
        </div>

        {/* Right Column: Merge-Field Inspector & Live Preview */}
        <aside
          aria-labelledby="merge-inspector-heading"
          data-testid="merge-field-inspector"
          className="lg:col-span-5 space-y-5 min-w-0"
        >
          <div className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <h2
                id="merge-inspector-heading"
                className="text-base font-semibold text-foreground flex items-center gap-2"
              >
                <SlidersHorizontal className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <span>{t('inspector.title')}</span>
              </h2>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="toggle-inspector-btn"
                aria-expanded={state.inspectorOpen}
                onClick={viewHandlers.handleToggleInspector(state.inspectorOpen)}
              >
                {state.inspectorOpen ? t('inspector.toggleHide') : t('inspector.toggleShow')}
              </Button>
            </div>

            {state.inspectorOpen && (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t('inspector.overridesTitle')}
                  </h3>
                  <p className="text-xs text-muted-foreground">{t('inspector.overridesHelp')}</p>
                </div>

                <div
                  data-testid="merge-overrides-scroll-container"
                  className="space-y-4 max-h-[380px] overflow-y-auto overflow-x-hidden min-w-0 pr-1"
                >
                  {TOKEN_GROUPS.map((group) => (
                    <fieldset
                      key={group.id}
                      className="min-w-0 rounded-lg border border-border p-3 space-y-2.5"
                    >
                      <legend className="px-1.5 text-xs font-semibold text-foreground">
                        {t(group.titleKey)}
                      </legend>
                      {group.tokens.map((meta) => (
                        <MergeOverrideFieldRow
                          key={meta.token}
                          token={meta.token}
                          label={t(meta.labelKey)}
                          baseValue={baseMergeMap.get(meta.token) ?? ''}
                          overrideValue={overrideMap.get(meta.token)}
                          multiline={meta.multiline}
                          disabled={!isDraft}
                          overriddenBadgeLabel={t('inspector.overriddenBadge')}
                          resetLabel={t('inspector.resetButton')}
                          notSetLabel={t('inspector.emptyValue')}
                          onOverrideChange={viewHandlers.handleOverrideChange}
                          onResetOverride={viewHandlers.handleResetOverride}
                        />
                      ))}
                    </fieldset>
                  ))}
                </div>
              </div>
            )}

            {/* Live Rendered Agreement Preview */}
            <div className="space-y-2 pt-3 border-t border-border">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('inspector.livePreviewTitle')}
              </h3>

              {livePreview.unmappedTokens.length > 0 && (
                <div
                  role="status"
                  data-testid="unmapped-tokens-warning"
                  className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-300 flex items-start gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {t('inspector.unmappedWarning', {
                      tokens: livePreview.unmappedTokens.join(', '),
                    })}
                  </span>
                </div>
              )}

              <div
                data-testid="live-agreement-preview"
                className="rounded-lg border border-border bg-muted/20 p-4 text-xs leading-relaxed text-foreground max-h-[360px] overflow-y-auto font-sans"
              >
                {livePreview.renderedText ? (
                  <ContractFormattedBody text={livePreview.renderedText} compact />
                ) : (
                  <p className="text-muted-foreground">{t('clauseEditor.placeholder')}</p>
                )}
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Feedback Notifications & Sticky Action Bar */}
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-3">
        {state.saveSuccess && (
          <div
            role="status"
            data-testid="draft-save-success"
            className="rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('actions.saveSuccess')}</span>
          </div>
        )}

        {state.generalError && (
          <div
            role="alert"
            data-testid="composer-general-error"
            className="rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium"
          >
            {state.generalError}
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
          <Button
            ref={previewButtonRef}
            type="button"
            variant="outline"
            data-testid="preview-as-client-btn"
            onClick={viewHandlers.handleOpenPreviewModal}
            className="w-full sm:w-auto flex items-center justify-center gap-2"
          >
            <Eye className="h-4 w-4" aria-hidden="true" />
            <span>{t('actions.previewAsClient')}</span>
          </Button>

          {isDraft && (
            <>
              <Button
                type="button"
                variant="outline"
                data-testid="save-draft-btn"
                disabled={!isValid || state.isSaving}
                onClick={actionHandlers.handleSaveDraftClick}
                className="w-full sm:w-auto flex items-center justify-center gap-2"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{state.isSaving ? t('actions.saving') : t('actions.saveDraft')}</span>
              </Button>

              <Button
                ref={sendButtonRef}
                type="button"
                data-testid="open-send-contract-btn"
                disabled={!isValid || state.isSaving}
                onClick={actionHandlers.handleOpenSendClick}
                className="w-full sm:w-auto flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>{t('actions.sendToClient')}</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Preview as Client Modal */}
      <ClientPreviewDialog
        open={state.previewModalOpen}
        studioName={studioSettings.studio_name}
        clientName={
          effectiveMergeMap.get('client.name')?.trim()
            ? (effectiveMergeMap.get('client.name') ?? client.displayName)
            : client.displayName
        }
        renderedText={livePreview.renderedText}
        triggerRef={previewButtonRef}
        onClose={viewHandlers.handleClosePreviewModal}
      />

      {/* Send Contract Modal */}
      <SendContractModal
        state={state}
        client={client}
        packageTotal={
          effectiveMergeMap.get('package.total')?.trim()
            ? effectiveMergeMap.get('package.total')
            : undefined
        }
        triggerRef={sendButtonRef}
        onClose={viewHandlers.handleCloseSendModal}
        onPresetChange={viewHandlers.handleSendValidityModeChange(state.sendModalDate)}
        onDateChange={viewHandlers.handleSendDateChange}
        onSubmit={actionHandlers.onSubmitSendContract}
      />

      {/* Studio Countersignature Modal */}
      <StudioCountersignModal
        state={state}
        studioSettings={studioSettings}
        triggerRef={countersignButtonRef}
        onClose={viewHandlers.handleCloseCountersignModal}
        onSubmit={actionHandlers.onSubmitCountersign}
      />
    </div>
  );
}
