import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { ContractStatus } from '@/server/db/schema/contracts';
import type { ProjectDetailContract } from '@/server/projects/service';
import {
  getContractSigningLinkAction,
  sendContractReminderAction,
  revokeContractTokenAction,
  voidContractAction,
} from '@/server/contracts/actions';

/**
 * Returns semantic Tailwind color classes for contract status badges (AC-1).
 */
export function getContractStatusBadgeClasses(status: ContractStatus): string {
  switch (status) {
    case 'signed':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20';
    case 'signed_by_client':
      return 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/20';
    case 'sent':
      return 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20';
    case 'declined':
    case 'voided':
      return 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/20';
    case 'superseded':
      return 'bg-muted text-muted-foreground border-border';
    case 'draft':
    default:
      return 'bg-secondary text-secondary-foreground border-border';
  }
}

/**
 * Formats a contract date using Intl.DateTimeFormat (AC-1, AC-6).
 */
export function formatContractDate(date: Date | string | null | undefined, locale: string): string {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

/**
 * Determines whether a sent contract's public signing link is active (AC-2).
 */
export function isContractLinkActive(contract: ProjectDetailContract): boolean {
  return contract.status === 'sent' && !contract.tokenRevokedAt;
}

/**
 * Determines whether a sent contract's signing link has been revoked (AC-1).
 */
export function isContractLinkRevoked(contract: ProjectDetailContract): boolean {
  return contract.status === 'sent' && Boolean(contract.tokenRevokedAt);
}

/**
 * Determines whether a contract is an editable draft (AC-1).
 */
export function isDraftContract(contract: ProjectDetailContract): boolean {
  return contract.status === 'draft';
}

/**
 * Determines whether a contract is awaiting studio countersignature (AC-1).
 */
export function isAwaitingCountersignContract(contract: ProjectDetailContract): boolean {
  return contract.status === 'signed_by_client';
}

/**
 * Determines whether a contract can be voided (unexecuted statuses only).
 */
export function isVoidableContract(contract: ProjectDetailContract): boolean {
  return (
    contract.status === 'draft' ||
    contract.status === 'sent' ||
    contract.status === 'signed_by_client'
  );
}

/**
 * Determines whether a contract has an executed sealed PDF ready for download (AC-3).
 */
export function isSignedPdfDownloadable(contract: ProjectDetailContract): boolean {
  return contract.status === 'signed' && contract.pdfAvailable;
}

/**
 * Resolves a full public URL from a pathname token (e.g. /c/[token]) and origin (AC-2).
 */
export function resolveContractPublicUrl(
  publicUrl: string | null | undefined,
  origin?: string,
): string {
  if (!publicUrl) return '';
  if (publicUrl.startsWith('/') && origin) {
    const cleanOrigin = origin.endsWith('/') ? origin.slice(0, -1) : origin;
    return `${cleanOrigin}${publicUrl}`;
  }
  return publicUrl;
}

/**
 * Safely copies text to the clipboard, handling headless or denied-permission contexts.
 */
export async function copyContractTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const clipboard = (navigator as unknown as { clipboard?: Clipboard }).clipboard;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Resolves and copies a sent contract's signing URL (/c/[token]) to the clipboard (AC-2).
 */
export async function executeCopyContractSigningLink(
  contract: ProjectDetailContract,
  origin: string,
  fetchLinkAction?: (input: { contractId: string }) => Promise<{
    success: boolean;
    data?: { tokenUrl: string };
    error?: string;
  }>,
  fallbackError = 'Signing link is not available to copy.',
): Promise<{ success: true; url: string } | { success: false; error: string }> {
  let urlToCopy = contract.publicUrl;

  if (!urlToCopy && fetchLinkAction) {
    const res = await fetchLinkAction({ contractId: contract.id });
    if (res.success && res.data?.tokenUrl) {
      urlToCopy = res.data.tokenUrl;
    } else {
      return { success: false, error: res.error ?? fallbackError };
    }
  }

  if (!urlToCopy) {
    return { success: false, error: fallbackError };
  }

  const fullUrl = resolveContractPublicUrl(urlToCopy, origin);
  await copyContractTextToClipboard(fullUrl);
  return { success: true, url: fullUrl };
}

/**
 * Sends a signing reminder for a sent contract and updates local state (AC-1).
 */
export async function executeSendContractReminder(
  contractId: string,
  currentContracts: ProjectDetailContract[],
  reminderAction: (input: { contractId: string }) => Promise<{
    success: boolean;
    code?: string;
    data?: { contractId: string; remindedAt: Date; reminderCount: number };
    error?: string;
  }>,
  messages: {
    rateLimited: string;
    fallbackError: string;
  },
): Promise<{
  success: boolean;
  error?: string;
  updatedContracts?: ProjectDetailContract[];
}> {
  const res = await reminderAction({ contractId });
  if (!res.success || !res.data) {
    const errorMsg =
      res.code === 'RATE_LIMITED' ? messages.rateLimited : (res.error ?? messages.fallbackError);
    return { success: false, error: errorMsg };
  }

  const { remindedAt, reminderCount } = res.data;
  const updatedContracts = currentContracts.map((c) =>
    c.id === contractId
      ? {
          ...c,
          remindedAt,
          reminderCount,
        }
      : c,
  );

  return { success: true, updatedContracts };
}

/**
 * Revokes an active contract signing link and updates local state (AC-1).
 */
export async function executeRevokeContractLink(
  contractId: string,
  currentContracts: ProjectDetailContract[],
  revokeAction: (input: { contractId: string }) => Promise<{
    success: boolean;
    data?: { contractId: string; newToken: string };
    error?: string;
  }>,
  fallbackErrorMessage = 'Failed to revoke signing link.',
): Promise<{
  success: boolean;
  error?: string;
  updatedContracts?: ProjectDetailContract[];
}> {
  const res = await revokeAction({ contractId });
  if (!res.success || !res.data) {
    return { success: false, error: res.error ?? fallbackErrorMessage };
  }

  const revokedAt = new Date();
  const updatedContracts = currentContracts.map((c) =>
    c.id === contractId
      ? {
          ...c,
          tokenRevokedAt: revokedAt,
          publicUrl: null,
        }
      : c,
  );

  return { success: true, updatedContracts };
}

/**
 * Voids an unexecuted contract and updates local state (AC-1).
 */
export async function executeVoidContract(
  contractId: string,
  reason: string,
  currentContracts: ProjectDetailContract[],
  voidAction: (input: { contractId: string; reason?: string | null }) => Promise<{
    success: boolean;
    data?: { id: string };
    error?: string;
  }>,
  fallbackErrorMessage = 'Failed to void contract.',
): Promise<{
  success: boolean;
  error?: string;
  updatedContracts?: ProjectDetailContract[];
}> {
  const trimmedReason = reason.trim();
  const res = await voidAction({
    contractId,
    reason: trimmedReason.length > 0 ? trimmedReason : null,
  });
  if (!res.success || !res.data) {
    return { success: false, error: res.error ?? fallbackErrorMessage };
  }

  const now = new Date();
  const updatedContracts = currentContracts.map((c) =>
    c.id === contractId
      ? {
          ...c,
          status: 'voided' as const,
          tokenRevokedAt: c.tokenRevokedAt ?? now,
          publicUrl: null,
          updatedAt: now,
        }
      : c,
  );

  return { success: true, updatedContracts };
}

/**
 * Event-handler controller for confirmation dialogs with WCAG 2.4.3 focus restoration.
 */
export function createConfirmDialogController(
  onClose: () => void,
  onConfirm: () => void | Promise<void>,
  triggerRef?: React.RefObject<HTMLElement | null>,
) {
  return {
    handleOpenChange: (open: boolean) => {
      if (!open) onClose();
    },
    handleCloseAutoFocus: (e: { preventDefault: () => void }) => {
      e.preventDefault();
      triggerRef?.current?.focus();
    },
    handleConfirmClick: () => {
      void onConfirm();
    },
    handleCancelClick: () => {
      onClose();
    },
  };
}

/**
 * Event-handler controller for VoidContractDialog including optional reason input.
 */
export function createVoidDialogController(
  onClose: () => void,
  onConfirm: () => void | Promise<void>,
  onReasonChange: (value: string) => void,
  triggerRef?: React.RefObject<HTMLElement | null>,
) {
  return {
    ...createConfirmDialogController(onClose, onConfirm, triggerRef),
    handleReasonChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      onReasonChange(e.target.value);
    },
  };
}

