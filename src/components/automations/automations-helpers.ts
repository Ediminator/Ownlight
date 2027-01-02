import type * as React from 'react';
import type {
  WorkflowAutomation,
  AutomationTriggerType,
  AutomationTriggerConfig,
  AutomationActionConfig,
  EmailTemplateCategory,
} from '@/server/db/schema/automations';
import type {
  AutomationProjectType,
  AutomationRecipientMode,
  CreateAutomationInput,
  UpdateAutomationActionInput,
} from '@/server/automations/schema';
import type {
  PauseAutomationResult,
  ResumeAutomationResult,
  CancelPendingRunsResult,
} from '@/server/automations/repo';
import type { AutomationActionResult } from '@/server/automations/actions';
import { TIME_24H_PATTERN } from '@/lib/datetime/timezone';

export type TranslationFunction = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type AutomationLocale = 'en' | 'de';
export type AutomationStatusFilter = 'all' | 'active' | 'paused';

export const MAX_AUTOMATION_ACTIONS = 5;

export interface AutomationStageOption {
  id: string;
  key: string;
  name: string;
}

export interface AutomationEmailTemplateOption {
  id: string;
  name: string;
  slug: string;
  category: EmailTemplateCategory;
  isActive: boolean;
}

export interface AutomationTemplateOption {
  id: string;
  name: string;
}

export type AutomationActionDraft =
  | {
      type: 'send_email';
      templateId: string;
      recipientMode: AutomationRecipientMode;
    }
  | {
      type: 'create_task';
      title: string;
      stageId: string;
      dueOffsetDays: string;
    }
  | {
      type: 'move_stage';
      targetStageId: string;
    };

export interface AutomationRuleFormData {
  name: string;
  description: string;
  isEnabled: boolean;
  projectTypeFilter: AutomationProjectType | '';
  triggerType: AutomationTriggerType;
  fromStageId: string;
  toStageId: string;
  offsetDays: string;
  sendTimeLocal: string;
  primaryShootOnly: boolean;
  contractTemplateId: string;
  questionnaireTemplateId: string;
  actions: AutomationActionDraft[];
}

export type AutomationErrorKey =
  | 'name'
  | 'description'
  | 'fromStageId'
  | 'toStageId'
  | 'offsetDays'
  | 'sendTimeLocal'
  | 'actions'
  | 'form';

export type AutomationFormErrors = Partial<Record<AutomationErrorKey, string>>;

export interface AutomationListFilterOptions {
  searchQuery?: string;
  status?: AutomationStatusFilter;
}

const ERROR_CODE_KEY_MAP = new Map<string, string>([
  ['CYCLE_DETECTED', 'errors.CYCLE_DETECTED'],
  ['VALIDATION_FAILED', 'errors.VALIDATION_FAILED'],
  ['NOT_FOUND', 'errors.NOT_FOUND'],
  ['INVALID_STATE', 'errors.INVALID_STATE'],
  ['UNAUTHENTICATED', 'errors.UNAUTHENTICATED'],
  ['FORBIDDEN', 'errors.FORBIDDEN'],
  ['INTERNAL_ERROR', 'errors.INTERNAL_ERROR'],
]);

/**
 * Maps server action error codes to `automations.errors.*` translation keys.
 */
export function mapAutomationErrorCodeToKey(code: string | undefined): string {
  if (!code) {
    return 'errors.INTERNAL_ERROR';
  }
  return ERROR_CODE_KEY_MAP.get(code) ?? 'errors.INTERNAL_ERROR';
}

/**
 * Formats a localized `CYCLE_DETECTED` error banner message, resolving stage IDs
 * in `cycleStagePath` to human-readable stage names when available.
 */
export function formatCycleDetectedMessage(
  result: { code?: string; cycleStagePath?: string[] },
  stagesById: ReadonlyMap<string, string>,
  t: TranslationFunction,
): string {
  const pathIds = result.cycleStagePath ?? [];
  if (pathIds.length > 0) {
    const path = pathIds.map((id) => stagesById.get(id) ?? id).join(' → ');
    return t('errors.CYCLE_DETECTED_WITH_PATH', { path });
  }
  return t('errors.CYCLE_DETECTED');
}

/**
 * Restores focus to a trigger element identified by `data-testid` when a Radix dialog closes.
 */
export function restoreAutomationFocusByTestId(e: Event, testId: string | null | undefined): void {
  if (!testId || typeof document === 'undefined') {
    return;
  }
  const target = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (target) {
    e.preventDefault();
    target.focus();
  }
}

export function createAutomationDialogHandlers(onClose: () => void, triggerTestId?: string | null) {
  const onOpenChange = (open: boolean) => {
    if (!open) {
      onClose();
    }
  };

  const onCloseAutoFocus = (e: Event) => {
    restoreAutomationFocusByTestId(e, triggerTestId);
  };

  return {
    onOpenChange,
    onCloseAutoFocus,
  };
}

/**
 * Ensures an error alert element inside a scrollable modal dialog is scrolled
 * cleanly into view (resetting the dialog scroll container to top when scrolled).
 */
