'use client';

import * as React from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  FileSignature,
  Plus,
  Pencil,
  Copy,
  Check,
  Bell,
  Ban,
  Download,
  XCircle,
  Stamp,
  Calendar,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProjectDetailContract } from '@/server/projects/service';
import {
  getContractStatusBadgeClasses,
  formatContractDate,
  isContractLinkActive,
  isContractLinkRevoked,
  isDraftContract,
  isAwaitingCountersignContract,
  isVoidableContract,
  isSignedPdfDownloadable,
  useContractsSectionController,
  type ContractsSectionController,
} from './contracts-section-helpers';
import { RevokeContractDialog } from './revoke-contract-dialog';
import { VoidContractDialog } from './void-contract-dialog';

export interface ContractsSectionProps {
  projectId: string;
  initialContracts: ProjectDetailContract[];
  locale: string;
  onContractsChange?: (contracts: ProjectDetailContract[]) => void;
  controllerOverride?: ContractsSectionController;
}

export function ContractsSection({
  projectId,
  initialContracts,
  locale,
  onContractsChange,
  controllerOverride,
}: ContractsSectionProps) {
  const t = useTranslations('projects.detail.contracts');

  const [contracts, setContracts] = React.useState<ProjectDetailContract[]>(initialContracts);

  const defaultController = useContractsSectionController({
    contracts,
    setContracts,
    onContractsChange,
    messages: {
      copyError: t('actions.copyError'),
      reminderSent: t('actions.reminderSent'),
      reminderRateLimited: t('actions.reminderRateLimited'),
      reminderError: t('actions.reminderError'),
      revokeError: t('actions.revokeError'),
      voidError: t('actions.voidError'),
    },
  });

  const {
    copiedContractId,
    remindingContractId,
    revokingContract,
    isRevoking,
    revokeError,
    voidingContract,
    voidReason,
    setVoidReason,
    isVoiding,
    voidError,
    actionSuccess,
    actionError,
    revokeTriggerRef,
    voidTriggerRef,
    viewController,
    handleCloseRevoke,
    handleConfirmRevoke,
    handleCloseVoid,
    handleConfirmVoid,
  } = controllerOverride ?? defaultController;

  return (
    <section
      data-testid="project-contracts-section"
      className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-6"
      aria-labelledby="contracts-section-heading"
    >
      {/* Section Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileSignature className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="contracts-section-heading"
              className="text-lg font-bold tracking-tight text-foreground sm:text-xl [overflow-wrap:anywhere]"
            >
              {t('title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('description')}
          </p>
        </div>

        <Link
          href={`/${locale}/projects/${projectId}/contracts/new`}
          data-testid="new-contract-btn"
          className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[36px] shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('newContract')}</span>
        </Link>
      </div>

      {/* Inline Feedback Status / Alert */}
      {actionSuccess && (
        <div
          role="status"
          data-testid="contract-action-success"
          className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="contract-action-error"
          className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Contracts List or Empty State */}
      {contracts.length === 0 ? (
        <div
          data-testid="contracts-empty-state"
          className="rounded-lg border border-dashed border-border p-8 text-center space-y-3"
        >
          <div className="flex h-12 w-12 mx-auto items-center justify-center rounded-full bg-muted/60 text-muted-foreground">
            <FileSignature className="h-6 w-6" aria-hidden="true" />
          </div>
          <p className="text-sm text-muted-foreground max-w-sm mx-auto">{t('empty')}</p>
          <Link
            href={`/${locale}/projects/${projectId}/contracts/new`}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline min-h-[44px] sm:min-h-[32px]"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('newContract')}</span>
          </Link>
        </div>
      ) : (
        <div data-testid="contracts-list" className="space-y-3">
          {contracts.map((contract) => {
            const isCopied = copiedContractId === contract.id;
            const isReminding = remindingContractId === contract.id;
            const isDraft = isDraftContract(contract);
            const isLinkActive = isContractLinkActive(contract);
            const isLinkRevoked = isContractLinkRevoked(contract);
            const awaitingCountersign = isAwaitingCountersignContract(contract);
            const canVoid = isVoidableContract(contract);
            const canDownloadPdf = isSignedPdfDownloadable(contract);
            const badgeClasses = getContractStatusBadgeClasses(contract.status);
            const contractLocaleKey = contract.locale === 'de' ? 'de' : 'en';

            return (
              <div
                key={contract.id}
                data-testid={`contract-item-${contract.id}`}
                className="rounded-lg border border-border bg-background p-4 sm:p-5 transition-colors hover:border-border/80 space-y-4 min-w-0"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between min-w-0">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-testid={`contract-status-badge-${contract.id}`}
                        className={cn(
                          'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold border',
                          badgeClasses,
                        )}
                      >
                        {t(`statuses.${contract.status}`)}
                      </span>

                      <span
                        data-testid={`contract-number-${contract.id}`}
                        className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-mono font-medium text-foreground"
                      >
                        {contract.contractNumber}
                      </span>

                      <span
                        data-testid={`contract-locale-${contract.id}`}
                        className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                      >
                        {t(`locales.${contractLocaleKey}`)}
                      </span>

                      {isLinkRevoked && (
                        <span
                          data-testid={`contract-link-revoked-badge-${contract.id}`}
                          className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-red-700 dark:text-red-300 border border-destructive/20"
                        >
                          <Ban className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>{t('actions.linkRevoked')}</span>
                        </span>
                      )}
                    </div>

                    <h3
                      data-testid={`contract-title-${contract.id}`}
                      className="text-base font-semibold text-foreground [overflow-wrap:anywhere] min-w-0"
                    >
                      {contract.title}
                    </h3>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span
                        data-testid={`contract-issued-at-${contract.id}`}
                        className="inline-flex items-center gap-1"
                      >
                        <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {contract.sentAt
                            ? t('sentOn', { date: formatContractDate(contract.sentAt, locale) })
                            : t('createdAt', {
                                date: formatContractDate(contract.createdAt, locale),
                              })}
                        </span>
                      </span>

                      <span data-testid={`contract-status-date-${contract.id}`}>
                        {contract.status === 'signed' &&
                        (contract.studioSignedAt || contract.clientSignedAt)
                          ? t('signedOn', {
                              date: formatContractDate(
                                contract.studioSignedAt ?? contract.clientSignedAt,
                                locale,
                              ),
                            })
                          : contract.status === 'signed_by_client' && contract.clientSignedAt
                            ? t('clientSignedOn', {
                                date: formatContractDate(contract.clientSignedAt, locale),
                              })
                            : contract.validUntil
                              ? t('validUntil', {
                                  date: formatContractDate(contract.validUntil, locale),
                                })
                              : t('noExpiration')}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Quick Actions Footer */}
                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/60">
                  {isDraft && (
                    <Link
                      href={`/${locale}/projects/${projectId}/contracts/${contract.id}`}
                      data-testid={`edit-draft-contract-btn-${contract.id}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[32px] min-w-[44px]"
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.editDraft')}</span>
                    </Link>
                  )}

                  {awaitingCountersign && (
                    <Link
                      href={`/${locale}/projects/${projectId}/contracts/${contract.id}`}
                      data-testid={`countersign-contract-btn-${contract.id}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[32px] min-w-[44px]"
                    >
                      <Stamp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.reviewCountersign')}</span>
                    </Link>
                  )}

                  {isLinkActive && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid={`contract-copy-link-btn-${contract.id}`}
                        onClick={viewController.handleCopyClick(contract)}
                        className="min-h-[44px] sm:min-h-[32px] min-w-[44px] text-xs gap-1.5"
                      >
                        {isCopied ? (
                          <>
                            <Check
                              className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                            <span
                              data-testid="contract-link-copied-feedback"
                              className="text-emerald-700 dark:text-emerald-400 font-semibold"
                            >
                              {t('actions.linkCopied')}
                            </span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{t('actions.copySigningLink')}</span>
                          </>
                        )}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid={`contract-send-reminder-btn-${contract.id}`}
                        disabled={isReminding}
                        onClick={viewController.handleReminderClick(contract)}
                        className="min-h-[44px] sm:min-h-[32px] min-w-[44px] text-xs gap-1.5"
                      >
                        {isReminding ? (
                          <>
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                              aria-hidden="true"
                            />
                            <span>{t('actions.sendingReminder')}</span>
                          </>
                        ) : (
                          <>
                            <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{t('actions.sendReminder')}</span>
                          </>
                        )}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid={`contract-revoke-link-btn-${contract.id}`}
                        onClick={viewController.handleRevokeClick(contract)}
                        className="min-h-[44px] sm:min-h-[32px] min-w-[44px] text-xs gap-1.5 text-red-600 dark:text-red-400 hover:bg-red-500/10 hover:text-red-700 dark:hover:text-red-300"
                      >
                        <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('actions.revokeLink')}</span>
                      </Button>
                    </>
                  )}

                  {isLinkRevoked && (
                    <Link
                      href={`/${locale}/projects/${projectId}/contracts/${contract.id}`}
                      data-testid={`view-contract-btn-${contract.id}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[32px] min-w-[44px]"
                    >
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.viewContract')}</span>
                    </Link>
                  )}

                  {canDownloadPdf && (
                    <a
                      href={`/api/contracts/${contract.id}/pdf`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid={`contract-download-pdf-btn-${contract.id}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[32px] min-w-[44px]"
                    >
                      <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.downloadSealedPdf')}</span>
                    </a>
                  )}

                  {canVoid && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`contract-void-btn-${contract.id}`}
                      onClick={viewController.handleVoidClick(contract)}
                      className="min-h-[44px] sm:min-h-[32px] min-w-[44px] text-xs gap-1.5 text-red-600 dark:text-red-400 hover:bg-red-500/10 hover:text-red-700 dark:hover:text-red-300"
                    >
                      <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('actions.voidContract')}</span>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Revoke Signing Link Confirmation Dialog */}
      <RevokeContractDialog
        contract={revokingContract}
        isOpen={Boolean(revokingContract)}
        isRevoking={isRevoking}
        revokeError={revokeError}
        triggerRef={revokeTriggerRef}
        onClose={handleCloseRevoke}
        onConfirm={handleConfirmRevoke}
      />

      {/* Void Contract Confirmation Dialog */}
      <VoidContractDialog
        contract={voidingContract}
        isOpen={Boolean(voidingContract)}
        isVoiding={isVoiding}
        voidReason={voidReason}
        voidError={voidError}
        triggerRef={voidTriggerRef}
        onReasonChange={setVoidReason}
        onClose={handleCloseVoid}
        onConfirm={handleConfirmVoid}
      />
    </section>
  );
}