export interface ContractsSectionMessages {
  copyError: string;
  reminderSent: string;
  reminderRateLimited: string;
  reminderError: string;
  revokeError: string;
  voidError: string;
}

export interface UseContractsSectionControllerParams {
  contracts: ProjectDetailContract[];
  setContracts: React.Dispatch<React.SetStateAction<ProjectDetailContract[]>>;
  onContractsChange?: (contracts: ProjectDetailContract[]) => void;
  messages: ContractsSectionMessages;
  onRefresh?: () => void;
}

export interface ContractsSectionController {
  copiedContractId: string | null;
  remindingContractId: string | null;
  revokingContract: ProjectDetailContract | null;
  isRevoking: boolean;
  revokeError: string | null;
  voidingContract: ProjectDetailContract | null;
  voidReason: string;
  setVoidReason: React.Dispatch<React.SetStateAction<string>>;
  isVoiding: boolean;
  voidError: string | null;
  actionSuccess: string | null;
  actionError: string | null;
  revokeTriggerRef: React.RefObject<HTMLButtonElement | null>;
  voidTriggerRef: React.RefObject<HTMLButtonElement | null>;
  viewController: {
    handleCopyClick: (contract: ProjectDetailContract) => () => void;
    handleReminderClick: (contract: ProjectDetailContract) => () => void;
    handleRevokeClick: (
      contract: ProjectDetailContract,
    ) => (e: React.MouseEvent<HTMLButtonElement>) => void;
    handleVoidClick: (
      contract: ProjectDetailContract,
    ) => (e: React.MouseEvent<HTMLButtonElement>) => void;
  };
  handleCopyLink: (contract: ProjectDetailContract) => Promise<void>;
  handleSendReminder: (contract: ProjectDetailContract) => Promise<void>;
  handleCloseRevoke: () => void;
  handleConfirmRevoke: (targetContract?: ProjectDetailContract | null) => Promise<void>;
  handleCloseVoid: () => void;
  handleConfirmVoid: (targetContract?: ProjectDetailContract | null) => Promise<void>;
}