export function scrollErrorBannerIntoView(el: HTMLElement | null): void {
  if (!el) {
    return;
  }
  const dialogEl = el.closest<HTMLElement>('[role="dialog"]');
  if (dialogEl && dialogEl.scrollTop > 0) {
    dialogEl.scrollTop = 0;
  }
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  }
}

/**
 * Returns default `triggerConfig` for any of the 5 supported trigger types.
 */
export function createDefaultTriggerConfig(
  triggerType: AutomationTriggerType,
  stages: readonly Pick<AutomationStageOption, 'id' | 'key'>[],
): AutomationTriggerConfig {
  switch (triggerType) {
    case 'stage_changed':
      return {
        fromStageId: null,
        toStageId: stages.at(0)?.id ?? '',
      };
    case 'days_before_shoot':
    case 'days_after_shoot':
      return {
        offsetDays: 3,
        sendTimeLocal: '09:00',
        primaryShootOnly: true,
      };
    case 'document_signed':
      return {
        contractTemplateId: null,
      };
    case 'questionnaire_completed':
      return {
        questionnaireTemplateId: null,
      };
    case 'gallery_delivery_ready':
      return {};
  }
}

/**
 * Returns a default action draft for the given action type.
 */
export function createDefaultActionDraft(
  type: AutomationActionConfig['type'],
  ctx: {
    emailTemplates: readonly Pick<AutomationEmailTemplateOption, 'id' | 'isActive'>[];
    stages: readonly Pick<AutomationStageOption, 'id'>[];
  },
): AutomationActionDraft {
  switch (type) {
    case 'send_email': {
      const firstActive = ctx.emailTemplates.find((tpl) => tpl.isActive);
      const fallback = ctx.emailTemplates.at(0);
      return {
        type: 'send_email',
        templateId: firstActive?.id ?? fallback?.id ?? '',
        recipientMode: 'primary_contact',
      };
    }
    case 'create_task':
      return {
        type: 'create_task',
        title: '',
        stageId: '',
        dueOffsetDays: '',
      };
    case 'move_stage':
      return {
        type: 'move_stage',
        targetStageId: ctx.stages.at(0)?.id ?? '',
      };
  }
}

/**
 * Appends an action draft while enforcing the 5-action ceiling.
 */
export function addAutomationAction(
  actions: readonly AutomationActionDraft[],
  newAction: AutomationActionDraft,
): AutomationActionDraft[] {
  if (actions.length >= MAX_AUTOMATION_ACTIONS) {
    return [...actions];
  }
  return [...actions, newAction];
}

/**
 * Removes an action draft at `index` while preserving at least 1 action.
 */
export function removeAutomationAction(
  actions: readonly AutomationActionDraft[],
  index: number,
): AutomationActionDraft[] {
  if (actions.length <= 1 || index < 0 || index >= actions.length) {
    return [...actions];
  }
  return actions.filter((_, idx) => idx !== index);
}

/**
 * Moves an action draft one slot earlier in execution order.
 */
export function moveAutomationActionUp(
  actions: readonly AutomationActionDraft[],
  index: number,
): AutomationActionDraft[] {
  if (index <= 0 || index >= actions.length) {
    return [...actions];
  }
  const next = [...actions];
  const prevItem = next.at(index - 1);
  const currItem = next.at(index);
  if (!prevItem || !currItem) {
    return next;
  }
  next.splice(index - 1, 2, currItem, prevItem);
  return next;
}

/**
 * Moves an action draft one slot later in execution order.
 */
export function moveAutomationActionDown(
  actions: readonly AutomationActionDraft[],
  index: number,
): AutomationActionDraft[] {
  if (index < 0 || index >= actions.length - 1) {
    return [...actions];
  }
  const next = [...actions];
  const currItem = next.at(index);
  const nextItem = next.at(index + 1);
  if (!currItem || !nextItem) {
    return next;
  }
  next.splice(index, 2, nextItem, currItem);
  return next;
}

/**
 * Replaces an action draft at `index`.
 */
export function updateAutomationActionAt(
  actions: readonly AutomationActionDraft[],
  index: number,
  nextAction: AutomationActionDraft,
): AutomationActionDraft[] {
  if (index < 0 || index >= actions.length) {
    return [...actions];
  }
  return actions.map((item, idx) => (idx === index ? nextAction : item));
}

/**
 * Formats a localized human-readable trigger summary.
 */
