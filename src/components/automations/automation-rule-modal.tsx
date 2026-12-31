'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle, ArrowDown, ArrowUp, Info, Plus, Trash2 } from 'lucide-react';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_PROJECT_TYPES,
  AUTOMATION_RECIPIENT_MODES,
} from '@/server/automations/schema';
import {
  MAX_AUTOMATION_ACTIONS,
  createAutomationDialogHandlers,
  createAutomationRuleModalController,
  initialAutomationRuleFormData,
  scrollErrorBannerIntoView,
  type AutomationEmailTemplateOption,
  type AutomationFormErrors,
  type AutomationRuleFormData,
  type AutomationStageOption,
  type AutomationTemplateOption,
} from './automations-helpers';

export interface AutomationRuleModalProps {
  rule: WorkflowAutomation | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  stages: readonly AutomationStageOption[];
  emailTemplates: readonly AutomationEmailTemplateOption[];
  contractTemplates: readonly AutomationTemplateOption[];
  questionnaireTemplates: readonly AutomationTemplateOption[];
  initialErrors?: AutomationFormErrors;
  initialActionErrors?: Record<number, string>;
  onClose: () => void;
  onSave: (
    formData: AutomationRuleFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
}

interface RuleFormProps {
  rule: WorkflowAutomation | null;
  stages: readonly AutomationStageOption[];
  emailTemplates: readonly AutomationEmailTemplateOption[];
  contractTemplates: readonly AutomationTemplateOption[];
  questionnaireTemplates: readonly AutomationTemplateOption[];
  initialErrors?: AutomationFormErrors;
  initialActionErrors?: Record<number, string>;
  onClose: () => void;
  onSave: (
    formData: AutomationRuleFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
}

function AutomationRuleForm({
  rule,
  stages,
  emailTemplates,
  contractTemplates,
  questionnaireTemplates,
  initialErrors,
  initialActionErrors,
  onClose,
  onSave,
}: RuleFormProps) {
  const t = useTranslations('automations');

  const [formData, setFormData] = React.useState<AutomationRuleFormData>(() =>
    initialAutomationRuleFormData(rule, { stages, emailTemplates }),
  );
  const [errors, setErrors] = React.useState<AutomationFormErrors>(initialErrors ?? {});
  const [actionErrors, setActionErrors] = React.useState<Record<number, string>>(
    initialActionErrors ?? {},
  );
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorTriggerCount, setErrorTriggerCount] = React.useState(0);
  const errorAlertRef = React.useRef<HTMLDivElement | null>(null);

  const controller = createAutomationRuleModalController({
    rule,
    formData,
    setFormData,
    setErrors,
    setActionErrors,
    setIsSubmitting,
    setErrorTriggerCount,
    stages,
    emailTemplates,
    onClose,
    onSave,
    t,
  });

  const actionErrorsMap = new Map<number, string>(
    Object.entries(actionErrors).map(([k, v]) => [Number(k), v]),
  );
  const fieldErrorCount =
    Object.entries(errors).filter(([k, v]) => k !== 'form' && Boolean(v)).length +
    actionErrorsMap.size;

  React.useEffect(() => {
    if (errorTriggerCount > 0 && (errors.form || fieldErrorCount > 0)) {
      scrollErrorBannerIntoView(errorAlertRef.current);
    }
  }, [errors.form, fieldErrorCount, errorTriggerCount]);

