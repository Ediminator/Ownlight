import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as React from 'react';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import type { AutomationRunListItem, EmailMessageListItem } from '@/server/automations/repo';
import type { SimulateAutomationRuleResult } from '@/server/automations/engine';
import {
  getAutomationLogStatusMeta,
  formatSkipOrSuppressionReason,
  formatSanitizedErrorClass,
  filterAutomationRuns,
  filterEmailMessages,
  countAutomationRunsByStatus,
  canCancelAutomationRun,
  canRetryAutomationRun,
  createAutomationDryRunController,
  createAutomationRunLogController,
  startInitialDryRunEffect,
  createAutomationsWorkspaceHandlers,
} from '@/components/automations/automation-log-helpers';

const mockT = (key: string, values?: Record<string, string | number | Date>): string => {
  if (!values) return key;
  const suffix = Object.entries(values)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',');
  return `${key}:${suffix}`;
};

const sampleRuns: AutomationRunListItem[] = [
  {
    id: 'run-1',
    automationId: 'auto-1',
    automationNameSnapshot: 'Booking confirmation',
    projectId: 'proj-1',
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: null,
    triggerType: 'stage_changed',
    triggerEntityId: null,
    status: 'scheduled',
    scheduledFor: new Date('2027-06-12T07:00:00.000Z'),
    chainId: 'chain-1',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: null,
    attempts: 0,
    executedAt: null,
    createdAt: new Date('2027-06-01T10:00:00.000Z'),
    updatedAt: new Date('2027-06-01T10:00:00.000Z'),
  },
  {
    id: 'run-2',
    automationId: 'auto-2',
    automationNameSnapshot: '3 days before shoot reminder',
    projectId: 'proj-2',
    projectTitle: 'Lucas Portrait Session',
    clientId: 'client-2',
    clientDisplayName: 'Lucas Meyer',
    shootId: 'shoot-2',
    triggerType: 'days_before_shoot',
    triggerEntityId: 'shoot-2',
    status: 'held',
    scheduledFor: new Date('2027-07-07T07:00:00.000Z'),
    chainId: 'chain-2',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: null,
    attempts: 0,
    executedAt: null,
    createdAt: new Date('2027-06-02T10:00:00.000Z'),
    updatedAt: new Date('2027-06-02T10:00:00.000Z'),
  },
  {
    id: 'run-3',
    automationId: 'auto-1',
    automationNameSnapshot: 'Seasonal Mini Check-In',
    projectId: 'proj-1',
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: null,
    triggerType: 'stage_changed',
    triggerEntityId: null,
    status: 'skipped',
    scheduledFor: new Date('2027-05-01T08:00:00.000Z'),
    chainId: 'chain-3',
    chainDepth: 0,
    actionsResult: [],
    skipReason: 'missing_marketing_consent',
    errorCode: null,
    attempts: 1,
    executedAt: new Date('2027-05-01T08:01:00.000Z'),
    createdAt: new Date('2027-05-01T08:00:00.000Z'),
    updatedAt: new Date('2027-05-01T08:01:00.000Z'),
  },
  {
    id: 'run-4',
    automationId: 'auto-3',
    automationNameSnapshot: 'Post-shoot thank-you',
    projectId: 'proj-2',
    projectTitle: 'Lucas Portrait Session',
    clientId: 'client-2',
    clientDisplayName: 'Lucas Meyer',
    shootId: 'shoot-2',
    triggerType: 'days_after_shoot',
    triggerEntityId: 'shoot-2',
    status: 'failed',
    scheduledFor: new Date('2027-05-10T08:00:00.000Z'),
    chainId: 'chain-4',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: 'SmtpConnectionError',
    attempts: 5,
    executedAt: new Date('2027-05-10T08:30:00.000Z'),
    createdAt: new Date('2027-05-10T08:00:00.000Z'),
    updatedAt: new Date('2027-05-10T08:30:00.000Z'),
  },
  {
    id: 'run-5',
    automationId: 'auto-2',
    automationNameSnapshot: 'Gallery delivery notification',
    projectId: 'proj-1',
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: null,
    triggerType: 'stage_changed',
    triggerEntityId: null,
    status: 'succeeded',
    scheduledFor: new Date('2027-05-11T08:00:00.000Z'),
    chainId: 'chain-5',
    chainDepth: 0,
    actionsResult: [{ index: 0, type: 'send_email', status: 'succeeded' }],
    skipReason: null,
    errorCode: null,
    attempts: 1,
    executedAt: new Date('2027-05-11T08:00:05.000Z'),
    createdAt: new Date('2027-05-11T08:00:00.000Z'),
    updatedAt: new Date('2027-05-11T08:00:05.000Z'),
  },
  {
    id: 'run-6',
    automationId: 'auto-3',
    automationNameSnapshot: 'Questionnaire follow-up',
    projectId: 'proj-2',
    projectTitle: 'Lucas Portrait Session',
    clientId: 'client-2',
    clientDisplayName: 'Lucas Meyer',
    shootId: null,
    triggerType: 'questionnaire_completed',
    triggerEntityId: null,
    status: 'cancelled',
    scheduledFor: new Date('2027-05-12T08:00:00.000Z'),
    chainId: 'chain-6',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: null,
    attempts: 0,
    executedAt: null,
    createdAt: new Date('2027-05-12T08:00:00.000Z'),
    updatedAt: new Date('2027-05-12T08:05:00.000Z'),
  },
];