export function formatTriggerSummary(
  rule: Pick<WorkflowAutomation, 'triggerType' | 'triggerConfig'>,
  ctx: {
    stagesById: ReadonlyMap<string, string>;
    contractTemplatesById?: ReadonlyMap<string, string>;
    questionnaireTemplatesById?: ReadonlyMap<string, string>;
    t: TranslationFunction;
  },
): string {
  const { t, stagesById, contractTemplatesById, questionnaireTemplatesById } = ctx;

  switch (rule.triggerType) {
    case 'stage_changed': {
      const cfg = rule.triggerConfig as { fromStageId?: string | null; toStageId: string };
      const toStage = stagesById.get(cfg.toStageId) ?? cfg.toStageId;
      if (cfg.fromStageId) {
        const fromStage = stagesById.get(cfg.fromStageId) ?? cfg.fromStageId;
        return t('triggers.summary.stageChangedFromTo', { fromStage, toStage });
      }
      return t('triggers.summary.stageChangedAny', { toStage });
    }
    case 'days_before_shoot': {
      const cfg = rule.triggerConfig as { offsetDays: number; sendTimeLocal?: string };
      return t('triggers.summary.daysBeforeShoot', {
        days: cfg.offsetDays,
        time: cfg.sendTimeLocal ?? '09:00',
      });
    }
    case 'days_after_shoot': {
      const cfg = rule.triggerConfig as { offsetDays: number; sendTimeLocal?: string };
      return t('triggers.summary.daysAfterShoot', {
        days: cfg.offsetDays,
        time: cfg.sendTimeLocal ?? '09:00',
      });
    }
    case 'document_signed': {
      const cfg = rule.triggerConfig as { contractTemplateId?: string | null };
      if (cfg.contractTemplateId) {
        const template =
          contractTemplatesById?.get(cfg.contractTemplateId) ?? cfg.contractTemplateId;
        return t('triggers.summary.documentSignedTemplate', { template });
      }
      return t('triggers.summary.documentSignedAny');
    }
    case 'questionnaire_completed': {
      const cfg = rule.triggerConfig as { questionnaireTemplateId?: string | null };
      if (cfg.questionnaireTemplateId) {
        const template =
          questionnaireTemplatesById?.get(cfg.questionnaireTemplateId) ??
          cfg.questionnaireTemplateId;
        return t('triggers.summary.questionnaireCompletedTemplate', { template });
      }
      return t('triggers.summary.questionnaireCompletedAny');
    }
    case 'gallery_delivery_ready': {
      return t('triggers.summary.galleryDeliveryReady');
    }
  }
}

/**
 * Formats a localized human-readable action summary.
 */
export function formatActionSummary(
  action: AutomationActionConfig,
  ctx: {
    templatesById: ReadonlyMap<string, string>;
    stagesById: ReadonlyMap<string, string>;
    t: TranslationFunction;
  },
): string {
  switch (action.type) {
    case 'send_email': {
      const template = ctx.templatesById.get(action.templateId) ?? action.templateId;
      return ctx.t('actionsSummary.sendEmail', { template });
    }
    case 'create_task':
      return ctx.t('actionsSummary.createTask', { title: action.title });
    case 'move_stage': {
      const stage = ctx.stagesById.get(action.targetStageId) ?? action.targetStageId;
      return ctx.t('actionsSummary.moveStage', { stage });
    }
  }
}

/**
 * Pure in-memory filter for workflow automations.
 */
export function filterAutomations(
  automations: readonly WorkflowAutomation[],
  options: AutomationListFilterOptions = {},
): WorkflowAutomation[] {
  const { searchQuery = '', status = 'all' } = options;
  const query = searchQuery.trim().toLowerCase();

  return automations.filter((rule) => {
    if (status === 'active' && !rule.isEnabled) {
      return false;
    }
    if (status === 'paused' && rule.isEnabled) {
      return false;
    }
    if (query) {
      const haystacks = [rule.name, rule.description ?? ''];
      if (!haystacks.some((text) => text.toLowerCase().includes(query))) {
        return false;
      }
    }
    return true;
  });
}

function toActionDraft(action: AutomationActionConfig): AutomationActionDraft {
  switch (action.type) {
    case 'send_email':
      return {
        type: 'send_email',
        templateId: action.templateId,
        recipientMode: action.recipientMode,
      };
    case 'create_task':
      return {
        type: 'create_task',
        title: action.title,
        stageId: action.stageId ?? '',
        dueOffsetDays:
          action.dueOffsetDays !== null && action.dueOffsetDays !== undefined
            ? String(action.dueOffsetDays)
            : '',
      };
    case 'move_stage':
      return {
        type: 'move_stage',
        targetStageId: action.targetStageId,
      };
  }
}

/**
 * Initializes `AutomationRuleModal` form state from an existing rule or defaults.
 */
