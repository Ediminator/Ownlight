import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Mock server-only
vi.mock('server-only', () => ({}));

// Mock next/navigation
const mockRouterRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: mockRouterRefresh,
  }),
  usePathname: () => '/en/projects/01920000-0000-7000-8000-000000000071',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/server/contracts/actions', () => ({
  getContractSigningLinkAction: vi.fn(),
  sendContractReminderAction: vi.fn(),
  revokeContractTokenAction: vi.fn(),
  voidContractAction: vi.fn(),
}));

// Mock translations with STRICT missing key check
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

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => {
    return (key: string, values?: Record<string, unknown>) => {
      const messages = currentLocale === 'de' ? deMessages : enMessages;
      const fullPath = namespace ? `${namespace}.${key}` : key;
      const raw = getNestedValue(messages, fullPath);
      if (typeof raw !== 'string') {
        throw new Error(`Missing translation key: "${fullPath}" for locale "${currentLocale}"`);
      }
      let text = raw;
      if (values) {
        for (const [vKey, vVal] of Object.entries(values)) {
          text = text.replaceAll(`{${vKey}}`, String(vVal));
        }
      }
      return text;
    };
  },
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="dialog-root">{children}</div> : null,
  DialogContent: ({
    children,
    closeAriaLabel,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & { closeAriaLabel?: string }) => (
    <div data-close-aria-label={closeAriaLabel} {...props}>
      {children}
    </div>
  ),
  DialogHeader: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  DialogTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2 {...props}>{children}</h2>
  ),
  DialogDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p {...props}>{children}</p>
  ),
  DialogFooter: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

import { ContractsSection } from '@/components/projects/contracts-section';
import { RevokeContractDialog } from '@/components/projects/revoke-contract-dialog';
import { VoidContractDialog } from '@/components/projects/void-contract-dialog';
import { ProjectDetailView } from '@/components/projects/project-detail-view';
import {
  getContractStatusBadgeClasses,
  formatContractDate,
  isContractLinkActive,
  isContractLinkRevoked,
  isDraftContract,
  isAwaitingCountersignContract,
  isVoidableContract,
  isSignedPdfDownloadable,
  resolveContractPublicUrl,
  copyContractTextToClipboard,
  executeCopyContractSigningLink,
  executeSendContractReminder,
  executeRevokeContractLink,
  executeVoidContract,
  createConfirmDialogController,
  createVoidDialogController,
  useContractsSectionController,
  type ContractsSectionController,
} from '@/components/projects/contracts-section-helpers';
import {
  getContractSigningLinkAction,
  sendContractReminderAction,
  revokeContractTokenAction,
  voidContractAction,
} from '@/server/contracts/actions';
import type { ProjectDetailContract, ProjectDetailData } from '@/server/projects/service';

const PROJECT_ID = '01920000-0000-7000-8000-000000000071';
const CLIENT_ID = '01920000-0000-7000-8000-000000000081';

const dummyContractDraft: ProjectDetailContract = {
  id: '01920000-0000-7000-8000-000000000301',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  contractNumber: 'CTR-2026-0001',
  title: 'Wedding Photography Agreement (Draft)',
  locale: 'en',
  status: 'draft',
  validUntil: new Date('2027-07-01T00:00:00Z'),
  sentAt: null,
  remindedAt: null,
  reminderCount: 0,
  clientSignedAt: null,
  clientSignerName: null,
  studioSignedAt: null,
  tokenRevokedAt: null,
  publicUrl: null,
  pdfAvailable: false,
  createdAt: new Date('2027-01-01T12:00:00Z'),
  updatedAt: new Date('2027-01-01T12:00:00Z'),
};