/**
 * Stateful controller hook extracted from ContractsSection so JSX stays thin and testable.
 */
export function useContractsSectionController({
  contracts,
  setContracts,
  onContractsChange,
  messages,
  onRefresh,
}: UseContractsSectionControllerParams): ContractsSectionController {
  const router = useRouter();
  const refreshPage =
    onRefresh ??
    (() => {
      router.refresh();
    });
  const [copiedContractId, setCopiedContractId] = React.useState<string | null>(null);
  const [remindingContractId, setRemindingContractId] = React.useState<string | null>(null);
  const [revokingContract, setRevokingContract] = React.useState<ProjectDetailContract | null>(
    null,
  );
  const [isRevoking, setIsRevoking] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState<string | null>(null);

  const [voidingContract, setVoidingContract] = React.useState<ProjectDetailContract | null>(null);
  const [voidReason, setVoidReason] = React.useState('');
  const [isVoiding, setIsVoiding] = React.useState(false);
  const [voidError, setVoidError] = React.useState<string | null>(null);

  const [actionSuccess, setActionSuccess] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const revokeTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const voidTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  const handleCopyLink = async (contract: ProjectDetailContract) => {
    setActionError(null);
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const res = await executeCopyContractSigningLink(
      contract,
      origin,
      getContractSigningLinkAction,
      messages.copyError,
    );
    if (!res.success) {
      setActionError(res.error);
      return;
    }

    setCopiedContractId(contract.id);
    setTimeout(() => {
      setCopiedContractId((current) => (current === contract.id ? null : current));
    }, 2500);
  };

  const handleSendReminder = async (contract: ProjectDetailContract) => {
    setRemindingContractId(contract.id);
    setActionError(null);
    setActionSuccess(null);

    const result = await executeSendContractReminder(
      contract.id,
      contracts,
      sendContractReminderAction,
      {
        rateLimited: messages.reminderRateLimited,
        fallbackError: messages.reminderError,
      },
    );

    setRemindingContractId(null);

    if (!result.success || !result.updatedContracts) {
      setActionError(result.error ?? messages.reminderError);
      return;
    }

    setContracts(result.updatedContracts);
    onContractsChange?.(result.updatedContracts);
    setActionSuccess(messages.reminderSent);
    refreshPage();
  };

  const handleOpenRevoke = (
    contract: ProjectDetailContract,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    revokeTriggerRef.current = e.currentTarget;
    setRevokingContract(contract);
    setRevokeError(null);
  };

  const handleCloseRevoke = () => {
    setRevokingContract(null);
    setRevokeError(null);
  };

  const handleConfirmRevoke = async (targetContract?: ProjectDetailContract | null) => {
    const target = targetContract ?? revokingContract;
    if (!target) return;

    setIsRevoking(true);
    setRevokeError(null);

    const result = await executeRevokeContractLink(
      target.id,
      contracts,
      revokeContractTokenAction,
      messages.revokeError,
    );

    setIsRevoking(false);

    if (!result.success || !result.updatedContracts) {
      setRevokeError(result.error ?? messages.revokeError);
      return;
    }

    setContracts(result.updatedContracts);
    onContractsChange?.(result.updatedContracts);
    setRevokingContract(null);
    refreshPage();
  };

  const handleOpenVoid = (
    contract: ProjectDetailContract,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    voidTriggerRef.current = e.currentTarget;
    setVoidingContract(contract);
    setVoidReason('');
    setVoidError(null);
  };

  const handleCloseVoid = () => {
    setVoidingContract(null);
    setVoidReason('');
    setVoidError(null);
  };

  const handleConfirmVoid = async (targetContract?: ProjectDetailContract | null) => {
    const target = targetContract ?? voidingContract;
    if (!target) return;

    setIsVoiding(true);
    setVoidError(null);

    const result = await executeVoidContract(
      target.id,
      voidReason,
      contracts,
      voidContractAction,
      messages.voidError,
    );

    setIsVoiding(false);

    if (!result.success || !result.updatedContracts) {
      setVoidError(result.error ?? messages.voidError);
      return;
    }

    setContracts(result.updatedContracts);
    onContractsChange?.(result.updatedContracts);
    setVoidingContract(null);
    setVoidReason('');
    refreshPage();
  };

  const viewController = {
    handleCopyClick: (contract: ProjectDetailContract) => () => {
      void handleCopyLink(contract);
    },
    handleReminderClick: (contract: ProjectDetailContract) => () => {
      void handleSendReminder(contract);
    },
    handleRevokeClick:
      (contract: ProjectDetailContract) => (e: React.MouseEvent<HTMLButtonElement>) => {
        handleOpenRevoke(contract, e);
      },
    handleVoidClick:
      (contract: ProjectDetailContract) => (e: React.MouseEvent<HTMLButtonElement>) => {
        handleOpenVoid(contract, e);
      },
  };

  return {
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
    handleCopyLink,
    handleSendReminder,
    handleCloseRevoke,
    handleConfirmRevoke,
    handleCloseVoid,
    handleConfirmVoid,
  };
}