export function initialAutomationRuleFormData(
  rule: WorkflowAutomation | null,
  ctx: {
    stages: readonly Pick<AutomationStageOption, 'id' | 'key'>[];
    emailTemplates: readonly Pick<AutomationEmailTemplateOption, 'id' | 'isActive'>[];
  },
): AutomationRuleFormData {
  const defaultStageCfg = createDefaultTriggerConfig('stage_changed', ctx.stages) as {
    fromStageId?: string | null;
    toStageId: string;
  };

  if (!rule) {
    return {
      name: '',
      description: '',
      isEnabled: false,
      projectTypeFilter: '',
      triggerType: 'stage_changed',
      fromStageId: '',
      toStageId: defaultStageCfg.toStageId,
      offsetDays: '3',
      sendTimeLocal: '09:00',
      primaryShootOnly: true,
      contractTemplateId: '',
      questionnaireTemplateId: '',
      actions: [createDefaultActionDraft('send_email', ctx)],
    };
  }

  let fromStageId = '';
  let toStageId = defaultStageCfg.toStageId;
  let offsetDays = '3';
  let sendTimeLocal = '09:00';
  let primaryShootOnly = true;
  let contractTemplateId = '';
  let questionnaireTemplateId = '';

  if (rule.triggerType === 'stage_changed') {
    const cfg = rule.triggerConfig as { fromStageId?: string | null; toStageId: string };
    fromStageId = cfg.fromStageId ?? '';
    toStageId = cfg.toStageId;
  } else if (rule.triggerType === 'days_before_shoot' || rule.triggerType === 'days_after_shoot') {
    const cfg = rule.triggerConfig as {
      offsetDays: number;
      sendTimeLocal?: string;
      primaryShootOnly?: boolean;
    };
    offsetDays = String(cfg.offsetDays);
    sendTimeLocal = cfg.sendTimeLocal ?? '09:00';
    primaryShootOnly = cfg.primaryShootOnly ?? true;
  } else if (rule.triggerType === 'document_signed') {
    const cfg = rule.triggerConfig as { contractTemplateId?: string | null };
    contractTemplateId = cfg.contractTemplateId ?? '';
  } else if (rule.triggerType === 'questionnaire_completed') {
    const cfg = rule.triggerConfig as { questionnaireTemplateId?: string | null };
    questionnaireTemplateId = cfg.questionnaireTemplateId ?? '';
  }

  return {
    name: rule.name,
    description: rule.description ?? '',
    isEnabled: rule.isEnabled,
    projectTypeFilter: (rule.projectTypeFilter as AutomationProjectType | null) ?? '',
    triggerType: rule.triggerType,
    fromStageId,
    toStageId,
    offsetDays,
    sendTimeLocal,
    primaryShootOnly,
    contractTemplateId,
    questionnaireTemplateId,
    actions:
      rule.actionsJson.length > 0
        ? rule.actionsJson.map(toActionDraft)
        : [createDefaultActionDraft('send_email', ctx)],
  };
}

/**
 * Validates rule modal form fields and per-action inputs.
 */
export function validateAutomationRuleForm(
  form: AutomationRuleFormData,
  t: TranslationFunction,
): {
  formErrors: AutomationFormErrors;
  actionErrors: Record<number, string>;
} {
  const formErrors: AutomationFormErrors = {};
  const actionErrors: Record<number, string> = {};

  const trimmedName = form.name.trim();
  if (!trimmedName) {
    formErrors.name = t('modalValidation.nameRequired');
  } else if (trimmedName.length > 150) {
    formErrors.name = t('modalValidation.nameTooLong');
  }

  if (form.description.trim().length > 500) {
    formErrors.description = t('modalValidation.descriptionTooLong');
  }

  if (form.triggerType === 'stage_changed') {
    if (!form.toStageId.trim()) {
      formErrors.toStageId = t('modalValidation.toStageRequired');
    }
  } else if (form.triggerType === 'days_before_shoot' || form.triggerType === 'days_after_shoot') {
    const parsedDays = Number(form.offsetDays.trim());
    if (
      !form.offsetDays.trim() ||
      !Number.isInteger(parsedDays) ||
      parsedDays < 1 ||
      parsedDays > 365
    ) {
      formErrors.offsetDays = t('modalValidation.offsetDaysRange');
    }
    if (!TIME_24H_PATTERN.test(form.sendTimeLocal.trim())) {
      formErrors.sendTimeLocal = t('modalValidation.sendTimeInvalid');
    }
  }

  if (form.actions.length === 0) {
    formErrors.actions = t('modalValidation.actionsRequired');
  } else if (form.actions.length > MAX_AUTOMATION_ACTIONS) {
    formErrors.actions = t('modalValidation.actionsMax');
  }

  form.actions.forEach((action, index) => {
    if (action.type === 'send_email') {
      if (!action.templateId.trim()) {
        Reflect.set(actionErrors, index, t('modalValidation.templateRequired'));
      }
    } else if (action.type === 'create_task') {
      const title = action.title.trim();
      if (!title) {
        Reflect.set(actionErrors, index, t('modalValidation.taskTitleRequired'));
      } else if (title.length > 255) {
        Reflect.set(actionErrors, index, t('modalValidation.taskTitleTooLong'));
      } else if (action.dueOffsetDays.trim() !== '') {
        const parsedDue = Number(action.dueOffsetDays.trim());
        if (!Number.isInteger(parsedDue) || parsedDue < -365 || parsedDue > 365) {
          Reflect.set(actionErrors, index, t('modalValidation.dueOffsetRange'));
        }
      }
    } else {
      if (!action.targetStageId.trim()) {
        Reflect.set(actionErrors, index, t('modalValidation.targetStageRequired'));
      }
    }
  });

  return { formErrors, actionErrors };
}

export function buildAutomationTriggerConfigFromForm(
  form: AutomationRuleFormData,
): AutomationTriggerConfig {
  switch (form.triggerType) {
    case 'stage_changed':
      return {
        fromStageId: form.fromStageId.trim() || null,
        toStageId: form.toStageId.trim(),
      };
    case 'days_before_shoot':
    case 'days_after_shoot':
      return {
        offsetDays: Number(form.offsetDays.trim()),
        sendTimeLocal: form.sendTimeLocal.trim(),
        primaryShootOnly: form.primaryShootOnly,
      };
    case 'document_signed':
      return {
        contractTemplateId: form.contractTemplateId.trim() || null,
      };
    case 'questionnaire_completed':
      return {
        questionnaireTemplateId: form.questionnaireTemplateId.trim() || null,
      };
    case 'gallery_delivery_ready':
      return {};
  }
}