const sampleMessages: EmailMessageListItem[] = [
  {
    id: 'msg-1',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    contactId: 'contact-1',
    projectId: 'proj-1',
    projectTitle: 'Emma & Liam Wedding',
    emailTemplateId: 'tpl-1',
    templateName: 'Booking Confirmation',
    templateVersion: 2,
    automationRunId: 'run-5',
    recipientRole: 'primary_contact',
    category: 'transactional',
    locale: 'en',
    subjectPreview: 'Booking confirmed: Emma & Liam Wedding',
    status: 'sent',
    suppressionReason: null,
    errorClass: null,
    sentAt: new Date('2027-05-11T08:00:05.000Z'),
    createdAt: new Date('2027-05-11T08:00:00.000Z'),
  },
  {
    id: 'msg-2',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    contactId: 'contact-1',
    projectId: 'proj-1',
    projectTitle: 'Emma & Liam Wedding',
    emailTemplateId: 'tpl-2',
    templateName: 'Seasonal Mini Check-In',
    templateVersion: 1,
    automationRunId: 'run-3',
    recipientRole: 'primary_contact',
    category: 'marketing',
    locale: 'de',
    subjectPreview: null,
    status: 'suppressed',
    suppressionReason: 'missing_marketing_consent',
    errorClass: null,
    sentAt: null,
    createdAt: new Date('2027-05-01T08:01:00.000Z'),
  },
  {
    id: 'msg-3',
    clientId: 'client-2',
    clientDisplayName: 'Lucas Meyer',
    contactId: 'contact-2',
    projectId: 'proj-2',
    projectTitle: 'Lucas Portrait Session',
    emailTemplateId: 'tpl-3',
    templateName: 'Post-Shoot Thank You',
    templateVersion: 1,
    automationRunId: 'run-4',
    recipientRole: 'primary_contact',
    category: 'transactional',
    locale: 'de',
    subjectPreview: 'Vielen Dank für das Shooting',
    status: 'failed',
    suppressionReason: null,
    errorClass: 'SmtpConnectionError',
    sentAt: null,
    createdAt: new Date('2027-05-10T08:30:00.000Z'),
  },
];

