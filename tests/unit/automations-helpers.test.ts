import { describe, it, expect, vi, afterEach } from 'vitest';
import type * as React from 'react';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';
import {
  MAX_AUTOMATION_ACTIONS,
  createDefaultTriggerConfig,
  createDefaultActionDraft,
  addAutomationAction,
  removeAutomationAction,
  moveAutomationActionUp,
  moveAutomationActionDown,
  updateAutomationActionAt,
  formatTriggerSummary,
  formatActionSummary,
  filterAutomations,
  mapAutomationErrorCodeToKey,
  formatCycleDetectedMessage,
  initialAutomationRuleFormData,
  validateAutomationRuleForm,
  buildCreateAutomationPayload,
  buildUpdateAutomationPayload,
  restoreAutomationFocusByTestId,
  createAutomationDialogHandlers,
  scrollErrorBannerIntoView,
  createAutomationsListController,
  createAutomationRuleModalController,
  type AutomationStageOption,
  type AutomationEmailTemplateOption,
  type AutomationTemplateOption,
  type AutomationRuleFormData,
} from '@/components/automations/automations-helpers';

function mustAt<T>(items: readonly T[], idx: number): T {
  const item = items.at(idx);
  if (item === undefined) {
    throw new Error(`Missing fixture at index ${String(idx)}`);
  }
  return item;
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

function makeTranslator(locale: 'en' | 'de' = 'en') {
  const messages = locale === 'de' ? deMessages : enMessages;
  return (key: string, values?: Record<string, string | number | Date>): string => {
    const raw = getNestedValue(messages, `automations.${key}`);
    if (typeof raw !== 'string') {
      throw new Error(`Missing translation key: automations.${key} in locale ${locale}`);
    }
    let out = raw;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  };
}

const sampleStages: AutomationStageOption[] = [
  { id: '01920000-0000-7000-8000-000000000101', key: 'inquiry', name: 'Inquiry' },
  { id: '01920000-0000-7000-8000-000000000102', key: 'booked', name: 'Booked' },
  { id: '01920000-0000-7000-8000-000000000103', key: 'delivered', name: 'Delivered' },
];

const sampleEmailTemplates: AutomationEmailTemplateOption[] = [
  {
    id: '01920000-0000-7000-8000-000000000601',
    name: 'Booking Confirmation',
    slug: 'booking-confirmation',
    category: 'transactional',
    isActive: true,
  },
  {
    id: '01920000-0000-7000-8000-000000000602',
    name: 'Archived Old Template',
    slug: 'archived-old',
    category: 'marketing',
    isActive: false,
  },
];

const sampleContractTemplates: AutomationTemplateOption[] = [
  { id: '01920000-0000-7000-8000-000000000301', name: 'Wedding Photography Contract' },
];

const sampleQuestionnaireTemplates: AutomationTemplateOption[] = [
  { id: '01920000-0000-7000-8000-000000000401', name: 'Wedding Day Timeline' },
];

const stageRule: WorkflowAutomation = {
  id: '01920000-0000-7000-8000-000000000701',
  name: 'Booking confirmation',
  description: 'Sends confirmation email when booked.',
  isEnabled: true,
  triggerType: 'stage_changed',
  triggerConfig: {
    fromStageId: null,
    toStageId: '01920000-0000-7000-8000-000000000102',
  },
  projectTypeFilter: 'wedding',
  actionsJson: [
    {
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000601',
      recipientMode: 'primary_contact',
    },
    {
      type: 'create_task',
      title: 'Send welcome packet',
      stageId: '01920000-0000-7000-8000-000000000102',
      dueOffsetDays: 2,
    },
  ],
  isSystem: true,
  pausedAt: null,
  lastTriggeredAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
};

const shootReminderRule: WorkflowAutomation = {
  id: '01920000-0000-7000-8000-000000000702',
  name: '3 days before shoot reminder',
  description: null,
  isEnabled: false,
  triggerType: 'days_before_shoot',
  triggerConfig: {
    offsetDays: 3,
    sendTimeLocal: '09:00',
    primaryShootOnly: true,
  },
  projectTypeFilter: null,
  actionsJson: [
    {
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000601',
      recipientMode: 'all_contacts',
    },
  ],
  isSystem: true,
  pausedAt: new Date('2026-01-01T00:00:00Z'),
  lastTriggeredAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('TASK-0103: automations-helpers unit tests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('AC-3: creates default triggerConfig for all 5 trigger types and default action drafts', () => {
    expect(createDefaultTriggerConfig('stage_changed', sampleStages)).toEqual({
      fromStageId: null,
      toStageId: '01920000-0000-7000-8000-000000000101',
    });
    expect(createDefaultTriggerConfig('stage_changed', [])).toEqual({
      fromStageId: null,
      toStageId: '',
    });
    expect(createDefaultTriggerConfig('days_before_shoot', sampleStages)).toEqual({
      offsetDays: 3,
      sendTimeLocal: '09:00',
      primaryShootOnly: true,
    });
    expect(createDefaultTriggerConfig('days_after_shoot', sampleStages)).toEqual({
      offsetDays: 3,
      sendTimeLocal: '09:00',
      primaryShootOnly: true,
    });
    expect(createDefaultTriggerConfig('document_signed', sampleStages)).toEqual({
      contractTemplateId: null,
    });
    expect(createDefaultTriggerConfig('questionnaire_completed', sampleStages)).toEqual({
      questionnaireTemplateId: null,
    });

    expect(
      createDefaultActionDraft('send_email', {
        emailTemplates: sampleEmailTemplates,
        stages: sampleStages,
      }),
    ).toEqual({
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000601',
      recipientMode: 'primary_contact',
    });
    expect(
      createDefaultActionDraft('create_task', {
        emailTemplates: sampleEmailTemplates,
        stages: sampleStages,
      }),
    ).toEqual({
      type: 'create_task',
      title: '',
      stageId: '',
      dueOffsetDays: '',
    });
    expect(
      createDefaultActionDraft('move_stage', {
        emailTemplates: sampleEmailTemplates,
        stages: sampleStages,
      }),
    ).toEqual({
      type: 'move_stage',
      targetStageId: '01920000-0000-7000-8000-000000000101',
    });
  });

  it('AC-3: mutates ordered action list (add/remove/move-up/move-down/update) within 1..5 bounds', () => {
    const a1 = { type: 'create_task' as const, title: 'One', stageId: '', dueOffsetDays: '' };
    const a2 = { type: 'create_task' as const, title: 'Two', stageId: '', dueOffsetDays: '' };
    const a3 = { type: 'create_task' as const, title: 'Three', stageId: '', dueOffsetDays: '' };

    const added = addAutomationAction([a1], a2);
    expect(added).toEqual([a1, a2]);

    const full = Array.from({ length: MAX_AUTOMATION_ACTIONS }, (_, i) => ({
      type: 'create_task' as const,
      title: `Task ${String(i)}`,
      stageId: '',
      dueOffsetDays: '',
    }));
    expect(addAutomationAction(full, a1)).toHaveLength(MAX_AUTOMATION_ACTIONS);

    expect(moveAutomationActionUp([a1, a2, a3], 0)).toEqual([a1, a2, a3]);
    expect(moveAutomationActionUp([a1, a2, a3], 2)).toEqual([a1, a3, a2]);
    expect(moveAutomationActionDown([a1, a2, a3], 2)).toEqual([a1, a2, a3]);
    expect(moveAutomationActionDown([a1, a2, a3], 0)).toEqual([a2, a1, a3]);

    expect(removeAutomationAction([a1], 0)).toEqual([a1]);
    expect(removeAutomationAction([a1, a2], 0)).toEqual([a2]);
    expect(removeAutomationAction([a1, a2], 5)).toEqual([a1, a2]);

    expect(updateAutomationActionAt([a1, a2], 1, a3)).toEqual([a1, a3]);
  });

  it('AC-2: formats trigger and action summaries across all variants in EN and DE', () => {
    const tEn = makeTranslator('en');
    const tDe = makeTranslator('de');
    const stagesById = new Map(sampleStages.map((s) => [s.id, s.name]));
    const templatesById = new Map(sampleEmailTemplates.map((tpl) => [tpl.id, tpl.name]));
    const contractById = new Map(sampleContractTemplates.map((c) => [c.id, c.name]));
    const questionnaireById = new Map(sampleQuestionnaireTemplates.map((q) => [q.id, q.name]));

    expect(formatTriggerSummary(stageRule, { stagesById, t: tEn })).toBe('Any stage -> Booked');

    expect(
      formatTriggerSummary(
        {
          triggerType: 'stage_changed',
          triggerConfig: {
            fromStageId: '01920000-0000-7000-8000-000000000101',
            toStageId: '01920000-0000-7000-8000-000000000102',
          },
        },
        { stagesById, t: tDe },
      ),
    ).toBe('Inquiry -> Booked');

    expect(formatTriggerSummary(shootReminderRule, { stagesById, t: tEn })).toBe(
      '3 day(s) before shoot · 09:00 (shoot timezone)',
    );

    expect(
      formatTriggerSummary(
        {
          triggerType: 'days_after_shoot',
          triggerConfig: { offsetDays: 2, sendTimeLocal: '10:30', primaryShootOnly: true },
        },
        { stagesById, t: tDe },
      ),
    ).toBe('2 Tag(e) nach Shooting · 10:30 (Shooting-Zeitzone)');

    expect(
      formatTriggerSummary(
        {
          triggerType: 'document_signed',
          triggerConfig: { contractTemplateId: '01920000-0000-7000-8000-000000000301' },
        },
        { stagesById, contractTemplatesById: contractById, t: tEn },
      ),
    ).toBe('Contract signed: Wedding Photography Contract');

    expect(
      formatTriggerSummary(
        {
          triggerType: 'document_signed',
          triggerConfig: { contractTemplateId: null },
        },
        { stagesById, contractTemplatesById: contractById, t: tEn },
      ),
    ).toBe('Any fully signed contract');

    expect(
      formatTriggerSummary(
        {
          triggerType: 'questionnaire_completed',
          triggerConfig: { questionnaireTemplateId: '01920000-0000-7000-8000-000000000401' },
        },
        { stagesById, questionnaireTemplatesById: questionnaireById, t: tEn },
      ),
    ).toBe('Questionnaire completed: Wedding Day Timeline');

    expect(
      formatTriggerSummary(
        {
          triggerType: 'questionnaire_completed',
          triggerConfig: { questionnaireTemplateId: null },
        },
        { stagesById, questionnaireTemplatesById: questionnaireById, t: tDe },
      ),
    ).toBe('Jeder ausgefüllte Fragebogen');

    expect(
      formatActionSummary(
        {
          type: 'send_email',
          templateId: '01920000-0000-7000-8000-000000000601',
          recipientMode: 'primary_contact',
        },
        { templatesById, stagesById, t: tEn },
      ),
    ).toBe('Send email: Booking Confirmation');

    expect(
      formatActionSummary(
        { type: 'create_task', title: 'Call client' },
        { templatesById, stagesById, t: tEn },
      ),
    ).toBe('Create task: Call client');

    expect(
      formatActionSummary(
        { type: 'move_stage', targetStageId: '01920000-0000-7000-8000-000000000103' },
        { templatesById, stagesById, t: tEn },
      ),
    ).toBe('Move stage -> Delivered');
  });

  it('AC-2: filters automations purely in memory by searchQuery and status', () => {
    const list = [stageRule, shootReminderRule];
    expect(filterAutomations(list, { status: 'all' })).toHaveLength(2);
    expect(filterAutomations(list, { status: 'active' })).toEqual([stageRule]);
    expect(filterAutomations(list, { status: 'paused' })).toEqual([shootReminderRule]);
    expect(filterAutomations(list, { searchQuery: 'before shoot' })).toEqual([shootReminderRule]);
    expect(filterAutomations(list, { searchQuery: 'confirmed' })).toEqual([]);
  });

  it('AC-4: maps CYCLE_DETECTED and validation error codes to localized messages', () => {
    const tEn = makeTranslator('en');
    const tDe = makeTranslator('de');
    const stagesById = new Map(sampleStages.map((s) => [s.id, s.name]));

    expect(mapAutomationErrorCodeToKey('CYCLE_DETECTED')).toBe('errors.CYCLE_DETECTED');
    expect(mapAutomationErrorCodeToKey('VALIDATION_FAILED')).toBe('errors.VALIDATION_FAILED');
    expect(mapAutomationErrorCodeToKey('NOT_FOUND')).toBe('errors.NOT_FOUND');
    expect(mapAutomationErrorCodeToKey('INVALID_STATE')).toBe('errors.INVALID_STATE');
    expect(mapAutomationErrorCodeToKey('UNAUTHENTICATED')).toBe('errors.UNAUTHENTICATED');
    expect(mapAutomationErrorCodeToKey('FORBIDDEN')).toBe('errors.FORBIDDEN');
    expect(mapAutomationErrorCodeToKey(undefined)).toBe('errors.INTERNAL_ERROR');
    expect(mapAutomationErrorCodeToKey('UNKNOWN')).toBe('errors.INTERNAL_ERROR');

    const msgWithPath = formatCycleDetectedMessage(
      {
        code: 'CYCLE_DETECTED',
        cycleStagePath: [
          '01920000-0000-7000-8000-000000000101',
          '01920000-0000-7000-8000-000000000102',
          '01920000-0000-7000-8000-000000000101',
        ],
      },
      stagesById,
      tEn,
    );
    expect(msgWithPath).toContain('Inquiry → Booked → Inquiry');

    const msgNoPath = formatCycleDetectedMessage(
      { code: 'CYCLE_DETECTED', cycleStagePath: [] },
      stagesById,
      tDe,
    );
    expect(msgNoPath).toContain('Zyklus erkannt');
  });

  it('AC-3: initializes form data, validates fields, and builds create/update payloads', () => {
    const tEn = makeTranslator('en');
    const blank = initialAutomationRuleFormData(null, {
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
    });
    expect(blank.isEnabled).toBe(false);
    expect(blank.triggerType).toBe('stage_changed');
    expect(blank.actions).toHaveLength(1);

    const editStage = initialAutomationRuleFormData(stageRule, {
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
    });
    expect(editStage.name).toBe('Booking confirmation');
    expect(editStage.isEnabled).toBe(true);
    expect(editStage.projectTypeFilter).toBe('wedding');
    expect(editStage.actions).toHaveLength(2);

    const editDocSigned = initialAutomationRuleFormData(
      {
        ...shootReminderRule,
        triggerType: 'document_signed',
        triggerConfig: { contractTemplateId: '01920000-0000-7000-8000-000000000301' },
      },
      { stages: sampleStages, emailTemplates: sampleEmailTemplates },
    );
    expect(editDocSigned.contractTemplateId).toBe('01920000-0000-7000-8000-000000000301');

    const editQuest = initialAutomationRuleFormData(
      {
        ...shootReminderRule,
        triggerType: 'questionnaire_completed',
        triggerConfig: { questionnaireTemplateId: '01920000-0000-7000-8000-000000000401' },
      },
      { stages: sampleStages, emailTemplates: sampleEmailTemplates },
    );
    expect(editQuest.questionnaireTemplateId).toBe('01920000-0000-7000-8000-000000000401');

    const invalidForm: AutomationRuleFormData = {
      ...blank,
      name: '',
      description: 'x'.repeat(501),
      triggerType: 'days_before_shoot',
      offsetDays: '999',
      sendTimeLocal: '25:99',
      actions: [
        { type: 'send_email', templateId: '', recipientMode: 'primary_contact' },
        { type: 'create_task', title: '', stageId: '', dueOffsetDays: '400' },
        { type: 'move_stage', targetStageId: '' },
      ],
    };
    const invalidRes = validateAutomationRuleForm(invalidForm, tEn);
    expect(invalidRes.formErrors.name).toBeDefined();
    expect(invalidRes.formErrors.description).toBeDefined();
    expect(invalidRes.formErrors.offsetDays).toBeDefined();
    expect(invalidRes.formErrors.sendTimeLocal).toBeDefined();
    expect(invalidRes.actionErrors[0]).toBeDefined();
    expect(invalidRes.actionErrors[1]).toBeDefined();
    expect(invalidRes.actionErrors[2]).toBeDefined();

    const createPayload = buildCreateAutomationPayload({
      ...editStage,
      triggerType: 'days_after_shoot',
      offsetDays: '7',
      sendTimeLocal: '11:30',
      primaryShootOnly: false,
      actions: [
        {
          type: 'send_email',
          templateId: '01920000-0000-7000-8000-000000000601',
          recipientMode: 'owner',
        },
        {
          type: 'create_task',
          title: 'Follow up',
          stageId: '',
          dueOffsetDays: '2',
        },
        {
          type: 'move_stage',
          targetStageId: '01920000-0000-7000-8000-000000000103',
        },
      ],
    });
    expect(createPayload.triggerType).toBe('days_after_shoot');
    expect(createPayload.triggerConfig).toEqual({
      offsetDays: 7,
      sendTimeLocal: '11:30',
      primaryShootOnly: false,
    });
    expect(createPayload.actionsJson).toHaveLength(3);

    const updatePayload = buildUpdateAutomationPayload(stageRule.id, editStage);
    expect(updatePayload.id).toBe(stageRule.id);
    expect(updatePayload.triggerType).toBe('stage_changed');
  });

  it('AC-4, AC-5: AutomationsList controller executes pause, resume, cancelPending, delete, save, and dryRun', async () => {
    const tEn = makeTranslator('en');
    let stateAutomations = [stageRule, shootReminderRule];
    let statePending: Record<string, number> = { [stageRule.id]: 4 };
    const setAutomations = vi.fn((updater: React.SetStateAction<WorkflowAutomation[]>) => {
      stateAutomations = typeof updater === 'function' ? updater(stateAutomations) : updater;
    });
    const setPendingCounts = vi.fn((updater: React.SetStateAction<Record<string, number>>) => {
      statePending = typeof updater === 'function' ? updater(statePending) : updater;
    });
    const setStatusMessage = vi.fn();
    const setErrorMessage = vi.fn();
    const setToggleTarget = vi.fn();
    const setCancelPendingTarget = vi.fn();
    const setDeleteTarget = vi.fn();
    const setIsModalOpen = vi.fn();
    const setEditingRule = vi.fn();
    const router = { refresh: vi.fn() };
    const onDryRun = vi.fn();

    const pauseAction = vi.fn().mockResolvedValue({
      success: true,
      data: { automation: { ...stageRule, isEnabled: false }, heldRunCount: 4 },
    });
    const resumeAction = vi.fn().mockResolvedValue({
      success: true,
      data: {
        automation: { ...shootReminderRule, isEnabled: true },
        resumedRunCount: 2,
        staleSkippedCount: 1,
      },
    });
    const cancelPendingAction = vi.fn().mockResolvedValue({
      success: true,
      data: { automationId: stageRule.id, cancelledRunCount: 4 },
    });
    const deleteAction = vi.fn().mockResolvedValue({
      success: true,
      data: { id: shootReminderRule.id, cancelledRunCount: 0 },
    });
    const createAction = vi.fn().mockResolvedValue({
      success: false,
      code: 'CYCLE_DETECTED',
      error: 'Cycle',
      cycleStagePath: [
        '01920000-0000-7000-8000-000000000101',
        '01920000-0000-7000-8000-000000000101',
      ],
    });
    const updateAction = vi.fn().mockResolvedValue({
      success: true,
      data: { ...stageRule, name: 'Renamed rule' },
    });

    const controller = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery: vi.fn(),
      setStatusFilter: vi.fn(),
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId: vi.fn(),
      toggleTarget: stageRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId: vi.fn(),
      cancelPendingTarget: stageRule,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId: vi.fn(),
      deleteTarget: shootReminderRule,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId: vi.fn(),
      setIsMutating: vi.fn(),
      setStatusMessage,
      setErrorMessage,
      createAction,
      updateAction,
      deleteAction,
      pauseAction,
      resumeAction,
      cancelPendingAction,
      onDryRun,
      router,
      t: tEn,
    });

    await controller.confirmToggleRule();
    expect(pauseAction).toHaveBeenCalledWith({ id: stageRule.id });
    expect(setStatusMessage).toHaveBeenCalledWith(
      'Automation paused. 4 scheduled run(s) moved to held.',
    );

    const resumeController = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery: vi.fn(),
      setStatusFilter: vi.fn(),
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId: vi.fn(),
      toggleTarget: shootReminderRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId: vi.fn(),
      cancelPendingTarget: stageRule,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId: vi.fn(),
      deleteTarget: shootReminderRule,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId: vi.fn(),
      setIsMutating: vi.fn(),
      setStatusMessage,
      setErrorMessage,
      createAction,
      updateAction,
      deleteAction,
      pauseAction,
      resumeAction,
      cancelPendingAction,
      onDryRun,
      router,
      t: tEn,
    });

    await resumeController.confirmToggleRule();
    expect(resumeAction).toHaveBeenCalledWith({ id: shootReminderRule.id });
    expect(setStatusMessage).toHaveBeenCalledWith(
      'Automation enabled. 2 held run(s) restored and 1 run(s) over 24h overdue skipped (stale window).',
    );

    await controller.confirmCancelPendingRuns();
    expect(cancelPendingAction).toHaveBeenCalledWith({ id: stageRule.id });
    expect(statePending[stageRule.id]).toBe(0);

    await controller.confirmDeleteRule();
    expect(deleteAction).toHaveBeenCalledWith({ id: shootReminderRule.id });

    const formValues = initialAutomationRuleFormData(null, {
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
    });
    const saveCycleRes = await controller.handleSaveRule(formValues);
    expect(saveCycleRes.ok).toBe(false);
    expect(saveCycleRes.error).toContain('Cycle detected');
    expect(saveCycleRes.error).toContain('Inquiry → Inquiry');

    const saveUpdateRes = await controller.handleSaveRule(formValues, stageRule.id);
    expect(saveUpdateRes.ok).toBe(true);

    controller.handleDryRunClick({
      currentTarget: { dataset: { id: stageRule.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(onDryRun).toHaveBeenCalledWith(stageRule);
  });

  it('AC-3, AC-4: AutomationRuleModal controller preserves user inputs on CYCLE_DETECTED and restores focus on dialog close', async () => {
    const tEn = makeTranslator('en');
    let formState = initialAutomationRuleFormData(stageRule, {
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
    });
    const setFormData = vi.fn((updater: React.SetStateAction<AutomationRuleFormData>) => {
      formState = typeof updater === 'function' ? updater(formState) : updater;
    });
    const setErrors = vi.fn();
    const setActionErrors = vi.fn();
    const setIsSubmitting = vi.fn();
    const onSave = vi.fn().mockResolvedValue({
      ok: false,
      error: 'Cycle detected (Booked → Booked)',
    });

    let errorTriggerCount = 0;
    const setErrorTriggerCount = vi.fn((updater: React.SetStateAction<number>) => {
      errorTriggerCount = typeof updater === 'function' ? updater(errorTriggerCount) : updater;
    });
    const modalController = createAutomationRuleModalController({
      rule: stageRule,
      formData: formState,
      setFormData,
      setErrors,
      setActionErrors,
      setIsSubmitting,
      setErrorTriggerCount,
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
      onClose: vi.fn(),
      onSave,
      t: tEn,
    });

    modalController.handleTriggerTypeChange({
      target: { value: 'days_before_shoot' },
    } as React.ChangeEvent<HTMLSelectElement>);
    expect(formState.triggerType).toBe('days_before_shoot');
    expect(formState.offsetDays).toBe('3');

    // Submit with valid inputs -> CYCLE_DETECTED returned -> errors.form set, errorTriggerCount incremented, formState untouched
    await modalController.submitForm();
    expect(onSave).toHaveBeenCalled();
    expect(setErrors).toHaveBeenCalledWith({ form: 'Cycle detected (Booked → Booked)' });
    expect(errorTriggerCount).toBe(1);
    expect(formState.name).toBe('Booking confirmation');

    // I1-U02: scrollErrorBannerIntoView resets modal scrollTop and calls scrollIntoView
    scrollErrorBannerIntoView(null);
    const dialogContainer = { scrollTop: 240 };
    const scrollIntoView = vi.fn();
    const fakeAlert = {
      closest: vi.fn(() => dialogContainer),
      scrollIntoView,
    } as unknown as HTMLElement;
    scrollErrorBannerIntoView(fakeAlert);
    expect(dialogContainer.scrollTop).toBe(0);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'nearest' });

    const focusFn = vi.fn();
    vi.stubGlobal('document', {
      querySelector: vi.fn(() => ({ focus: focusFn })),
    });
    const preventDefault = vi.fn();
    const fakeEvent = { preventDefault } as unknown as Event;
    restoreAutomationFocusByTestId(fakeEvent, 'create-automation-btn');
    expect(preventDefault).toHaveBeenCalled();
    expect(focusFn).toHaveBeenCalled();

    const handlers = createAutomationDialogHandlers(vi.fn(), 'create-automation-btn');
    handlers.onOpenChange(false);
    handlers.onCloseAutoFocus(fakeEvent);
  });

  it('AC-2, AC-3, AC-4, AC-5: exercises all list and modal controller field/action handlers and error paths', async () => {
    const tEn = makeTranslator('en');
    let stateAutomations = [stageRule, shootReminderRule];
    const setAutomations = vi.fn((updater: React.SetStateAction<WorkflowAutomation[]>) => {
      stateAutomations = typeof updater === 'function' ? updater(stateAutomations) : updater;
    });
    const setPendingCounts = vi.fn();
    const setSearchQuery = vi.fn();
    const setStatusFilter = vi.fn();
    const setEditingRule = vi.fn();
    const setIsModalOpen = vi.fn();
    const setModalTriggerTestId = vi.fn();
    const setToggleTarget = vi.fn();
    const setToggleTriggerTestId = vi.fn();
    const setCancelPendingTarget = vi.fn();
    const setCancelPendingTriggerTestId = vi.fn();
    const setDeleteTarget = vi.fn();
    const setDeleteTriggerTestId = vi.fn();
    const setIsMutating = vi.fn();
    const setStatusMessage = vi.fn();
    const setErrorMessage = vi.fn();

    const listController = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery,
      setStatusFilter,
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId,
      toggleTarget: stageRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId,
      cancelPendingTarget: stageRule,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId,
      deleteTarget: stageRule,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId,
      setIsMutating,
      setStatusMessage,
      setErrorMessage,
      createAction: vi.fn().mockRejectedValue(new Error('network')),
      updateAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'NOT_FOUND', error: 'missing' }),
      deleteAction: vi.fn().mockResolvedValue({ success: false, code: 'FORBIDDEN', error: 'nope' }),
      pauseAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'INVALID_STATE', error: 'bad' }),
      resumeAction: vi.fn().mockResolvedValue({
        success: true,
        data: {
          automation: { ...shootReminderRule, isEnabled: true },
          resumedRunCount: 0,
          staleSkippedCount: 0,
        },
      }),
      cancelPendingAction: vi.fn().mockRejectedValue(new Error('network')),
      router: { refresh: vi.fn() },
      t: tEn,
    });

    listController.handleSearchChange({
      target: { value: 'shoot' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(setSearchQuery).toHaveBeenCalledWith('shoot');
    listController.handleStatusChipClick({
      currentTarget: { dataset: { status: 'paused' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setStatusFilter).toHaveBeenCalledWith('paused');

    listController.handleCreateClick();
    expect(setIsModalOpen).toHaveBeenCalledWith(true);

    const idEvt = {
      currentTarget: { dataset: { id: stageRule.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>;
    listController.handleEditClick(idEvt);
    listController.handleToggleOpenClick(idEvt);
    listController.handleCancelPendingOpenClick(idEvt);
    listController.handleDeleteOpenClick(idEvt);
    listController.handleCloseModal();
    listController.handleCloseToggleDialog();
    listController.handleToggleDialogOpenChange(false);
    listController.handleToggleDialogCloseAutoFocus({
      preventDefault: vi.fn(),
    } as unknown as Event);
    listController.handleCloseCancelPendingDialog();
    listController.handleCancelPendingDialogOpenChange(false);
    listController.handleCancelPendingDialogCloseAutoFocus({
      preventDefault: vi.fn(),
    } as unknown as Event);
    listController.handleCloseDeleteDialog();
    listController.handleDeleteDialogOpenChange(false);
    listController.handleDeleteDialogCloseAutoFocus({
      preventDefault: vi.fn(),
    } as unknown as Event);

    listController.handleConfirmToggleClick();
    await listController.confirmToggleRule();
    expect(setErrorMessage).toHaveBeenCalled();

    listController.handleConfirmCancelPendingClick();
    await listController.confirmCancelPendingRuns();

    listController.handleConfirmDeleteClick();
    await listController.confirmDeleteRule();

    const form = initialAutomationRuleFormData(null, {
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
    });
    const updateFail = await listController.handleSaveRule(form, stageRule.id);
    expect(updateFail.ok).toBe(false);
    const createThrow = await listController.handleSaveRule(form);
    expect(createThrow.ok).toBe(false);

    const tpl0 = mustAt(sampleEmailTemplates, 0);
    const stg0 = mustAt(sampleStages, 0);
    const stg1 = mustAt(sampleStages, 1);
    const stg2 = mustAt(sampleStages, 2);

    // Exercise every modal controller handler
    let modalForm: AutomationRuleFormData = {
      ...form,
      actions: [
        { type: 'send_email', templateId: tpl0.id, recipientMode: 'primary_contact' },
        { type: 'create_task', title: 'Prep', stageId: '', dueOffsetDays: '1' },
        { type: 'move_stage', targetStageId: stg1.id },
      ],
    };
    const setModalForm = vi.fn((updater: React.SetStateAction<AutomationRuleFormData>) => {
      modalForm = typeof updater === 'function' ? updater(modalForm) : updater;
    });
    const modalSetErrors = vi.fn();
    const modalSetActionErrors = vi.fn();
    const modalCtrl = createAutomationRuleModalController({
      rule: null,
      formData: modalForm,
      setFormData: setModalForm,
      setErrors: modalSetErrors,
      setActionErrors: modalSetActionErrors,
      setIsSubmitting: vi.fn(),
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
      onClose: vi.fn(),
      onSave: vi.fn().mockResolvedValue({ ok: true }),
      t: tEn,
    });

    modalCtrl.handleNameChange({
      target: { value: 'New Rule' },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleDescriptionChange({
      target: { value: 'Desc' },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleProjectTypeChange({
      target: { value: 'wedding' },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleIsEnabledChange({
      target: { checked: true },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleFromStageChange({
      target: { value: stg0.id },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleToStageChange({
      target: { value: stg1.id },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleOffsetDaysChange({
      target: { value: '5' },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleSendTimeLocalChange({
      target: { value: '08:30' },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handlePrimaryShootOnlyChange({
      target: { checked: false },
    } as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleContractTemplateChange({
      target: { value: 'c1' },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleQuestionnaireTemplateChange({
      target: { value: 'q1' },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleTriggerTypeChange({
      target: { value: 'document_signed' },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleTriggerTypeChange({
      target: { value: 'questionnaire_completed' },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleTriggerTypeChange({
      target: { value: 'stage_changed' },
    } as React.ChangeEvent<HTMLSelectElement>);

    modalCtrl.handleAddActionClick();
    modalCtrl.handleMoveActionDownClick({
      currentTarget: { dataset: { index: '0' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    modalCtrl.handleMoveActionUpClick({
      currentTarget: { dataset: { index: '1' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    modalCtrl.handleActionTemplateChange({
      currentTarget: { dataset: { index: '0' }, value: tpl0.id },
    } as unknown as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleActionRecipientChange({
      currentTarget: { dataset: { index: '0' }, value: 'owner' },
    } as unknown as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleActionTaskTitleChange({
      currentTarget: { dataset: { index: '1' }, value: 'Updated task' },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleActionTaskStageChange({
      currentTarget: { dataset: { index: '1' }, value: stg0.id },
    } as unknown as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleActionTaskDueChange({
      currentTarget: { dataset: { index: '1' }, value: '3' },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    modalCtrl.handleActionTargetStageChange({
      currentTarget: { dataset: { index: '2' }, value: stg2.id },
    } as unknown as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleActionTypeChange({
      currentTarget: { dataset: { index: '0' }, value: 'create_task' },
    } as unknown as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleRemoveActionClick({
      currentTarget: { dataset: { index: '3' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);

    // Invalid form triggers validation errors without calling onSave
    const invalidCtrl = createAutomationRuleModalController({
      rule: null,
      formData: { ...modalForm, name: '' },
      setFormData: setModalForm,
      setErrors: modalSetErrors,
      setActionErrors: modalSetActionErrors,
      setIsSubmitting: vi.fn(),
      stages: sampleStages,
      emailTemplates: sampleEmailTemplates,
      onClose: vi.fn(),
      onSave: vi.fn(),
      t: tEn,
    });
    invalidCtrl.handleSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await invalidCtrl.submitForm();
    expect(modalSetErrors).toHaveBeenCalled();

    // Additional edge cases for >= 90% branch & function coverage
    expect(
      validateAutomationRuleForm(
        {
          ...form,
          name: 'x'.repeat(151),
          actions: [],
        },
        tEn,
      ).formErrors.actions,
    ).toBeDefined();

    expect(
      validateAutomationRuleForm(
        {
          ...form,
          actions: Array.from({ length: 6 }, () => ({
            type: 'create_task' as const,
            title: 't'.repeat(256),
            stageId: '',
            dueOffsetDays: '',
          })),
        },
        tEn,
      ).formErrors.actions,
    ).toBeDefined();

    expect(filterAutomations([stageRule], { searchQuery: 'when booked' })).toEqual([stageRule]);

    const emptyActionsInit = initialAutomationRuleFormData(
      { ...stageRule, description: null, projectTypeFilter: null, actionsJson: [] },
      { stages: [], emailTemplates: [] },
    );
    expect(emptyActionsInit.actions).toHaveLength(1);

    const createSuccessCtrl = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery,
      setStatusFilter,
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId,
      toggleTarget: stageRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId,
      cancelPendingTarget: stageRule,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId,
      deleteTarget: stageRule,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId,
      setIsMutating,
      setStatusMessage,
      setErrorMessage,
      createAction: vi.fn().mockResolvedValue({ success: true, data: stageRule }),
      updateAction: vi.fn().mockRejectedValue(new Error('boom')),
      deleteAction: vi.fn().mockRejectedValue(new Error('boom')),
      pauseAction: vi.fn().mockRejectedValue(new Error('boom')),
      resumeAction: vi.fn().mockResolvedValue({
        success: false,
        code: 'CYCLE_DETECTED',
        error: 'cycle',
        cycleStagePath: [],
      }),
      cancelPendingAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'NOT_FOUND', error: 'missing' }),
      router: { refresh: vi.fn() },
      t: tEn,
    });

    expect((await createSuccessCtrl.handleSaveRule(form)).ok).toBe(true);
    expect((await createSuccessCtrl.handleSaveRule(form, stageRule.id)).ok).toBe(false);
    await createSuccessCtrl.confirmToggleRule();
    await createSuccessCtrl.confirmDeleteRule();
    await createSuccessCtrl.confirmCancelPendingRuns();
    createSuccessCtrl.handleToggleDialogOpenChange(true);
    createSuccessCtrl.handleCancelPendingDialogOpenChange(true);
    createSuccessCtrl.handleDeleteDialogOpenChange(true);

    // Missing ID / null target guards + pauseAction failure + resumeAction failure + resume 0 stale
    const nullTargetsCtrl = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery,
      setStatusFilter,
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId,
      toggleTarget: null,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId,
      cancelPendingTarget: null,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId,
      deleteTarget: null,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId,
      setIsMutating,
      setStatusMessage,
      setErrorMessage,
      createAction: vi.fn(),
      updateAction: vi.fn(),
      deleteAction: vi.fn(),
      pauseAction: vi.fn(),
      resumeAction: vi.fn(),
      cancelPendingAction: vi.fn(),
      router: { refresh: vi.fn() },
      t: tEn,
    });
    const missingEvt = {
      currentTarget: { dataset: { id: 'missing' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>;
    nullTargetsCtrl.handleEditClick(missingEvt);
    nullTargetsCtrl.handleDryRunClick(missingEvt);
    nullTargetsCtrl.handleToggleOpenClick(missingEvt);
    nullTargetsCtrl.handleCancelPendingOpenClick(missingEvt);
    nullTargetsCtrl.handleDeleteOpenClick(missingEvt);
    await nullTargetsCtrl.confirmToggleRule();
    await nullTargetsCtrl.confirmCancelPendingRuns();
    await nullTargetsCtrl.confirmDeleteRule();

    const resumeZeroStaleCtrl = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery,
      setStatusFilter,
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId,
      toggleTarget: shootReminderRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId,
      cancelPendingTarget: null,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId,
      deleteTarget: null,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId,
      setIsMutating,
      setStatusMessage,
      setErrorMessage,
      createAction: vi.fn(),
      updateAction: vi.fn(),
      deleteAction: vi.fn(),
      pauseAction: vi.fn(),
      resumeAction: vi.fn().mockResolvedValue({
        success: true,
        data: {
          automation: { ...shootReminderRule, isEnabled: true },
          resumedRunCount: 1,
          staleSkippedCount: 0,
        },
      }),
      cancelPendingAction: vi.fn(),
      router: { refresh: vi.fn() },
      t: tEn,
    });
    await resumeZeroStaleCtrl.confirmToggleRule();

    const resumeFailCtrl = createAutomationsListController({
      automations: stateAutomations,
      setAutomations,
      setPendingCounts,
      stages: sampleStages,
      setSearchQuery,
      setStatusFilter,
      setEditingRule,
      setIsModalOpen,
      setModalTriggerTestId,
      toggleTarget: shootReminderRule,
      setToggleTarget,
      toggleTriggerTestId: null,
      setToggleTriggerTestId,
      cancelPendingTarget: null,
      setCancelPendingTarget,
      cancelPendingTriggerTestId: null,
      setCancelPendingTriggerTestId,
      deleteTarget: null,
      setDeleteTarget,
      deleteTriggerTestId: null,
      setDeleteTriggerTestId,
      setIsMutating,
      setStatusMessage,
      setErrorMessage,
      createAction: vi.fn(),
      updateAction: vi.fn(),
      deleteAction: vi.fn(),
      pauseAction: vi.fn(),
      resumeAction: vi.fn().mockResolvedValue({
        success: false,
        code: 'CYCLE_DETECTED',
        error: 'cycle',
        cycleStagePath: [],
      }),
      cancelPendingAction: vi.fn(),
      router: { refresh: vi.fn() },
      t: tEn,
    });
    await resumeFailCtrl.confirmToggleRule();
  });
});