export function buildAutomationActionsFromForm(
  actions: readonly AutomationActionDraft[],
): AutomationActionConfig[] {
  return actions.map((action): AutomationActionConfig => {
    switch (action.type) {
      case 'send_email':
        return {
          type: 'send_email',
          templateId: action.templateId.trim(),
          recipientMode: action.recipientMode,
        };
      case 'create_task':
        return {
          type: 'create_task',
          title: action.title.trim(),
          stageId: action.stageId.trim() || null,
          dueOffsetDays:
            action.dueOffsetDays.trim() !== '' ? Number(action.dueOffsetDays.trim()) : null,
        };
      case 'move_stage':
        return {
          type: 'move_stage',
          targetStageId: action.targetStageId.trim(),
        };
    }
  });
}

export function buildCreateAutomationPayload(form: AutomationRuleFormData): CreateAutomationInput {
  const triggerConfig = buildAutomationTriggerConfigFromForm(form);
  const actionsJson = buildAutomationActionsFromForm(form.actions);

  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    isEnabled: form.isEnabled,
    projectTypeFilter: form.projectTypeFilter || null,
    triggerType: form.triggerType,
    triggerConfig,
    actionsJson,
  } as CreateAutomationInput;
}

export function buildUpdateAutomationPayload(
  id: string,
  form: AutomationRuleFormData,
): UpdateAutomationActionInput {
  const triggerConfig = buildAutomationTriggerConfigFromForm(form);
  const actionsJson = buildAutomationActionsFromForm(form.actions);

  return {
    id,
    name: form.name.trim(),
    description: form.description.trim() || null,
    isEnabled: form.isEnabled,
    projectTypeFilter: form.projectTypeFilter || null,
    triggerType: form.triggerType,
    triggerConfig,
    actionsJson,
  };
}

export interface AutomationsListControllerDeps {
  automations: WorkflowAutomation[];
  setAutomations: React.Dispatch<React.SetStateAction<WorkflowAutomation[]>>;
  setPendingCounts: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  stages: readonly AutomationStageOption[];
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  setStatusFilter: React.Dispatch<React.SetStateAction<AutomationStatusFilter>>;
  setEditingRule: React.Dispatch<React.SetStateAction<WorkflowAutomation | null>>;
  setIsModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setModalTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  toggleTarget: WorkflowAutomation | null;
  setToggleTarget: React.Dispatch<React.SetStateAction<WorkflowAutomation | null>>;
  toggleTriggerTestId: string | null;
  setToggleTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  cancelPendingTarget: WorkflowAutomation | null;
  setCancelPendingTarget: React.Dispatch<React.SetStateAction<WorkflowAutomation | null>>;
  cancelPendingTriggerTestId: string | null;
  setCancelPendingTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  deleteTarget: WorkflowAutomation | null;
  setDeleteTarget: React.Dispatch<React.SetStateAction<WorkflowAutomation | null>>;
  deleteTriggerTestId: string | null;
  setDeleteTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  setIsMutating: React.Dispatch<React.SetStateAction<boolean>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  createAction: (
    input: CreateAutomationInput,
  ) => Promise<AutomationActionResult<WorkflowAutomation>>;
  updateAction: (
    input: UpdateAutomationActionInput,
  ) => Promise<AutomationActionResult<WorkflowAutomation>>;
  deleteAction: (input: {
    id: string;
  }) => Promise<AutomationActionResult<{ id: string; cancelledRunCount: number }>>;
  pauseAction: (input: { id: string }) => Promise<AutomationActionResult<PauseAutomationResult>>;
  resumeAction: (input: { id: string }) => Promise<AutomationActionResult<ResumeAutomationResult>>;
  cancelPendingAction: (input: {
    id: string;
  }) => Promise<AutomationActionResult<CancelPendingRunsResult>>;
  onDryRun?: (automation: WorkflowAutomation) => void;
  router: { refresh: () => void };
  t: TranslationFunction;
}

/**
 * Pure controller factory for `AutomationsList`.
 */