const dummyContractSent: ProjectDetailContract = {
  id: '01920000-0000-7000-8000-000000000302',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  contractNumber: 'CTR-2026-0002',
  title: 'Wedding Coverage & Licensing Agreement (Sent)',
  locale: 'de',
  status: 'sent',
  validUntil: new Date('2027-07-15T00:00:00Z'),
  sentAt: new Date('2027-01-02T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  clientSignedAt: null,
  clientSignerName: null,
  studioSignedAt: null,
  tokenRevokedAt: null,
  publicUrl: '/c/demo-contract-token-32bytes',
  pdfAvailable: false,
  createdAt: new Date('2027-01-02T10:00:00Z'),
  updatedAt: new Date('2027-01-02T10:00:00Z'),
};

const dummyContractAwaitingCountersign: ProjectDetailContract = {
  id: '01920000-0000-7000-8000-000000000303',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  contractNumber: 'CTR-2026-0003',
  title: 'Portrait Session Contract (Awaiting Countersignature)',
  locale: 'en',
  status: 'signed_by_client',
  validUntil: new Date('2027-07-20T00:00:00Z'),
  sentAt: new Date('2027-01-03T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  clientSignedAt: new Date('2027-01-04T15:00:00Z'),
  clientSignerName: 'Emma Watson',
  studioSignedAt: null,
  tokenRevokedAt: null,
  publicUrl: null,
  pdfAvailable: false,
  createdAt: new Date('2027-01-03T10:00:00Z'),
  updatedAt: new Date('2027-01-04T15:00:00Z'),
};

const dummyContractSigned: ProjectDetailContract = {
  id: '01920000-0000-7000-8000-000000000304',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  contractNumber: 'CTR-2026-0004',
  title: 'Full Day Wedding Agreement (Signed)',
  locale: 'en',
  status: 'signed',
  validUntil: new Date('2027-07-25T00:00:00Z'),
  sentAt: new Date('2027-01-05T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  clientSignedAt: new Date('2027-01-06T12:00:00Z'),
  clientSignerName: 'Emma Watson',
  studioSignedAt: new Date('2027-01-06T12:05:00Z'),
  tokenRevokedAt: null,
  publicUrl: null,
  pdfAvailable: true,
  createdAt: new Date('2027-01-05T10:00:00Z'),
  updatedAt: new Date('2027-01-06T12:05:00Z'),
};

const dummyContractRevoked: ProjectDetailContract = {
  ...dummyContractSent,
  id: '01920000-0000-7000-8000-000000000305',
  contractNumber: 'CTR-2026-0005',
  title: 'Revoked Link Contract',
  tokenRevokedAt: new Date('2027-01-07T09:00:00Z'),
  publicUrl: null,
};

const dummyContractVoided: ProjectDetailContract = {
  ...dummyContractDraft,
  id: '01920000-0000-7000-8000-000000000306',
  contractNumber: 'CTR-2026-0006',
  title: 'Voided Contract',
  status: 'voided',
  validUntil: null,
  tokenRevokedAt: new Date('2027-01-08T09:00:00Z'),
};

const mockProjectDetailData: ProjectDetailData = {
  project: {
    id: PROJECT_ID,
    clientId: CLIENT_ID,
    leadId: null,
    stageId: 'stage-1',
    title: 'Emma & Liam Wedding',
    projectTypeKey: 'wedding',
    primaryShootStartsAt: null,
    primaryShootTimezone: 'Europe/Berlin',
    priceMinor: 305000,
    currency: 'EUR',
    notes: null,
    createdAt: new Date('2027-01-01T00:00:00Z'),
    updatedAt: new Date('2027-01-01T00:00:00Z'),
    lastActivityAt: new Date('2027-01-01T00:00:00Z'),
  },
  client: {
    id: CLIENT_ID,
    displayName: 'Emma Watson',
    email: 'emma@example.com',
    phone: null,
  },
  stages: [
    {
      id: 'stage-1',
      key: 'inquiry',
      name: 'Inquiry',
      category: 'inquiry',
      position: 1,
      color: 'blue',
      isSystem: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'stage-2',
      key: 'booked',
      name: 'Booked',
      category: 'booked',
      position: 2,
      color: 'emerald',
      isSystem: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
  currentStage: {
    id: 'stage-1',
    key: 'inquiry',
    name: 'Inquiry',
    category: 'inquiry',
    position: 1,
    color: 'blue',
    isSystem: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  shoots: [],
  locations: [],
  timelineItems: [],
  participants: [],
  tasks: [],
  clientContacts: [],
  proposals: [],
  contracts: [dummyContractDraft, dummyContractSent, dummyContractSigned],
};

describe('TASK-0071: Project Detail Contracts Section & Helpers', () => {
  beforeEach(() => {
    currentLocale = 'en';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('Contracts Section Pure Helpers', () => {
    it('AC-1: returns semantic status badge classes for all 7 contract statuses', () => {
      expect(getContractStatusBadgeClasses('signed')).toContain('text-emerald-700');
      expect(getContractStatusBadgeClasses('signed_by_client')).toContain('text-amber-800');
      expect(getContractStatusBadgeClasses('sent')).toContain('text-blue-700');
      expect(getContractStatusBadgeClasses('declined')).toContain('text-red-700');
      expect(getContractStatusBadgeClasses('voided')).toContain('text-red-700');
      expect(getContractStatusBadgeClasses('superseded')).toContain('bg-muted');
      expect(getContractStatusBadgeClasses('draft')).toContain('bg-secondary');
    });

    it('AC-1: formatContractDate formats valid dates and handles empty/invalid inputs', () => {
      const formatted = formatContractDate(new Date('2027-06-12T12:00:00Z'), 'en');
      expect(formatted).toContain('2027');
      expect(formatted).toContain('Jun');

      expect(formatContractDate('2027-06-12T12:00:00Z', 'de')).toContain('2027');
      expect(formatContractDate(null, 'en')).toBe('');
      expect(formatContractDate(undefined, 'en')).toBe('');
      expect(formatContractDate('not-a-date', 'en')).toBe('');
    });

    it('AC-1, AC-2, AC-3: status predicate helpers accurately classify contract actions', () => {
      expect(isDraftContract(dummyContractDraft)).toBe(true);
      expect(isDraftContract(dummyContractSent)).toBe(false);

      expect(isContractLinkActive(dummyContractSent)).toBe(true);
      expect(isContractLinkActive(dummyContractRevoked)).toBe(false);
      expect(isContractLinkActive(dummyContractDraft)).toBe(false);

      expect(isContractLinkRevoked(dummyContractRevoked)).toBe(true);
      expect(isContractLinkRevoked(dummyContractSent)).toBe(false);
      expect(isContractLinkRevoked(dummyContractVoided)).toBe(false);

      expect(isAwaitingCountersignContract(dummyContractAwaitingCountersign)).toBe(true);
      expect(isAwaitingCountersignContract(dummyContractSigned)).toBe(false);

      expect(isVoidableContract(dummyContractDraft)).toBe(true);
      expect(isVoidableContract(dummyContractSent)).toBe(true);
      expect(isVoidableContract(dummyContractAwaitingCountersign)).toBe(true);
      expect(isVoidableContract(dummyContractSigned)).toBe(false);
      expect(isVoidableContract(dummyContractVoided)).toBe(false);

      expect(isSignedPdfDownloadable(dummyContractSigned)).toBe(true);
      expect(isSignedPdfDownloadable({ ...dummyContractSigned, pdfAvailable: false })).toBe(false);
      expect(isSignedPdfDownloadable(dummyContractSent)).toBe(false);
    });

    it('AC-2: resolveContractPublicUrl and copyContractTextToClipboard handle origins and permissions', async () => {
      expect(resolveContractPublicUrl('/c/abc123', 'https://studio.example.com')).toBe(
        'https://studio.example.com/c/abc123',
      );
      expect(resolveContractPublicUrl('/c/abc123', 'https://studio.example.com/')).toBe(
        'https://studio.example.com/c/abc123',
      );
      expect(
        resolveContractPublicUrl('https://other.example.com/c/abc', 'https://studio.example.com'),
      ).toBe('https://other.example.com/c/abc');
      expect(resolveContractPublicUrl(null)).toBe('');

      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('window', {});
      vi.stubGlobal('navigator', { clipboard: { writeText } });

      expect(await copyContractTextToClipboard('https://example.com/c/123')).toBe(true);
      expect(writeText).toHaveBeenCalledWith('https://example.com/c/123');

      writeText.mockRejectedValueOnce(new Error('Denied'));
      expect(await copyContractTextToClipboard('https://example.com/c/123')).toBe(false);

      vi.stubGlobal('navigator', {});
      expect(await copyContractTextToClipboard('https://example.com/c/123')).toBe(false);
    });

    it('AC-2: executeCopyContractSigningLink resolves directly or via getContractSigningLinkAction without storing plaintext tokens in contracts table', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('window', {});
      vi.stubGlobal('navigator', { clipboard: { writeText } });

      const direct = await executeCopyContractSigningLink(
        dummyContractSent,
        'https://studio.example.com',
      );
      expect(direct).toEqual({
        success: true,
        url: 'https://studio.example.com/c/demo-contract-token-32bytes',
      });

      const contractWithoutUrl: ProjectDetailContract = { ...dummyContractSent, publicUrl: null };
      const fetchAction = vi.fn().mockResolvedValue({
        success: true,
        data: {
          contractId: dummyContractSent.id,
          token: 'decrypted-token',
          tokenUrl: '/c/decrypted-token',
        },
      });
      const fetched = await executeCopyContractSigningLink(
        contractWithoutUrl,
        'https://studio.example.com',
        fetchAction,
      );
      expect(fetched).toEqual({
        success: true,
        url: 'https://studio.example.com/c/decrypted-token',
      });
      expect(fetchAction).toHaveBeenCalledWith({ contractId: dummyContractSent.id });

      fetchAction.mockResolvedValueOnce({
        success: false,
        code: 'NOT_FOUND',
        error: 'Unavailable',
      });
      const failed = await executeCopyContractSigningLink(
        contractWithoutUrl,
        'https://studio.example.com',
        fetchAction,
      );
      expect(failed).toEqual({ success: false, error: 'Unavailable' });

      const missingFallback = await executeCopyContractSigningLink(
        contractWithoutUrl,
        'https://studio.example.com',
      );
      expect(missingFallback.success).toBe(false);
    });

    it('AC-1: executeSendContractReminder handles success, 24h rate limit, and error cases', async () => {
      const mockReminderAction = vi.fn().mockResolvedValue({
        success: true,
        data: {
          contractId: dummyContractSent.id,
          remindedAt: new Date('2027-01-03T10:00:00Z'),
          reminderCount: 1,
        },
      });

      const okRes = await executeSendContractReminder(
        dummyContractSent.id,
        [dummyContractSent, dummyContractDraft],
        mockReminderAction,
        {
          rateLimited: 'Rate limited 24h',
          fallbackError: 'Reminder failed',
        },
      );
      expect(okRes.success).toBe(true);
      const updated = okRes.updatedContracts?.find((c) => c.id === dummyContractSent.id);
      expect(updated?.reminderCount).toBe(1);
      expect(updated?.remindedAt).toBeInstanceOf(Date);

      mockReminderAction.mockResolvedValueOnce({
        success: false,
        code: 'RATE_LIMITED',
        error: 'Cooldown',
      });
      const rateLimitRes = await executeSendContractReminder(
        dummyContractSent.id,
        [dummyContractSent],
        mockReminderAction,
        {
          rateLimited: 'Rate limited 24h',
          fallbackError: 'Reminder failed',
        },
      );
      expect(rateLimitRes).toEqual({ success: false, error: 'Rate limited 24h' });

      mockReminderAction.mockResolvedValueOnce({
        success: false,
        code: 'INTERNAL_ERROR',
      });
      const errRes = await executeSendContractReminder(
        dummyContractSent.id,
        [dummyContractSent],
        mockReminderAction,
        {
          rateLimited: 'Rate limited 24h',
          fallbackError: 'Reminder failed',
        },
      );
      expect(errRes).toEqual({ success: false, error: 'Reminder failed' });
    });

    it('AC-1: executeRevokeContractLink and executeVoidContract update contract state cleanly', async () => {
      const mockRevoke = vi.fn().mockResolvedValue({
        success: true,
        data: { contractId: dummyContractSent.id, newToken: 'rotated-tok' },
      });
      const revokeRes = await executeRevokeContractLink(
        dummyContractSent.id,
        [dummyContractSent],
        mockRevoke,
        'Revoke failed',
      );
      expect(revokeRes.success).toBe(true);
      expect(revokeRes.updatedContracts?.[0]?.tokenRevokedAt).toBeInstanceOf(Date);
      expect(revokeRes.updatedContracts?.[0]?.publicUrl).toBeNull();

      mockRevoke.mockResolvedValueOnce({ success: false, error: 'Forbidden' });
      const revokeFail = await executeRevokeContractLink(
        dummyContractSent.id,
        [dummyContractSent],
        mockRevoke,
        'Revoke failed',
      );
      expect(revokeFail).toEqual({ success: false, error: 'Forbidden' });

      const mockVoid = vi.fn().mockResolvedValue({
        success: true,
        data: { ...dummyContractSent, status: 'voided', tokenRevokedAt: new Date() },
      });
      const voidRes = await executeVoidContract(
        dummyContractSent.id,
        'Superseded by new shoot date',
        [dummyContractSent],
        mockVoid,
        'Void failed',
      );
      expect(mockVoid).toHaveBeenCalledWith({
        contractId: dummyContractSent.id,
        reason: 'Superseded by new shoot date',
      });
      expect(voidRes.success).toBe(true);
      expect(voidRes.updatedContracts?.[0]?.status).toBe('voided');

      mockVoid.mockResolvedValueOnce({ success: false });
      const voidFail = await executeVoidContract(
        dummyContractSent.id,
        '',
        [dummyContractSent],
        mockVoid,
        'Void failed',
      );
      expect(voidFail).toEqual({ success: false, error: 'Void failed' });
    });

    it('AC-7: dialog controllers restore focus to triggerRef and handle open/close/reason changes', () => {
      const onClose = vi.fn();
      const onConfirm = vi.fn();
      const mockFocus = vi.fn();
      const triggerRef = { current: { focus: mockFocus } as unknown as HTMLElement };

      const ctrl = createConfirmDialogController(onClose, onConfirm, triggerRef);
      ctrl.handleOpenChange(false);
      expect(onClose).toHaveBeenCalledTimes(1);
      ctrl.handleOpenChange(true);
      expect(onClose).toHaveBeenCalledTimes(1);

      const preventDefault = vi.fn();
      ctrl.handleCloseAutoFocus({ preventDefault });
      expect(preventDefault).toHaveBeenCalled();
      expect(mockFocus).toHaveBeenCalled();

      ctrl.handleConfirmClick();
      expect(onConfirm).toHaveBeenCalledTimes(1);
      ctrl.handleCancelClick();
      expect(onClose).toHaveBeenCalledTimes(2);

      const onReasonChange = vi.fn();
      const voidCtrl = createVoidDialogController(onClose, onConfirm, onReasonChange, triggerRef);
      voidCtrl.handleReasonChange({
        target: { value: 'Client rescheduled' },
      } as React.ChangeEvent<HTMLTextAreaElement>);
      expect(onReasonChange).toHaveBeenCalledWith('Client rescheduled');
    });

    it('AC-1, AC-2: useContractsSectionController coordinates copy, reminder, revoke, and void workflows', async () => {
      vi.useFakeTimers();
      vi.stubGlobal('window', { location: { origin: 'https://studio.example.com' } });
      vi.stubGlobal('navigator', {
        clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
      });

      let ctrl: ContractsSectionController | undefined;
      let stateList: ProjectDetailContract[] = [dummyContractSent];
      const setContracts = vi.fn((updater: React.SetStateAction<ProjectDetailContract[]>) => {
        stateList = typeof updater === 'function' ? updater(stateList) : updater;
      });
      const onContractsChange = vi.fn();

      function HookHost() {
        ctrl = useContractsSectionController({
          contracts: stateList,
          setContracts,
          onContractsChange,
          messages: {
            copyError: 'Copy failed',
            reminderSent: 'Reminder sent',
            reminderRateLimited: 'Rate limited',
            reminderError: 'Reminder error',
            revokeError: 'Revoke error',
            voidError: 'Void error',
          },
        });
        return null;
      }

      renderToStaticMarkup(<HookHost />);
      if (!ctrl) throw new Error('Controller not initialized');

      // Copy link success & failure + viewController
      vi.mocked(getContractSigningLinkAction).mockResolvedValueOnce({
        success: true,
        data: { contractId: dummyContractSent.id, token: 'tok', tokenUrl: '/c/tok' },
      });
      ctrl.viewController.handleCopyClick({ ...dummyContractSent, publicUrl: null })();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(3000);

      vi.mocked(getContractSigningLinkAction).mockResolvedValueOnce({
        success: false,
        code: 'NOT_FOUND',
        error: 'No link',
      });
      await ctrl.handleCopyLink({ ...dummyContractSent, publicUrl: null });

      // Send reminder success & failure + viewController
      vi.mocked(sendContractReminderAction).mockResolvedValueOnce({
        success: true,
        data: { contractId: dummyContractSent.id, remindedAt: new Date(), reminderCount: 1 },
      });
      ctrl.viewController.handleReminderClick(dummyContractSent)();
      await Promise.resolve();
      await Promise.resolve();
      expect(onContractsChange).toHaveBeenCalled();

      vi.mocked(sendContractReminderAction).mockResolvedValueOnce({
        success: false,
        code: 'RATE_LIMITED',
        error: 'Rate limited',
      });
      await ctrl.handleSendReminder(dummyContractSent);

      // Open/close/confirm revoke (early return, failure, success)
      await ctrl.handleConfirmRevoke();
      const btn = { focus: vi.fn() } as unknown as HTMLButtonElement;
      const ev = { currentTarget: btn } as unknown as React.MouseEvent<HTMLButtonElement>;
      ctrl.viewController.handleRevokeClick(dummyContractSent)(ev);
      expect(ctrl.revokeTriggerRef.current).toBe(btn);
      ctrl.handleCloseRevoke();
      vi.mocked(revokeContractTokenAction).mockResolvedValueOnce({
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'Revoke failed',
      });
      await ctrl.handleConfirmRevoke(dummyContractSent);
      vi.mocked(revokeContractTokenAction).mockResolvedValueOnce({
        success: true,
        data: { contractId: dummyContractSent.id, newToken: 'new-tok' },
      });
      await ctrl.handleConfirmRevoke(dummyContractSent);

      // Open/close/confirm void (early return, failure, success)
      await ctrl.handleConfirmVoid();
      ctrl.viewController.handleVoidClick(dummyContractSent)(ev);
      expect(ctrl.voidTriggerRef.current).toBe(btn);
      ctrl.handleCloseVoid();
      vi.mocked(voidContractAction).mockResolvedValueOnce({
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'Void failed',
      });
      await ctrl.handleConfirmVoid(dummyContractSent);
      vi.mocked(voidContractAction).mockResolvedValueOnce({
        success: true,
        data: { ...dummyContractSent, status: 'voided' } as never,
      });
      await ctrl.handleConfirmVoid(dummyContractSent);
      expect(mockRouterRefresh).toHaveBeenCalled();

      vi.useRealTimers();
    });
  });

  describe('ContractsSection & Dialogs Static Rendering', () => {
    it('AC-1: renders empty state when no contracts exist', () => {
      const html = renderToStaticMarkup(
        <ContractsSection projectId={PROJECT_ID} initialContracts={[]} locale="en" />,
      );

      expect(html).toContain('data-testid="project-contracts-section"');
      expect(html).toContain('data-testid="contracts-empty-state"');
      expect(html).toContain('data-testid="new-contract-btn"');
      expect(html).toContain('No contracts created for this project yet.');
    });

    it('AC-1, AC-2, AC-3: renders contracts with reference numbers, statuses, locales, dates, and action controls', () => {
      const html = renderToStaticMarkup(
        <ContractsSection
          projectId={PROJECT_ID}
          initialContracts={[
            dummyContractDraft,
            dummyContractSent,
            dummyContractAwaitingCountersign,
            dummyContractSigned,
            dummyContractRevoked,
            dummyContractVoided,
          ]}
          locale="en"
        />,
      );

      expect(html).toContain('data-testid="contracts-list"');
      expect(html).toContain('CTR-2026-0001');
      expect(html).toContain('CTR-2026-0002');
      expect(html).toContain('CTR-2026-0003');
      expect(html).toContain('CTR-2026-0004');
      expect(html).toContain('Draft');
      expect(html).toContain('Sent');
      expect(html).toContain('Awaiting Countersignature');
      expect(html).toContain('Signed');
      expect(html).toContain('Voided');
      expect(html).toContain('Link Revoked');

      // Action buttons
      expect(html).toContain(`data-testid="edit-draft-contract-btn-${dummyContractDraft.id}"`);
      expect(html).toContain(`data-testid="contract-copy-link-btn-${dummyContractSent.id}"`);
      expect(html).toContain(`data-testid="contract-send-reminder-btn-${dummyContractSent.id}"`);
      expect(html).toContain(`data-testid="contract-revoke-link-btn-${dummyContractSent.id}"`);
      expect(html).toContain(
        `data-testid="countersign-contract-btn-${dummyContractAwaitingCountersign.id}"`,
      );
      expect(html).toContain(`data-testid="contract-download-pdf-btn-${dummyContractSigned.id}"`);
      expect(html).toContain(`href="/api/contracts/${dummyContractSigned.id}/pdf"`);
      expect(html).toContain(`data-testid="contract-void-btn-${dummyContractDraft.id}"`);
      expect(html).not.toContain(`data-testid="contract-void-btn-${dummyContractSigned.id}"`);
      expect(html).not.toContain(`data-testid="contract-copy-link-btn-${dummyContractRevoked.id}"`);
    });

    it('AC-6: renders ContractsSection and both confirmation dialogs in German with glossary terms and zero missing keys', () => {
      currentLocale = 'de';

      const sectionHtml = renderToStaticMarkup(
        <ContractsSection
          projectId={PROJECT_ID}
          initialContracts={[
            dummyContractDraft,
            dummyContractSent,
            dummyContractAwaitingCountersign,
            dummyContractSigned,
            dummyContractRevoked,
            dummyContractVoided,
          ]}
          locale="de"
        />,
      );

      expect(sectionHtml).toContain('Verträge &amp; Vereinbarungen');
      expect(sectionHtml).toContain('Neuer Vertrag');
      expect(sectionHtml).toContain('Entwurf bearbeiten');
      expect(sectionHtml).toContain('Signatur-Link kopieren');
      expect(sectionHtml).toContain('Erinnerung senden');
      expect(sectionHtml).toContain('Link widerrufen');
      expect(sectionHtml).toContain('Versiegeltes PDF herunterladen');
      expect(sectionHtml).toContain('Vertrag stornieren');
      expect(sectionHtml).toContain('Kund:in');

      const revokeHtml = renderToStaticMarkup(
        <RevokeContractDialog
          contract={dummyContractSent}
          isOpen={true}
          isRevoking={true}
          revokeError="Fehler beim Widerruf"
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
      expect(revokeHtml).toContain('data-testid="revoke-contract-dialog"');
      expect(revokeHtml).toContain('Signatur-Link widerrufen');
      expect(revokeHtml).toContain('Kund:in');
      expect(revokeHtml).toContain('motion-reduce:animate-none');
      expect(revokeHtml).toContain('data-close-aria-label="Dialog schließen"');

      const voidHtml = renderToStaticMarkup(
        <VoidContractDialog
          contract={dummyContractSent}
          isOpen={true}
          isVoiding={true}
          voidReason=""
          voidError="Fehler beim Stornieren"
          onReasonChange={vi.fn()}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
      expect(voidHtml).toContain('data-testid="void-contract-dialog"');
      expect(voidHtml).toContain('Vertrag stornieren');
      expect(voidHtml).toContain('motion-reduce:animate-none');
      expect(voidHtml).toContain('data-close-aria-label="Dialog schließen"');
    });

    it('AC-7: renders semantic landmarks, ARIA attributes, and accessible feedback banners', () => {
      const controller = {
        copiedContractId: dummyContractSent.id,
        remindingContractId: dummyContractSent.id,
        revokingContract: null,
        isRevoking: false,
        revokeError: null,
        voidingContract: null,
        voidReason: '',
        setVoidReason: vi.fn(),
        isVoiding: false,
        voidError: null,
        actionSuccess: 'Signing reminder email queued for delivery.',
        actionError: 'Failed to copy signing link.',
        revokeTriggerRef: { current: null },
        voidTriggerRef: { current: null },
        viewController: {
          handleCopyClick: () => vi.fn(),
          handleReminderClick: () => vi.fn(),
          handleRevokeClick: () => vi.fn(),
          handleVoidClick: () => vi.fn(),
        },
        handleCloseRevoke: vi.fn(),
        handleConfirmRevoke: vi.fn(),
        handleCloseVoid: vi.fn(),
        handleConfirmVoid: vi.fn(),
      } as unknown as ContractsSectionController;

      const html = renderToStaticMarkup(
        <ContractsSection
          projectId={PROJECT_ID}
          initialContracts={[dummyContractSent]}
          locale="en"
          controllerOverride={controller}
        />,
      );

      expect(html).toContain('<section');
      expect(html).toContain('aria-labelledby="contracts-section-heading"');
      expect(html).toContain('data-testid="contract-link-copied-feedback"');
      expect(html).toContain('role="status"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('motion-reduce:animate-none');
    });

    it('AC-1, AC-6: ProjectDetailView renders Contracts tab with accurate badge count in EN and DE', () => {
      const enHtml = renderToStaticMarkup(
        <ProjectDetailView initialData={mockProjectDetailData} locale="en" />,
      );
      expect(enHtml).toContain('data-testid="tab-contracts"');
      expect(enHtml).toContain('aria-controls="panel-contracts"');
      expect(enHtml).toContain('Contracts');
      expect(enHtml).toContain('>3<');
      expect(enHtml).toContain('data-testid="project-contracts-section"');

      currentLocale = 'de';
      const deHtml = renderToStaticMarkup(
        <ProjectDetailView initialData={mockProjectDetailData} locale="de" />,
      );
      expect(deHtml).toContain('Verträge');
      expect(deHtml).toContain('data-testid="project-contracts-section"');
    });
  });
});