describe('TASK-0104: automation-log-helpers pure helpers & controllers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('AC-2: maps all automation run and email delivery statuses to accessible badge metadata', () => {
    const statuses = [
      'scheduled',
      'held',
      'pending',
      'processing',
      'succeeded',
      'skipped',
      'cancelled',
      'failed',
      'queued',
      'sent',
      'suppressed',
    ] as const;

    for (const status of statuses) {
      const meta = getAutomationLogStatusMeta(status);
      expect(meta.status).toBe(status);
      expect(meta.labelKey).toBe(`runLog.statuses.${status}`);
      expect(meta.className.length).toBeGreaterThan(0);
    }

    expect(canCancelAutomationRun('scheduled')).toBe(true);
    expect(canCancelAutomationRun('held')).toBe(true);
    expect(canCancelAutomationRun('pending')).toBe(true);
    expect(canCancelAutomationRun('succeeded')).toBe(false);
    expect(canCancelAutomationRun('failed')).toBe(false);

    expect(canRetryAutomationRun('failed')).toBe(true);
    expect(canRetryAutomationRun('scheduled')).toBe(false);
    expect(canRetryAutomationRun('succeeded')).toBe(false);
  });

  it('AC-2, AC-5: maps known skip/suppression reasons and sanitizes error classes without leaking stack traces', () => {
    expect(formatSkipOrSuppressionReason(null, mockT)).toBeNull();
    expect(formatSkipOrSuppressionReason('', mockT)).toBeNull();
    expect(formatSkipOrSuppressionReason('   ', mockT)).toBeNull();
    expect(formatSkipOrSuppressionReason('missing_marketing_consent', mockT)).toBe(
      'runLog.reasons.missing_marketing_consent',
    );
    expect(formatSkipOrSuppressionReason('loop_guard', mockT)).toBe('runLog.reasons.loop_guard');
    expect(formatSkipOrSuppressionReason('stale_window', mockT)).toBe(
      'runLog.reasons.stale_window',
    );
    expect(formatSkipOrSuppressionReason('some_unrecognized_reason', mockT)).toBe(
      'runLog.reasons.unknown',
    );

    expect(formatSanitizedErrorClass(null, mockT)).toBeNull();
    expect(formatSanitizedErrorClass('   ', mockT)).toBeNull();
    expect(formatSanitizedErrorClass('SmtpConnectionError', mockT)).toBe('SmtpConnectionError');
    // Raw stack traces or messages with spaces/PII must fall back to generic localized class
    expect(
      formatSanitizedErrorClass('Error: user@example.com failed\n at stack.ts:10', mockT),
    ).toBe('runLog.errors.genericClass');
  });

  it('AC-2: filters automation runs and email messages strictly in memory by status, rule, project, category, and search query', () => {
    const counts = countAutomationRunsByStatus(sampleRuns);
    expect(counts.all).toBe(6);
    expect(counts.scheduled).toBe(1);
    expect(counts.held).toBe(1);
    expect(counts.succeeded).toBe(1);
    expect(counts.skipped).toBe(1);
    expect(counts.failed).toBe(1);
    expect(counts.cancelled).toBe(1);

    expect(filterAutomationRuns(sampleRuns)).toHaveLength(6);
    expect(filterAutomationRuns(sampleRuns, { status: 'all' })).toHaveLength(6);
    expect(filterAutomationRuns(sampleRuns, { status: 'scheduled' }).map((r) => r.id)).toEqual([
      'run-1',
    ]);
    expect(filterAutomationRuns(sampleRuns, { status: 'held' }).map((r) => r.id)).toEqual([
      'run-2',
    ]);
    expect(filterAutomationRuns(sampleRuns, { ruleId: 'auto-1' }).map((r) => r.id)).toEqual([
      'run-1',
      'run-3',
    ]);
    expect(filterAutomationRuns(sampleRuns, { projectId: 'proj-2' }).map((r) => r.id)).toEqual([
      'run-2',
      'run-4',
      'run-6',
    ]);
    expect(
      filterAutomationRuns(sampleRuns, { searchQuery: 'missing_marketing_consent' }).map(
        (r) => r.id,
      ),
    ).toEqual(['run-3']);
    expect(filterAutomationRuns(sampleRuns, { searchQuery: 'Lucas' }).map((r) => r.id)).toEqual([
      'run-2',
      'run-4',
      'run-6',
    ]);
    expect(filterAutomationRuns(sampleRuns, { searchQuery: 'NoSuchMatchXYZ' })).toEqual([]);

    expect(filterEmailMessages(sampleMessages)).toHaveLength(3);
    expect(filterEmailMessages(sampleMessages, { status: 'suppressed' }).map((m) => m.id)).toEqual([
      'msg-2',
    ]);
    expect(filterEmailMessages(sampleMessages, { category: 'marketing' }).map((m) => m.id)).toEqual(
      ['msg-2'],
    );
    expect(filterEmailMessages(sampleMessages, { projectId: 'proj-2' }).map((m) => m.id)).toEqual([
      'msg-3',
    ]);
    expect(
      filterEmailMessages(sampleMessages, { automationRunId: 'run-5' }).map((m) => m.id),
    ).toEqual(['msg-1']);
    expect(
      filterEmailMessages(sampleMessages, { searchQuery: 'Booking confirmed' }).map((m) => m.id),
    ).toEqual(['msg-1']);
    expect(filterEmailMessages(sampleMessages, { searchQuery: 'NoSuchMessageXYZ' })).toEqual([]);
  });

  it('AC-1, AC-4: AutomationDryRunModal controller runs simulation, switches locales with keyboard arrows, and handles error states', async () => {
    const mockResult: SimulateAutomationRuleResult = {
      wouldExecute: true,
      skipReasons: [],
      cycleDetected: false,
      cycleStagePath: [],
      cycleAutomationIds: [],
      loopGuardBlocked: false,
      loopGuardReason: null,
      scheduledForLocal: '2027-06-12 09:00 (Europe/Berlin)',
      scheduledForUtc: '2027-06-12T07:00:00.000Z',
      shootTimezone: 'Europe/Berlin',
      unmappedTokens: [],
      actionsPreview: [],
    };

    const automation = {
      id: 'auto-1',
      name: '3 days before shoot reminder',
    } as WorkflowAutomation;

    let selectedProjectId = '';
    let previewLocale: 'en' | 'de' = 'en';
    let isLoading = false;
    let errorMessage: string | null = null;
    let result: SimulateAutomationRuleResult | null = null;

    const simulateAction = vi.fn().mockResolvedValue({ success: true, data: mockResult });

    const ctrl = createAutomationDryRunController({
      automation,
      selectedProjectId,
      setSelectedProjectId: (v) => {
        selectedProjectId = typeof v === 'function' ? v(selectedProjectId) : v;
      },
      previewLocale,
      setPreviewLocale: (v) => {
        previewLocale = typeof v === 'function' ? v(previewLocale) : v;
      },
      setIsLoading: (v) => {
        isLoading = typeof v === 'function' ? v(isLoading) : v;
      },
      setErrorMessage: (v) => {
        errorMessage = typeof v === 'function' ? v(errorMessage) : v;
      },
      setResult: (v) => {
        result = typeof v === 'function' ? v(result) : v;
      },
      simulateAction,
      t: mockT,
    });

    await ctrl.runSimulation('proj-1');
    expect(simulateAction).toHaveBeenCalledWith({
      automationId: 'auto-1',
      projectId: 'proj-1',
    });
    expect(result).toEqual(mockResult);
    expect(errorMessage).toBeNull();
    expect(isLoading).toBe(false);

    ctrl.handleProjectChange({
      target: { value: '' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(selectedProjectId).toBe('');

    ctrl.handleRunClick();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Guard when automation is null
    const nullCtrl = createAutomationDryRunController({
      automation: null,
      selectedProjectId: '',
      setSelectedProjectId: vi.fn(),
      previewLocale: 'en',
      setPreviewLocale: vi.fn(),
      setIsLoading: vi.fn(),
      setErrorMessage: vi.fn(),
      setResult: vi.fn(),
      simulateAction,
      t: mockT,
    });
    await nullCtrl.runSimulation();

    ctrl.handleLocaleClick({
      currentTarget: { dataset: { locale: 'de' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(previewLocale).toBe('de');

    const preventDefault = vi.fn();
    const focusTarget = vi.fn();
    const mockTablist = {
      querySelector: vi.fn().mockReturnValue({ focus: focusTarget }),
    };
    ctrl.handleLocaleTabKeyDown({
      key: 'ArrowLeft',
      preventDefault,
      currentTarget: {
        dataset: { locale: 'de' },
        closest: () => mockTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(preventDefault).toHaveBeenCalled();
    expect(previewLocale).toBe('en');
    expect(mockTablist.querySelector).toHaveBeenCalledWith('[role="tab"][data-locale="en"]');
    expect(focusTarget).toHaveBeenCalledTimes(1);

    ctrl.handleLocaleTabKeyDown({
      key: 'End',
      preventDefault,
      currentTarget: {
        dataset: { locale: 'en' },
        closest: () => mockTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(previewLocale).toBe('de');
    expect(mockTablist.querySelector).toHaveBeenCalledWith('[role="tab"][data-locale="de"]');

    ctrl.handleLocaleTabKeyDown({
      key: 'Home',
      preventDefault,
      currentTarget: {
        dataset: { locale: 'de' },
        closest: () => mockTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(previewLocale).toBe('en');

    // Non-navigation key does not prevent default or change locale
    const tabPreventDefault = vi.fn();
    ctrl.handleLocaleTabKeyDown({
      key: 'Tab',
      preventDefault: tabPreventDefault,
      currentTarget: {
        dataset: {},
        closest: () => null,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(tabPreventDefault).not.toHaveBeenCalled();

    // Error branch (unauthenticated / server failure)
    simulateAction.mockResolvedValueOnce({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });
    await ctrl.runSimulation('');
    expect(errorMessage).toBe('errors.UNAUTHENTICATED');

    simulateAction.mockRejectedValueOnce(new Error('Network error'));
    await ctrl.runSimulation('');
    expect(errorMessage).toBe('dryRun.errorLoad');
  });

  it('AC-2, AC-4: AutomationRunLogSection controller cancels scheduled/held runs, retries failed runs, and manages filter state in memory', async () => {
    let runs = [...sampleRuns];
    let activeTab: 'runs' | 'deliveries' = 'runs';
    let statusFilter:
      'all' | 'scheduled' | 'held' | 'succeeded' | 'skipped' | 'failed' | 'cancelled' = 'all';
    let deliveryStatusFilter: 'all' | 'queued' | 'sent' | 'suppressed' | 'failed' = 'all';
    let deliveryCategoryFilter: 'all' | 'transactional' | 'marketing' = 'all';
    let ruleFilter = '';
    let projectFilter = '';
    let searchQuery = '';
    let cancelTarget: AutomationRunListItem | null = sampleRuns[0] ?? null;
    let cancelTriggerTestId: string | null = null;
    let mutatingRunId: string | null = null;
    let statusMessage: string | null = null;
    let errorMessage: string | null = null;

    const cancelRunAction = vi.fn().mockResolvedValue({
      success: true,
      data: { ...sampleRuns[0], status: 'cancelled' },
    });
    const retryRunAction = vi.fn().mockResolvedValue({
      success: true,
      data: { ...sampleRuns[3], status: 'pending', attempts: 0, errorCode: null },
    });
    const router = { refresh: vi.fn() };

    const ctrl = createAutomationRunLogController({
      runs,
      setRuns: (v) => {
        runs = typeof v === 'function' ? v(runs) : v;
      },
      activeTab,
      setActiveTab: (v) => {
        activeTab = typeof v === 'function' ? v(activeTab) : v;
      },
      setStatusFilter: (v) => {
        statusFilter = typeof v === 'function' ? v(statusFilter) : v;
      },
      setDeliveryStatusFilter: (v) => {
        deliveryStatusFilter = typeof v === 'function' ? v(deliveryStatusFilter) : v;
      },
      setDeliveryCategoryFilter: (v) => {
        deliveryCategoryFilter = typeof v === 'function' ? v(deliveryCategoryFilter) : v;
      },
      setRuleFilter: (v) => {
        ruleFilter = typeof v === 'function' ? v(ruleFilter) : v;
      },
      setProjectFilter: (v) => {
        projectFilter = typeof v === 'function' ? v(projectFilter) : v;
      },
      setSearchQuery: (v) => {
        searchQuery = typeof v === 'function' ? v(searchQuery) : v;
      },
      cancelTarget,
      setCancelTarget: (v) => {
        cancelTarget = typeof v === 'function' ? v(cancelTarget) : v;
      },
      cancelTriggerTestId,
      setCancelTriggerTestId: (v) => {
        cancelTriggerTestId = typeof v === 'function' ? v(cancelTriggerTestId) : v;
      },
      setMutatingRunId: (v) => {
        mutatingRunId = typeof v === 'function' ? v(mutatingRunId) : v;
      },
      setStatusMessage: (v) => {
        statusMessage = typeof v === 'function' ? v(statusMessage) : v;
      },
      setErrorMessage: (v) => {
        errorMessage = typeof v === 'function' ? v(errorMessage) : v;
      },
      cancelRunAction,
      retryRunAction,
      router,
      t: mockT,
    });

    ctrl.handleStatusFilterClick({
      currentTarget: { dataset: { status: 'held' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(statusFilter).toBe('held');

    ctrl.handleRuleFilterChange({
      target: { value: 'auto-1' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(ruleFilter).toBe('auto-1');

    ctrl.handleProjectFilterChange({
      target: { value: 'proj-1' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(projectFilter).toBe('proj-1');

    ctrl.handleSearchChange({ target: { value: 'Emma' } } as React.ChangeEvent<HTMLInputElement>);
    expect(searchQuery).toBe('Emma');

    ctrl.handleTabClick({
      currentTarget: { dataset: { tab: 'deliveries' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(activeTab).toBe('deliveries');

    ctrl.handleDeliveryStatusFilterChange({
      target: { value: 'suppressed' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(deliveryStatusFilter).toBe('suppressed');

    ctrl.handleDeliveryCategoryFilterChange({
      target: { value: 'marketing' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(deliveryCategoryFilter).toBe('marketing');

    await ctrl.confirmCancelRun();
    expect(cancelRunAction).toHaveBeenCalledWith({ runId: 'run-1' });
    expect(runs.find((r) => r.id === 'run-1')?.status).toBe('cancelled');
    expect(statusMessage).toBe('runLog.cancelRunSuccess');
    expect(cancelTarget).toBeNull();
    expect(router.refresh).toHaveBeenCalledTimes(1);

    await ctrl.retryRun('run-4');
    expect(retryRunAction).toHaveBeenCalledWith({ runId: 'run-4' });
    expect(runs.find((r) => r.id === 'run-4')?.status).toBe('pending');
    expect(statusMessage).toBe('runLog.retryRunSuccess');
    expect(mutatingRunId).toBeNull();
    expect(router.refresh).toHaveBeenCalledTimes(2);

    // Unauthenticated rejection on retry
    retryRunAction.mockResolvedValueOnce({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'UNAUTHENTICATED',
    });
    await ctrl.retryRun('run-4');
    expect(errorMessage).toBe('errors.UNAUTHENTICATED');

    // Additional controller edge & error branches (including I1-U01 DOM focus sync on tabs)
    const runTabFocus = vi.fn();
    const runTablist = {
      querySelector: vi.fn().mockReturnValue({ focus: runTabFocus }),
    };
    ctrl.handleTabKeyDown({
      key: 'ArrowRight',
      preventDefault: vi.fn(),
      currentTarget: {
        dataset: { tab: 'runs' },
        closest: () => runTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(runTablist.querySelector).toHaveBeenCalledWith('[role="tab"][data-tab="deliveries"]');
    expect(runTabFocus).toHaveBeenCalledTimes(1);

    ctrl.handleTabKeyDown({
      key: 'Home',
      preventDefault: vi.fn(),
      currentTarget: {
        dataset: { tab: 'deliveries' },
        closest: () => runTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(runTablist.querySelector).toHaveBeenCalledWith('[role="tab"][data-tab="runs"]');

    ctrl.handleTabKeyDown({
      key: 'End',
      preventDefault: vi.fn(),
      currentTarget: {
        dataset: { tab: 'runs' },
        closest: () => runTablist,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(runTablist.querySelector).toHaveBeenCalledWith('[role="tab"][data-tab="deliveries"]');

    const nonArrowPrevent = vi.fn();
    ctrl.handleTabKeyDown({
      key: 'Enter',
      preventDefault: nonArrowPrevent,
      currentTarget: {
        dataset: {},
        closest: () => null,
      },
    } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    expect(nonArrowPrevent).not.toHaveBeenCalled();

    ctrl.handleCancelRunOpenClick({
      currentTarget: { dataset: { runId: 'run-2' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(cancelTarget?.id).toBe('run-2');

    cancelRunAction.mockResolvedValueOnce({
      success: false,
      code: 'INVALID_STATE',
      error: 'INVALID_STATE',
    });
    await ctrl.confirmCancelRun();
    expect(errorMessage).toBe('errors.INVALID_STATE');

    ctrl.handleCancelRunOpenClick({
      currentTarget: { dataset: { runId: 'run-2' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    cancelRunAction.mockRejectedValueOnce(new Error('boom'));
    await ctrl.confirmCancelRun();
    expect(errorMessage).toBe('errors.INTERNAL_ERROR');

    ctrl.handleCloseCancelDialog();
    ctrl.handleCancelDialogOpenChange(false);
    ctrl.handleCancelDialogCloseAutoFocus(new Event('closeAutoFocus'));

    retryRunAction.mockRejectedValueOnce(new Error('boom'));
    ctrl.handleRetryRunClick({
      currentTarget: { dataset: { runId: 'run-4' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errorMessage).toBe('errors.INTERNAL_ERROR');
  });

  it('AC-1, AC-2: startInitialDryRunEffect and createAutomationsWorkspaceHandlers cover mount simulation, cleanup cancellation, and workspace modal open/close', async () => {
    let loading = false;
    let error: string | null = null;
    let result: SimulateAutomationRuleResult | null = null;

    const okSimulate = vi.fn().mockResolvedValue({
      success: true,
      data: {
        wouldExecute: true,
        skipReasons: [],
        cycleDetected: false,
        cycleStagePath: [],
        cycleAutomationIds: [],
        loopGuardBlocked: false,
        loopGuardReason: null,
        scheduledForLocal: null,
        scheduledForUtc: null,
        shootTimezone: null,
        unmappedTokens: [],
        actionsPreview: [],
      },
    });

    const cleanup = startInitialDryRunEffect({
      automationId: 'auto-1',
      initialProjectId: 'proj-1',
      simulateAction: okSimulate,
      setIsLoading: (v) => {
        loading = typeof v === 'function' ? v(loading) : v;
      },
      setErrorMessage: (v) => {
        error = typeof v === 'function' ? v(error) : v;
      },
      setResult: (v) => {
        result = typeof v === 'function' ? v(result) : v;
      },
      t: mockT,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result).not.toBeNull();
    expect(loading).toBe(false);
    expect(error).toBeNull();
    cleanup();

    const failSimulate = vi.fn().mockResolvedValue({
      success: false,
      code: 'NOT_FOUND',
      error: 'NOT_FOUND',
    });
    startInitialDryRunEffect({
      automationId: 'auto-1',
      initialProjectId: '',
      simulateAction: failSimulate,
      setIsLoading: (v) => {
        loading = typeof v === 'function' ? v(loading) : v;
      },
      setErrorMessage: (v) => {
        error = typeof v === 'function' ? v(error) : v;
      },
      setResult: (v) => {
        result = typeof v === 'function' ? v(result) : v;
      },
      t: mockT,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(error).toBe('errors.NOT_FOUND');

    const rejectSimulate = vi.fn().mockRejectedValue(new Error('net'));
    startInitialDryRunEffect({
      automationId: 'auto-1',
      initialProjectId: '',
      simulateAction: rejectSimulate,
      setIsLoading: (v) => {
        loading = typeof v === 'function' ? v(loading) : v;
      },
      setErrorMessage: (v) => {
        error = typeof v === 'function' ? v(error) : v;
      },
      setResult: (v) => {
        result = typeof v === 'function' ? v(result) : v;
      },
      t: mockT,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(error).toBe('dryRun.errorLoad');

    let target: WorkflowAutomation | null = null;
    let triggerId: string | null = null;
    const handlers = createAutomationsWorkspaceHandlers({
      setDryRunTarget: (v) => {
        target = typeof v === 'function' ? v(target) : v;
      },
      setDryRunTriggerTestId: (v) => {
        triggerId = typeof v === 'function' ? v(triggerId) : v;
      },
    });
    handlers.handleDryRun({ id: 'auto-9', name: 'Test' } as WorkflowAutomation);
    expect(target).toEqual({ id: 'auto-9', name: 'Test' });
    expect(triggerId).toBe('dry-run-automation-auto-9');
    handlers.handleCloseDryRun();
    expect(target).toBeNull();
  });
});