export function createAutomationsListController(deps: AutomationsListControllerDeps) {
  const stagesById = new Map(deps.stages.map((s) => [s.id, s.name]));
  const findById = (id: string | undefined) =>
    id ? (deps.automations.find((item) => item.id === id) ?? null) : null;

  const formatActionError = (res: { code?: string; cycleStagePath?: string[] }): string => {
    if (res.code === 'CYCLE_DETECTED') {
      return formatCycleDetectedMessage(res, stagesById, deps.t);
    }
    return deps.t(mapAutomationErrorCodeToKey(res.code));
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setSearchQuery(e.target.value);
  };

  const handleStatusChipClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const val = (e.currentTarget.dataset.status ?? 'all') as AutomationStatusFilter;
    deps.setStatusFilter(val);
  };

  const handleCreateClick = () => {
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setEditingRule(null);
    deps.setModalTriggerTestId('create-automation-btn');
    deps.setIsModalOpen(true);
  };

  const handleEditClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setEditingRule(found);
    deps.setModalTriggerTestId(`edit-automation-${found.id}`);
    deps.setIsModalOpen(true);
  };

  const handleDryRunClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.onDryRun?.(found);
  };

  const handleToggleOpenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setToggleTriggerTestId(`toggle-automation-${found.id}`);
    deps.setToggleTarget(found);
  };

  const handleCancelPendingOpenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setCancelPendingTriggerTestId(`cancel-pending-automation-${found.id}`);
    deps.setCancelPendingTarget(found);
  };

  const handleDeleteOpenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);
    deps.setDeleteTriggerTestId(`delete-automation-${found.id}`);
    deps.setDeleteTarget(found);
  };

  const handleCloseModal = () => {
    deps.setIsModalOpen(false);
    deps.setEditingRule(null);
  };

  const handleCloseToggleDialog = () => {
    deps.setToggleTarget(null);
  };

  const handleToggleDialogOpenChange = (open: boolean) => {
    if (!open) deps.setToggleTarget(null);
  };

  const handleToggleDialogCloseAutoFocus = (e: Event) => {
    restoreAutomationFocusByTestId(e, deps.toggleTriggerTestId);
  };

  const handleCloseCancelPendingDialog = () => {
    deps.setCancelPendingTarget(null);
  };

  const handleCancelPendingDialogOpenChange = (open: boolean) => {
    if (!open) deps.setCancelPendingTarget(null);
  };

  const handleCancelPendingDialogCloseAutoFocus = (e: Event) => {
    restoreAutomationFocusByTestId(e, deps.cancelPendingTriggerTestId);
  };

  const handleCloseDeleteDialog = () => {
    deps.setDeleteTarget(null);
  };

  const handleDeleteDialogOpenChange = (open: boolean) => {
    if (!open) deps.setDeleteTarget(null);
  };

  const handleDeleteDialogCloseAutoFocus = (e: Event) => {
    restoreAutomationFocusByTestId(e, deps.deleteTriggerTestId);
  };

  const confirmToggleRule = async () => {
    const target = deps.toggleTarget;
    if (!target) return;
    deps.setIsMutating(true);
    deps.setErrorMessage(null);

    try {
      if (target.isEnabled) {
        const res = await deps.pauseAction({ id: target.id });
        if (res.success) {
          deps.setAutomations((prev) =>
            prev.map((item) => (item.id === target.id ? res.data.automation : item)),
          );
          deps.setStatusMessage(deps.t('list.pausedSuccess', { count: res.data.heldRunCount }));
          deps.router.refresh();
        } else {
          deps.setErrorMessage(formatActionError(res));
        }
      } else {
        const res = await deps.resumeAction({ id: target.id });
        if (res.success) {
          deps.setAutomations((prev) =>
            prev.map((item) => (item.id === target.id ? res.data.automation : item)),
          );
          if (res.data.staleSkippedCount > 0) {
            deps.setPendingCounts((prev) => {
              const nextEntries = Object.entries(prev).map(([k, v]) =>
                k === target.id ? [k, Math.max(0, v - res.data.staleSkippedCount)] : [k, v],
              );
              return Object.fromEntries(nextEntries) as Record<string, number>;
            });
            deps.setStatusMessage(
              deps.t('list.resumedWithStaleSuccess', {
                resumed: res.data.resumedRunCount,
                stale: res.data.staleSkippedCount,
              }),
            );
          } else {
            deps.setStatusMessage(
              deps.t('list.resumedSuccess', { count: res.data.resumedRunCount }),
            );
          }
          deps.router.refresh();
        } else {
          deps.setErrorMessage(formatActionError(res));
        }
      }
      deps.setToggleTarget(null);
    } catch {
      deps.setToggleTarget(null);
      deps.setErrorMessage(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsMutating(false);
    }
  };

  const handleConfirmToggleClick = () => {
    void confirmToggleRule();
  };

  const confirmCancelPendingRuns = async () => {
    const target = deps.cancelPendingTarget;
    if (!target) return;
    deps.setIsMutating(true);
    deps.setErrorMessage(null);

    try {
      const res = await deps.cancelPendingAction({ id: target.id });
      if (res.success) {
        deps.setPendingCounts((prev) => ({
          ...prev,
          [target.id]: 0,
        }));
        deps.setStatusMessage(
          deps.t('list.cancelledPendingSuccess', { count: res.data.cancelledRunCount }),
        );
        deps.router.refresh();
      } else {
        deps.setErrorMessage(formatActionError(res));
      }
      deps.setCancelPendingTarget(null);
    } catch {
      deps.setCancelPendingTarget(null);
      deps.setErrorMessage(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsMutating(false);
    }
  };

  const handleConfirmCancelPendingClick = () => {
    void confirmCancelPendingRuns();
  };

  const confirmDeleteRule = async () => {
    const target = deps.deleteTarget;
    if (!target) return;
    deps.setIsMutating(true);
    deps.setErrorMessage(null);

    try {
      const res = await deps.deleteAction({ id: target.id });
      if (res.success) {
        deps.setAutomations((prev) => prev.filter((item) => item.id !== target.id));
        deps.setStatusMessage(deps.t('list.deletedSuccess'));
        deps.router.refresh();
      } else {
        deps.setErrorMessage(formatActionError(res));
      }
      deps.setDeleteTarget(null);
    } catch {
      deps.setDeleteTarget(null);
      deps.setErrorMessage(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsMutating(false);
    }
  };

  const handleConfirmDeleteClick = () => {
    void confirmDeleteRule();
  };

  const handleSaveRule = async (
    formData: AutomationRuleFormData,
    existingId?: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    deps.setErrorMessage(null);
    deps.setStatusMessage(null);

    try {
      if (existingId) {
        const res = await deps.updateAction(buildUpdateAutomationPayload(existingId, formData));
        if (res.success) {
          deps.setAutomations((prev) =>
            prev
              .map((item) => (item.id === res.data.id ? res.data : item))
              .sort((a, b) => a.name.localeCompare(b.name)),
          );
          deps.setIsModalOpen(false);
          deps.setEditingRule(null);
          deps.setStatusMessage(deps.t('list.savedSuccess'));
          deps.router.refresh();
          return { ok: true };
        }
        return { ok: false, error: formatActionError(res) };
      }

      const res = await deps.createAction(buildCreateAutomationPayload(formData));
      if (res.success) {
        deps.setAutomations((prev) =>
          [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
        );
        deps.setIsModalOpen(false);
        deps.setEditingRule(null);
        deps.setStatusMessage(deps.t('list.savedSuccess'));
        deps.router.refresh();
        return { ok: true };
      }
      return { ok: false, error: formatActionError(res) };
    } catch {
      return { ok: false, error: deps.t('errors.INTERNAL_ERROR') };
    }
  };

  return {
    handleSearchChange,
    handleStatusChipClick,
    handleCreateClick,
    handleEditClick,
    handleDryRunClick,
    handleToggleOpenClick,
    handleCancelPendingOpenClick,
    handleDeleteOpenClick,
    handleCloseModal,
    handleCloseToggleDialog,
    handleToggleDialogOpenChange,
    handleToggleDialogCloseAutoFocus,
    handleCloseCancelPendingDialog,
    handleCancelPendingDialogOpenChange,
    handleCancelPendingDialogCloseAutoFocus,
    handleCloseDeleteDialog,
    handleDeleteDialogOpenChange,
    handleDeleteDialogCloseAutoFocus,
    confirmToggleRule,
    handleConfirmToggleClick,
    confirmCancelPendingRuns,
    handleConfirmCancelPendingClick,
    confirmDeleteRule,
    handleConfirmDeleteClick,
    handleSaveRule,
  };
}

export interface AutomationRuleModalControllerDeps {
  rule: WorkflowAutomation | null;
  formData: AutomationRuleFormData;
  setFormData: React.Dispatch<React.SetStateAction<AutomationRuleFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<AutomationFormErrors>>;
  setActionErrors: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  setIsSubmitting: React.Dispatch<React.SetStateAction<boolean>>;
  setErrorTriggerCount?: React.Dispatch<React.SetStateAction<number>>;
  stages: readonly AutomationStageOption[];
  emailTemplates: readonly AutomationEmailTemplateOption[];
  onClose: () => void;
  onSave: (
    formData: AutomationRuleFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  t: TranslationFunction;
}

function clearFormErrorKey(
  prev: AutomationFormErrors,
  key: AutomationErrorKey,
): AutomationFormErrors {
  return Object.fromEntries(
    Object.entries(prev).filter(([k, v]) => k !== key && k !== 'form' && v !== ''),
  );
}

function clearActionErrorAt(prev: Record<number, string>, index: number): Record<number, string> {
  return Object.fromEntries(Object.entries(prev).filter(([k]) => Number(k) !== index));
}

/**
 * Pure controller factory for `AutomationRuleModal`.
 */
export function createAutomationRuleModalController(deps: AutomationRuleModalControllerDeps) {
  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, name: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'name'));
  };

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, description: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'description'));
  };

  const handleProjectTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value as AutomationProjectType | '';
    deps.setFormData((prev) => ({ ...prev, projectTypeFilter: val }));
  };

  const handleIsEnabledChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({ ...prev, isEnabled: checked }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'form'));
  };

  const handleTriggerTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const triggerType = e.target.value as AutomationTriggerType;
    const defaults = createDefaultTriggerConfig(triggerType, deps.stages);

    deps.setFormData((prev) => {
      const next: AutomationRuleFormData = {
        ...prev,
        triggerType,
      };
      if (triggerType === 'stage_changed') {
        const cfg = defaults as { fromStageId?: string | null; toStageId: string };
        next.fromStageId = cfg.fromStageId ?? '';
        next.toStageId = cfg.toStageId;
      } else if (triggerType === 'days_before_shoot' || triggerType === 'days_after_shoot') {
        const cfg = defaults as {
          offsetDays: number;
          sendTimeLocal: string;
          primaryShootOnly?: boolean;
        };
        next.offsetDays = String(cfg.offsetDays);
        next.sendTimeLocal = cfg.sendTimeLocal;
        next.primaryShootOnly = cfg.primaryShootOnly ?? true;
      } else if (triggerType === 'document_signed') {
        next.contractTemplateId = '';
      } else if (triggerType === 'questionnaire_completed') {
        next.questionnaireTemplateId = '';
      } else {
        next.contractTemplateId = '';
        next.questionnaireTemplateId = '';
      }
      return next;
    });
    deps.setErrors({});
  };

  const handleFromStageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, fromStageId: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'fromStageId'));
  };

  const handleToStageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, toStageId: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'toStageId'));
  };

  const handleOffsetDaysChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, offsetDays: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'offsetDays'));
  };

  const handleSendTimeLocalChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, sendTimeLocal: val }));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'sendTimeLocal'));
  };

  const handlePrimaryShootOnlyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({ ...prev, primaryShootOnly: checked }));
  };

  const handleContractTemplateChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, contractTemplateId: val }));
  };

  const handleQuestionnaireTemplateChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    deps.setFormData((prev) => ({ ...prev, questionnaireTemplateId: val }));
  };

  const handleAddActionClick = () => {
    const newAction = createDefaultActionDraft('send_email', {
      emailTemplates: deps.emailTemplates,
      stages: deps.stages,
    });
    deps.setFormData((prev) => ({
      ...prev,
      actions: addAutomationAction(prev.actions, newAction),
    }));
  };

  const handleRemoveActionClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    deps.setFormData((prev) => ({
      ...prev,
      actions: removeAutomationAction(prev.actions, index),
    }));
    deps.setActionErrors({});
  };

  const handleMoveActionUpClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    deps.setFormData((prev) => ({
      ...prev,
      actions: moveAutomationActionUp(prev.actions, index),
    }));
    deps.setActionErrors({});
  };

  const handleMoveActionDownClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    deps.setFormData((prev) => ({
      ...prev,
      actions: moveAutomationActionDown(prev.actions, index),
    }));
    deps.setActionErrors({});
  };

  const handleActionTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const nextType = e.currentTarget.value as AutomationActionConfig['type'];
    const replacement = createDefaultActionDraft(nextType, {
      emailTemplates: deps.emailTemplates,
      stages: deps.stages,
    });
    deps.setFormData((prev) => ({
      ...prev,
      actions: updateAutomationActionAt(prev.actions, index, replacement),
    }));
    deps.setActionErrors((prev) => clearActionErrorAt(prev, index));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'form'));
  };

  const handleActionTemplateChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const templateId = e.currentTarget.value;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'send_email') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, templateId }),
      };
    });
    deps.setActionErrors((prev) => clearActionErrorAt(prev, index));
  };

  const handleActionRecipientChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const recipientMode = e.currentTarget.value as AutomationRecipientMode;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'send_email') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, recipientMode }),
      };
    });
  };

  const handleActionTaskTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const title = e.currentTarget.value;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'create_task') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, title }),
      };
    });
    deps.setActionErrors((prev) => clearActionErrorAt(prev, index));
  };

  const handleActionTaskStageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const stageId = e.currentTarget.value;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'create_task') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, stageId }),
      };
    });
  };

  const handleActionTaskDueChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const dueOffsetDays = e.currentTarget.value;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'create_task') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, dueOffsetDays }),
      };
    });
    deps.setActionErrors((prev) => clearActionErrorAt(prev, index));
  };

  const handleActionTargetStageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const index = Number(e.currentTarget.dataset.index);
    const targetStageId = e.currentTarget.value;
    deps.setFormData((prev) => {
      const current = prev.actions.at(index);
      if (current?.type !== 'move_stage') return prev;
      return {
        ...prev,
        actions: updateAutomationActionAt(prev.actions, index, { ...current, targetStageId }),
      };
    });
    deps.setActionErrors((prev) => clearActionErrorAt(prev, index));
    deps.setErrors((prev) => clearFormErrorKey(prev, 'form'));
  };

  const submitForm = async () => {
    const { formErrors, actionErrors } = validateAutomationRuleForm(deps.formData, deps.t);
    if (Object.keys(formErrors).length > 0 || Object.keys(actionErrors).length > 0) {
      deps.setErrors(formErrors);
      deps.setActionErrors(actionErrors);
      deps.setErrorTriggerCount?.((prev) => prev + 1);
      return;
    }

    deps.setErrors({});
    deps.setActionErrors({});
    deps.setIsSubmitting(true);
    try {
      const res = await deps.onSave(deps.formData, deps.rule?.id);
      if (!res.ok) {
        deps.setErrors({
          form: res.error ?? deps.t('errors.INTERNAL_ERROR'),
        });
        deps.setErrorTriggerCount?.((prev) => prev + 1);
      }
    } finally {
      deps.setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitForm();
  };

  return {
    handleNameChange,
    handleDescriptionChange,
    handleProjectTypeChange,
    handleIsEnabledChange,
    handleTriggerTypeChange,
    handleFromStageChange,
    handleToStageChange,
    handleOffsetDaysChange,
    handleSendTimeLocalChange,
    handlePrimaryShootOnlyChange,
    handleContractTemplateChange,
    handleQuestionnaireTemplateChange,
    handleAddActionClick,
    handleRemoveActionClick,
    handleMoveActionUpClick,
    handleMoveActionDownClick,
    handleActionTypeChange,
    handleActionTemplateChange,
    handleActionRecipientChange,
    handleActionTaskTitleChange,
    handleActionTaskStageChange,
    handleActionTaskDueChange,
    handleActionTargetStageChange,
    submitForm,
    handleSubmit,
  };
}