  return (
    <>
      <DialogHeader className="pr-10 text-left">
        <DialogTitle className="text-xl font-bold text-foreground">
          {rule ? t('modal.editTitle') : t('modal.createTitle')}
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {t('modal.description')}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={controller.handleSubmit} noValidate className="space-y-5 mt-2 min-w-0">
        {errors.form && (
          <div
            ref={errorAlertRef}
            role="alert"
            data-testid="automation-modal-error-banner"
            className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words min-w-0">{errors.form}</span>
          </div>
        )}

        {!errors.form && fieldErrorCount > 0 && (
          <div
            ref={errorAlertRef}
            role="alert"
            data-testid="automation-modal-validation-summary"
            className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{t('modal.validationSummary', { count: fieldErrorCount })}</span>
          </div>
        )}

        {/* Rule Metadata */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="min-w-0">
            <label
              htmlFor="automation-rule-name"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('modal.nameLabel')}{' '}
              <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="automation-rule-name"
              type="text"
              required
              data-testid="automation-name-input"
              value={formData.name}
              onChange={controller.handleNameChange}
              placeholder={t('modal.namePlaceholder')}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'automation-name-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.name && (
              <p
                id="automation-name-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.name}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <label
              htmlFor="automation-project-type"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('modal.projectTypeLabel')}
            </label>
            <select
              id="automation-project-type"
              data-testid="automation-project-type-select"
              value={formData.projectTypeFilter}
              onChange={controller.handleProjectTypeChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            >
              <option value="">{t('projectTypes.all')}</option>
              {AUTOMATION_PROJECT_TYPES.map((pt) => (
                <option key={pt} value={pt}>
                  {t(`projectTypes.${pt}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 min-w-0">
            <label
              htmlFor="automation-rule-description"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('modal.descriptionLabel')}
            </label>
            <input
              id="automation-rule-description"
              type="text"
              data-testid="automation-description-input"
              value={formData.description}
              onChange={controller.handleDescriptionChange}
              placeholder={t('modal.descriptionPlaceholder')}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? 'automation-description-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.description && (
              <p
                id="automation-description-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.description}
              </p>
            )}
          </div>
        </div>

        {/* Enable Immediately Checkbox (>= 44px height) */}
        <label
          htmlFor="automation-rule-enabled"
          className="flex items-start gap-3 rounded-md border border-input p-3 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
        >
          <input
            id="automation-rule-enabled"
            type="checkbox"
            data-testid="automation-enabled-checkbox"
            checked={formData.isEnabled}
            onChange={controller.handleIsEnabledChange}
            className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring shrink-0"
          />
          <span className="text-sm font-medium text-foreground block min-w-0">
            {t('modal.enabledLabel')}
            <span className="block text-xs font-normal text-muted-foreground mt-0.5">
              {t('modal.enabledHelp')}
            </span>
          </span>
        </label>

        {/* Trigger Configuration */}
        <fieldset className="space-y-3 rounded-lg border border-border p-3 sm:p-4 bg-muted/10 min-w-0">
          <legend className="px-1 text-sm font-semibold text-foreground">
            {t('modal.triggerSectionTitle')}
          </legend>

          <div>
            <label
              htmlFor="automation-trigger-type"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('modal.triggerTypeLabel')}
            </label>
            <select
              id="automation-trigger-type"
              data-testid="automation-trigger-type-select"
              value={formData.triggerType}
              onChange={controller.handleTriggerTypeChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            >
              {AUTOMATION_TRIGGER_TYPES.map((tt) => (
                <option key={tt} value={tt}>
                  {t(`triggers.${tt}`)}
                </option>
              ))}
            </select>
          </div>

          {formData.triggerType === 'stage_changed' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label
                  htmlFor="automation-from-stage"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {t('modal.fromStageLabel')}
                </label>
                <select
                  id="automation-from-stage"
                  data-testid="automation-from-stage-select"
                  value={formData.fromStageId}
                  onChange={controller.handleFromStageChange}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                >
                  <option value="">{t('modal.anyStageOption')}</option>
                  {stages.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor="automation-to-stage"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {t('modal.toStageLabel')}{' '}
                  <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                    *
                  </span>
                </label>
                <select
                  id="automation-to-stage"
                  data-testid="automation-to-stage-select"
                  value={formData.toStageId}
                  onChange={controller.handleToStageChange}
                  aria-invalid={Boolean(errors.toStageId)}
                  aria-describedby={errors.toStageId ? 'automation-to-stage-error' : undefined}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                >
                  <option value="">{t('modal.selectStageOption')}</option>
                  {stages.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
                {errors.toStageId && (
                  <p
                    id="automation-to-stage-error"
                    role="alert"
                    className="text-xs text-red-600 dark:text-red-400 mt-1"
                  >
                    {errors.toStageId}
                  </p>
                )}
              </div>
            </div>
          )}

          {(formData.triggerType === 'days_before_shoot' ||
            formData.triggerType === 'days_after_shoot') && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label
                    htmlFor="automation-offset-days"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('modal.offsetDaysLabel')}{' '}
                    <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="automation-offset-days"
                    type="number"
                    min={1}
                    max={365}
                    data-testid="automation-offset-days-input"
                    value={formData.offsetDays}
                    onChange={controller.handleOffsetDaysChange}
                    aria-invalid={Boolean(errors.offsetDays)}
                    aria-describedby={
                      errors.offsetDays ? 'automation-offset-days-error' : undefined
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                  />
                  {errors.offsetDays && (
                    <p
                      id="automation-offset-days-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.offsetDays}
                    </p>
                  )}
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="automation-send-time"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('modal.sendTimeLocalLabel')}{' '}
                    <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="automation-send-time"
                    type="time"
                    data-testid="automation-send-time-input"
                    value={formData.sendTimeLocal}
                    onChange={controller.handleSendTimeLocalChange}
                    aria-invalid={Boolean(errors.sendTimeLocal)}
                    aria-describedby={
                      errors.sendTimeLocal
                        ? 'automation-send-time-error'
                        : 'automation-send-time-help'
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                  />
                  {errors.sendTimeLocal ? (
                    <p
                      id="automation-send-time-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.sendTimeLocal}
                    </p>
                  ) : (
                    <p
                      id="automation-send-time-help"
                      className="text-xs text-muted-foreground mt-1"
                    >
                      {t('modal.sendTimeHelp')}
                    </p>
                  )}
                </div>
              </div>

              <label
                htmlFor="automation-primary-shoot-only"
                className="flex items-start gap-3 rounded-md border border-input bg-background p-3 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
              >
                <input
                  id="automation-primary-shoot-only"
                  type="checkbox"
                  data-testid="automation-primary-shoot-only-checkbox"
                  checked={formData.primaryShootOnly}
                  onChange={controller.handlePrimaryShootOnlyChange}
                  className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring shrink-0"
                />
                <span className="text-sm font-medium text-foreground block min-w-0">
                  {t('modal.primaryShootOnlyLabel')}
                  <span className="block text-xs font-normal text-muted-foreground mt-0.5">
                    {t('modal.primaryShootOnlyHelp')}
                  </span>
                </span>
              </label>
            </div>
          )}

          {formData.triggerType === 'document_signed' && (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="automation-contract-template"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {t('modal.contractTemplateLabel')}
                </label>
                <select
                  id="automation-contract-template"
                  data-testid="automation-contract-template-select"
                  value={formData.contractTemplateId}
                  onChange={controller.handleContractTemplateChange}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                >
                  <option value="">{t('modal.anyContractTemplateOption')}</option>
                  {contractTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </div>

              <div
                role="note"
                data-testid="automation-document-signed-note"
                className="flex items-start gap-2 rounded-md border border-border bg-background p-3 text-xs text-muted-foreground"
              >
                <Info className="h-4 w-4 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
                <div className="space-y-0.5 min-w-0">
                  <p className="font-semibold text-foreground">
                    {t('modal.documentSignedNoteTitle')}
                  </p>
                  <p className="break-words">{t('modal.documentSignedNoteBody')}</p>
                </div>
              </div>
            </div>
          )}

          {formData.triggerType === 'questionnaire_completed' && (
            <div>
              <label
                htmlFor="automation-questionnaire-template"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('modal.questionnaireTemplateLabel')}
              </label>
              <select
                id="automation-questionnaire-template"
                data-testid="automation-questionnaire-template-select"
                value={formData.questionnaireTemplateId}
                onChange={controller.handleQuestionnaireTemplateChange}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
              >
                <option value="">{t('modal.anyQuestionnaireTemplateOption')}</option>
                {questionnaireTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </fieldset>

        {/* Ordered Actions Builder (1..5) */}
        <fieldset className="space-y-3 rounded-lg border border-border p-3 sm:p-4 bg-muted/10 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <legend className="text-sm font-semibold text-foreground">
                {t('modal.actionsSectionTitle')}
              </legend>
              <p className="text-xs text-muted-foreground">
                {t('modal.actionsLimitHint', { count: formData.actions.length })}
              </p>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="automation-add-action-btn"
              disabled={formData.actions.length >= MAX_AUTOMATION_ACTIONS}
              onClick={controller.handleAddActionClick}
              className="w-full sm:w-auto min-h-[36px] gap-1.5"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('modal.addActionButton')}</span>
            </Button>
          </div>

          {errors.actions && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {errors.actions}
            </p>
          )}

          <div className="space-y-3">
            {formData.actions.map((action, index) => {
              const rowError = actionErrorsMap.get(index);
              const errorId = `automation-action-${String(index)}-error`;

              return (
                <div
                  key={index}
                  data-testid={`automation-action-item-${String(index)}`}
                  className="rounded-md border border-border bg-background p-3 space-y-3 min-w-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {t('modal.actionItemHeading', { index: index + 1 })}
                    </span>

                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title={t('modal.moveUpAria', { index: index + 1 })}
                        data-testid={`automation-action-move-up-${String(index)}`}
                        data-index={index}
                        disabled={index === 0}
                        onClick={controller.handleMoveActionUpClick}
                        className="min-h-[36px] min-w-[36px] px-2"
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">
                          {t('modal.moveUpAria', { index: index + 1 })}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title={t('modal.moveDownAria', { index: index + 1 })}
                        data-testid={`automation-action-move-down-${String(index)}`}
                        data-index={index}
                        disabled={index === formData.actions.length - 1}
                        onClick={controller.handleMoveActionDownClick}
                        className="min-h-[36px] min-w-[36px] px-2"
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">
                          {t('modal.moveDownAria', { index: index + 1 })}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title={t('modal.removeActionAria', { index: index + 1 })}
                        data-testid={`automation-action-remove-${String(index)}`}
                        data-index={index}
                        disabled={formData.actions.length <= 1}
                        onClick={controller.handleRemoveActionClick}
                        className="min-h-[36px] min-w-[36px] px-2 text-red-600 dark:text-red-400 hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">
                          {t('modal.removeActionAria', { index: index + 1 })}
                        </span>
                      </Button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor={`automation-action-type-${String(index)}`}
                      className="block text-xs font-medium text-foreground mb-1"
                    >
                      {t('modal.actionTypeLabel')}
                    </label>
                    <select
                      id={`automation-action-type-${String(index)}`}
                      data-testid={`automation-action-type-${String(index)}`}
                      data-index={index}
                      value={action.type}
                      onChange={controller.handleActionTypeChange}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                    >
                      <option value="send_email">{t('modal.actionTypes.send_email')}</option>
                      <option value="create_task">{t('modal.actionTypes.create_task')}</option>
                      <option value="move_stage">{t('modal.actionTypes.move_stage')}</option>
                    </select>
                  </div>

                  {action.type === 'send_email' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <label
                          htmlFor={`automation-action-template-${String(index)}`}
                          className="block text-xs font-medium text-foreground mb-1"
                        >
                          {t('modal.emailTemplateLabel')}
                        </label>
                        <select
                          id={`automation-action-template-${String(index)}`}
                          data-testid={`automation-action-template-${String(index)}`}
                          data-index={index}
                          value={action.templateId}
                          onChange={controller.handleActionTemplateChange}
                          aria-invalid={Boolean(rowError)}
                          aria-describedby={rowError ? errorId : undefined}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                        >
                          <option value="">{t('modal.selectTemplateOption')}</option>
                          {emailTemplates
                            .filter((tpl) => tpl.isActive || tpl.id === action.templateId)
                            .map((tpl) => (
                              <option key={tpl.id} value={tpl.id}>
                                {tpl.isActive
                                  ? tpl.name
                                  : `${tpl.name} ${t('modal.archivedTemplateSuffix')}`}
                              </option>
                            ))}
                        </select>
                      </div>

                      <div className="min-w-0">
                        <label
                          htmlFor={`automation-action-recipient-${String(index)}`}
                          className="block text-xs font-medium text-foreground mb-1"
                        >
                          {t('modal.recipientModeLabel')}
                        </label>
                        <select
                          id={`automation-action-recipient-${String(index)}`}
                          data-testid={`automation-action-recipient-${String(index)}`}
                          data-index={index}
                          value={action.recipientMode}
                          onChange={controller.handleActionRecipientChange}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                        >
                          {AUTOMATION_RECIPIENT_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {t(`recipientModes.${mode}`)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {action.type === 'create_task' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-3 min-w-0">
                        <label
                          htmlFor={`automation-action-task-title-${String(index)}`}
                          className="block text-xs font-medium text-foreground mb-1"
                        >
                          {t('modal.taskTitleLabel')}
                        </label>
                        <input
                          id={`automation-action-task-title-${String(index)}`}
                          type="text"
                          data-testid={`automation-action-task-title-${String(index)}`}
                          data-index={index}
                          value={action.title}
                          onChange={controller.handleActionTaskTitleChange}
                          placeholder={t('modal.taskTitlePlaceholder')}
                          aria-invalid={Boolean(rowError)}
                          aria-describedby={rowError ? errorId : undefined}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                        />
                      </div>

                      <div className="sm:col-span-2 min-w-0">
                        <label
                          htmlFor={`automation-action-task-stage-${String(index)}`}
                          className="block text-xs font-medium text-foreground mb-1"
                        >
                          {t('modal.taskStageLabel')}
                        </label>
                        <select
                          id={`automation-action-task-stage-${String(index)}`}
                          data-testid={`automation-action-task-stage-${String(index)}`}
                          data-index={index}
                          value={action.stageId}
                          onChange={controller.handleActionTaskStageChange}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                        >
                          <option value="">{t('modal.noStageOption')}</option>
                          {stages.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="min-w-0">
                        <label
                          htmlFor={`automation-action-task-due-${String(index)}`}
                          className="block text-xs font-medium text-foreground mb-1"
                        >
                          {t('modal.taskDueOffsetLabel')}
                        </label>
                        <input
                          id={`automation-action-task-due-${String(index)}`}
                          type="number"
                          min={-365}
                          max={365}
                          data-testid={`automation-action-task-due-${String(index)}`}
                          data-index={index}
                          value={action.dueOffsetDays}
                          onChange={controller.handleActionTaskDueChange}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                        />
                        <p className="text-[11px] text-muted-foreground mt-1">
                          {t('modal.taskDueOffsetHelp')}
                        </p>
                      </div>
                    </div>
                  )}

                  {action.type === 'move_stage' && (
                    <div>
                      <label
                        htmlFor={`automation-action-target-stage-${String(index)}`}
                        className="block text-xs font-medium text-foreground mb-1"
                      >
                        {t('modal.targetStageLabel')}
                      </label>
                      <select
                        id={`automation-action-target-stage-${String(index)}`}
                        data-testid={`automation-action-target-stage-${String(index)}`}
                        data-index={index}
                        value={action.targetStageId}
                        onChange={controller.handleActionTargetStageChange}
                        aria-invalid={Boolean(rowError)}
                        aria-describedby={rowError ? errorId : undefined}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                      >
                        <option value="">{t('modal.selectStageOption')}</option>
                        {stages.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {rowError && (
                    <p id={errorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
                      {rowError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>

        <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t">
          <Button
            type="button"
            variant="outline"
            data-testid="cancel-automation-modal-btn"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-full sm:w-auto min-h-[40px]"
          >
            {t('modal.cancelButton')}
          </Button>
          <Button
            type="submit"
            data-testid="save-automation-modal-btn"
            disabled={isSubmitting}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
          >
            {isSubmitting ? t('modal.savingButton') : t('modal.saveButton')}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function AutomationRuleModal({
  rule,
  isOpen,
  triggerTestId,
  stages,
  emailTemplates,
  contractTemplates,
  questionnaireTemplates,
  initialErrors,
  initialActionErrors,
  onClose,
  onSave,
}: AutomationRuleModalProps) {
  const t = useTranslations('automations');
  const dialogHandlers = createAutomationDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="automation-rule-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-3xl max-h-[92vh] overflow-y-auto overflow-x-hidden min-w-0 p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && (
          <AutomationRuleForm
            key={rule?.id ?? 'new'}
            rule={rule}
            stages={stages}
            emailTemplates={emailTemplates}
            contractTemplates={contractTemplates}
            questionnaireTemplates={questionnaireTemplates}
            initialErrors={initialErrors}
            initialActionErrors={initialActionErrors}
            onClose={onClose}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
