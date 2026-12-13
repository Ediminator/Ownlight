'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ArrowUp, ArrowDown, Plus, Trash2 } from 'lucide-react';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import type { QuestionnaireField } from '@/lib/questionnaires/schema';
import {
  BUILDER_PROJECT_TYPE_OPTIONS,
  MIME_TYPE_OPTIONS,
  QUESTIONNAIRE_FIELD_TYPES,
  REPEATABLE_PRESET_OPTIONS,
  REPEATABLE_SUBFIELD_TYPES,
  createQuestionnaireBuilderController,
  createQuestionnaireDialogHandlers,
  getFieldTypeLabelKey,
  initialQuestionnaireTemplateFormData,
  type QuestionnaireFieldType,
  type QuestionnaireTemplateFormData,
  type QuestionnaireTemplateFormErrors,
  type TranslationFunction,
} from './questionnaires-helpers';

export interface QuestionnaireTemplateBuilderModalProps {
  template: QuestionnaireTemplate | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  initialErrors?: QuestionnaireTemplateFormErrors;
  onClose: () => void;
  onSave: (
    payload: QuestionnaireTemplateFormData,
  ) => Promise<{ ok: boolean; error?: string; fields?: string[] }>;
}

function getError(errors: QuestionnaireTemplateFormErrors, key: string): string | undefined {
  return new Map(Object.entries(errors)).get(key);
}

interface BuilderFormProps {
  template: QuestionnaireTemplate | null;
  initialErrors?: QuestionnaireTemplateFormErrors;
  onClose: () => void;
  onSave: (
    payload: QuestionnaireTemplateFormData,
  ) => Promise<{ ok: boolean; error?: string; fields?: string[] }>;
}

function renderFieldSpecificEditor(
  field: QuestionnaireField,
  idx: number,
  errors: QuestionnaireTemplateFormErrors,
  controller: ReturnType<typeof createQuestionnaireBuilderController>,
  t: TranslationFunction,
) {
  const prefix = `field.${String(idx)}`;

  if (field.type === 'section') {
    const titleEnErr = getError(errors, `${prefix}.title_en`);
    const titleDeErr = getError(errors, `${prefix}.title_de`);
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor={`${prefix}-title-en`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.sectionTitleEnLabel')}{' '}
            <span className="text-red-600 dark:text-red-400">*</span>
          </label>
          <input
            id={`${prefix}-title-en`}
            type="text"
            data-testid={`field-title-en-${String(idx)}`}
            data-index={idx}
            data-prop="title_en"
            value={field.title_en}
            onChange={controller.handleFieldTextChange}
            aria-invalid={Boolean(titleEnErr)}
            aria-describedby={titleEnErr ? `${prefix}-title-en-error` : undefined}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
          {titleEnErr && (
            <p
              id={`${prefix}-title-en-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {titleEnErr}
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor={`${prefix}-title-de`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.sectionTitleDeLabel')}{' '}
            <span className="text-red-600 dark:text-red-400">*</span>
          </label>
          <input
            id={`${prefix}-title-de`}
            type="text"
            data-testid={`field-title-de-${String(idx)}`}
            data-index={idx}
            data-prop="title_de"
            value={field.title_de}
            onChange={controller.handleFieldTextChange}
            aria-invalid={Boolean(titleDeErr)}
            aria-describedby={titleDeErr ? `${prefix}-title-de-error` : undefined}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
          {titleDeErr && (
            <p
              id={`${prefix}-title-de-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {titleDeErr}
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor={`${prefix}-desc-en`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.sectionDescEnLabel')}
          </label>
          <input
            id={`${prefix}-desc-en`}
            type="text"
            data-index={idx}
            data-prop="description_en"
            value={field.description_en ?? ''}
            onChange={controller.handleFieldTextChange}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
        </div>
        <div>
          <label
            htmlFor={`${prefix}-desc-de`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.sectionDescDeLabel')}
          </label>
          <input
            id={`${prefix}-desc-de`}
            type="text"
            data-index={idx}
            data-prop="description_de"
            value={field.description_de ?? ''}
            onChange={controller.handleFieldTextChange}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
        </div>
      </div>
    );
  }

  const labelEnErr = getError(errors, `${prefix}.label_en`);
  const labelDeErr = getError(errors, `${prefix}.label_de`);

  return (
    <div className="space-y-3">
      {/* Common Bilingual Label & Help */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor={`${prefix}-label-en`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.labelEnLabel')} <span className="text-red-600 dark:text-red-400">*</span>
          </label>
          <input
            id={`${prefix}-label-en`}
            type="text"
            data-testid={`field-label-en-${String(idx)}`}
            data-index={idx}
            data-prop="label_en"
            value={field.label_en}
            onChange={controller.handleFieldTextChange}
            aria-invalid={Boolean(labelEnErr)}
            aria-describedby={labelEnErr ? `${prefix}-label-en-error` : undefined}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
          {labelEnErr && (
            <p
              id={`${prefix}-label-en-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {labelEnErr}
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor={`${prefix}-label-de`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.labelDeLabel')} <span className="text-red-600 dark:text-red-400">*</span>
          </label>
          <input
            id={`${prefix}-label-de`}
            type="text"
            data-testid={`field-label-de-${String(idx)}`}
            data-index={idx}
            data-prop="label_de"
            value={field.label_de}
            onChange={controller.handleFieldTextChange}
            aria-invalid={Boolean(labelDeErr)}
            aria-describedby={labelDeErr ? `${prefix}-label-de-error` : undefined}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
          {labelDeErr && (
            <p
              id={`${prefix}-label-de-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {labelDeErr}
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor={`${prefix}-help-en`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.helpEnLabel')}
          </label>
          <input
            id={`${prefix}-help-en`}
            type="text"
            data-index={idx}
            data-prop="help_en"
            value={field.help_en ?? ''}
            onChange={controller.handleFieldTextChange}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
        </div>
        <div>
          <label
            htmlFor={`${prefix}-help-de`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.helpDeLabel')}
          </label>
          <input
            id={`${prefix}-help-de`}
            type="text"
            data-index={idx}
            data-prop="help_de"
            value={field.help_de ?? ''}
            onChange={controller.handleFieldTextChange}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
        </div>
      </div>

      {/* Required Checkbox */}
      <div>
        <label className="inline-flex items-center gap-2 min-h-[28px] text-xs font-medium text-foreground cursor-pointer">
          <input
            id={`${prefix}-required`}
            type="checkbox"
            data-testid={`field-required-${String(idx)}`}
            data-index={idx}
            data-prop="required"
            checked={field.required}
            onChange={controller.handleFieldCheckboxChange}
            className="h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
          />
          <span>{t('builder.requiredLabel')}</span>
        </label>
      </div>

      {/* Text Field Config */}
      {(field.type === 'short_text' || field.type === 'long_text') && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div>
            <label
              htmlFor={`${prefix}-maxlength`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('builder.maxLengthLabel')}
            </label>
            <input
              id={`${prefix}-maxlength`}
              type="number"
              min={1}
              max={field.type === 'short_text' ? 500 : 5000}
              data-index={idx}
              data-prop="maxLength"
              value={field.maxLength}
              onChange={controller.handleFieldNumberChange}
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
          </div>
          <div>
            <label
              htmlFor={`${prefix}-placeholder-en`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('builder.placeholderEnLabel')}
            </label>
            <input
              id={`${prefix}-placeholder-en`}
              type="text"
              data-index={idx}
              data-prop="placeholder_en"
              value={field.placeholder_en ?? ''}
              onChange={controller.handleFieldTextChange}
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
          </div>
          <div>
            <label
              htmlFor={`${prefix}-placeholder-de`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('builder.placeholderDeLabel')}
            </label>
            <input
              id={`${prefix}-placeholder-de`}
              type="text"
              data-index={idx}
              data-prop="placeholder_de"
              value={field.placeholder_de ?? ''}
              onChange={controller.handleFieldTextChange}
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
          </div>
        </div>
      )}

      {/* Choice Options Config */}
      {(field.type === 'single_choice' || field.type === 'multi_choice') && (
        <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {t('builder.optionsTitle')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`add-option-${String(idx)}`}
              data-index={idx}
              onClick={controller.handleAddOption}
              className="w-full sm:w-auto min-h-[32px]"
            >
              <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
              <span>{t('builder.addOptionButton')}</span>
            </Button>
          </div>

          {getError(errors, `${prefix}.options`) && (
            <p
              id={`${prefix}-options-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400"
            >
              {getError(errors, `${prefix}.options`)}
            </p>
          )}

          <div>
            <label className="inline-flex items-center gap-2 min-h-[28px] text-xs text-foreground cursor-pointer">
              <input
                id={`${prefix}-allow-other`}
                type="checkbox"
                data-index={idx}
                data-prop="allowOther"
                checked={field.allowOther}
                onChange={controller.handleFieldCheckboxChange}
                className="h-4 w-4 rounded border-input text-primary"
              />
              <span>{t('builder.allowOtherLabel')}</span>
            </label>
          </div>

          {field.type === 'multi_choice' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label
                  htmlFor={`${prefix}-min-sel`}
                  className="block text-xs font-medium text-foreground mb-1"
                >
                  {t('builder.minSelectionsLabel')}
                </label>
                <input
                  id={`${prefix}-min-sel`}
                  type="number"
                  min={0}
                  max={50}
                  data-testid={`field-min-sel-${String(idx)}`}
                  data-index={idx}
                  data-prop="minSelections"
                  value={field.minSelections ?? ''}
                  onChange={controller.handleFieldNumberChange}
                  aria-invalid={Boolean(getError(errors, `${prefix}.minSelections`))}
                  aria-describedby={
                    getError(errors, `${prefix}.minSelections`)
                      ? `${prefix}-min-sel-error`
                      : undefined
                  }
                  className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[34px]"
                />
                {getError(errors, `${prefix}.minSelections`) && (
                  <p
                    id={`${prefix}-min-sel-error`}
                    role="alert"
                    className="text-xs text-red-600 dark:text-red-400 mt-1"
                  >
                    {getError(errors, `${prefix}.minSelections`)}
                  </p>
                )}
              </div>
              <div className="min-w-0">
                <label
                  htmlFor={`${prefix}-max-sel`}
                  className="block text-xs font-medium text-foreground mb-1"
                >
                  {t('builder.maxSelectionsLabel')}
                </label>
                <input
                  id={`${prefix}-max-sel`}
                  type="number"
                  min={1}
                  max={50}
                  data-testid={`field-max-sel-${String(idx)}`}
                  data-index={idx}
                  data-prop="maxSelections"
                  value={field.maxSelections ?? ''}
                  onChange={controller.handleFieldNumberChange}
                  className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[34px]"
                />
              </div>
            </div>
          )}

          <div className="space-y-2">
            {field.options.map((opt, optIdx) => {
              const optValErr = getError(errors, `${prefix}.opt.${String(optIdx)}.value`);
              const optEnErr = getError(errors, `${prefix}.opt.${String(optIdx)}.label_en`);
              const optDeErr = getError(errors, `${prefix}.opt.${String(optIdx)}.label_de`);
              return (
                <div
                  key={`${prefix}-opt-${String(optIdx)}`}
                  className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-start"
                >
                  <div className="min-w-0">
                    <label
                      htmlFor={`${prefix}-opt-${String(optIdx)}-val`}
                      className="block text-[11px] text-muted-foreground mb-0.5"
                    >
                      {t('builder.optionValueLabel')}
                    </label>
                    <input
                      id={`${prefix}-opt-${String(optIdx)}-val`}
                      type="text"
                      data-testid={`field-opt-val-${String(idx)}-${String(optIdx)}`}
                      data-index={idx}
                      data-opt-index={optIdx}
                      data-prop="value"
                      value={opt.value}
                      onChange={controller.handleOptionTextChange}
                      aria-invalid={Boolean(optValErr)}
                      aria-describedby={
                        optValErr ? `${prefix}-opt-${String(optIdx)}-val-error` : undefined
                      }
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[34px]"
                    />
                    {optValErr && (
                      <p
                        id={`${prefix}-opt-${String(optIdx)}-val-error`}
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400 mt-1"
                      >
                        {optValErr}
                      </p>
                    )}
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={`${prefix}-opt-${String(optIdx)}-en`}
                      className="block text-[11px] text-muted-foreground mb-0.5"
                    >
                      {t('builder.optionLabelEn')}
                    </label>
                    <input
                      id={`${prefix}-opt-${String(optIdx)}-en`}
                      type="text"
                      data-testid={`field-opt-en-${String(idx)}-${String(optIdx)}`}
                      data-index={idx}
                      data-opt-index={optIdx}
                      data-prop="label_en"
                      value={opt.label_en}
                      onChange={controller.handleOptionTextChange}
                      aria-invalid={Boolean(optEnErr)}
                      aria-describedby={
                        optEnErr ? `${prefix}-opt-${String(optIdx)}-en-error` : undefined
                      }
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                    />
                    {optEnErr && (
                      <p
                        id={`${prefix}-opt-${String(optIdx)}-en-error`}
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400 mt-1"
                      >
                        {optEnErr}
                      </p>
                    )}
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={`${prefix}-opt-${String(optIdx)}-de`}
                      className="block text-[11px] text-muted-foreground mb-0.5"
                    >
                      {t('builder.optionLabelDe')}
                    </label>
                    <input
                      id={`${prefix}-opt-${String(optIdx)}-de`}
                      type="text"
                      data-testid={`field-opt-de-${String(idx)}-${String(optIdx)}`}
                      data-index={idx}
                      data-opt-index={optIdx}
                      data-prop="label_de"
                      value={opt.label_de}
                      onChange={controller.handleOptionTextChange}
                      aria-invalid={Boolean(optDeErr)}
                      aria-describedby={
                        optDeErr ? `${prefix}-opt-${String(optIdx)}-de-error` : undefined
                      }
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                    />
                    {optDeErr && (
                      <p
                        id={`${prefix}-opt-${String(optIdx)}-de-error`}
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400 mt-1"
                      >
                        {optDeErr}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('builder.removeOptionAria')}
                    data-index={idx}
                    data-opt-index={optIdx}
                    onClick={controller.handleRemoveOption}
                    disabled={field.options.length <= 1}
                    className="h-9 w-9 sm:mt-4 text-red-600 dark:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Date Config */}
      {field.type === 'date' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="min-w-0">
            <label
              htmlFor={`${prefix}-mindate`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('builder.minDateLabel')}
            </label>
            <input
              id={`${prefix}-mindate`}
              type="text"
              placeholder="YYYY-MM-DD"
              data-testid={`field-mindate-${String(idx)}`}
              data-index={idx}
              data-prop="minDate"
              value={field.minDate ?? ''}
              onChange={controller.handleFieldTextChange}
              aria-invalid={Boolean(getError(errors, `${prefix}.minDate`))}
              aria-describedby={
                getError(errors, `${prefix}.minDate`) ? `${prefix}-mindate-error` : undefined
              }
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
            {getError(errors, `${prefix}.minDate`) && (
              <p
                id={`${prefix}-mindate-error`}
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {getError(errors, `${prefix}.minDate`)}
              </p>
            )}
          </div>
          <div className="min-w-0">
            <label
              htmlFor={`${prefix}-maxdate`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('builder.maxDateLabel')}
            </label>
            <input
              id={`${prefix}-maxdate`}
              type="text"
              placeholder="YYYY-MM-DD"
              data-testid={`field-maxdate-${String(idx)}`}
              data-index={idx}
              data-prop="maxDate"
              value={field.maxDate ?? ''}
              onChange={controller.handleFieldTextChange}
              aria-invalid={Boolean(getError(errors, `${prefix}.maxDate`))}
              aria-describedby={
                getError(errors, `${prefix}.maxDate`) ? `${prefix}-maxdate-error` : undefined
              }
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
            {getError(errors, `${prefix}.maxDate`) && (
              <p
                id={`${prefix}-maxdate-error`}
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {getError(errors, `${prefix}.maxDate`)}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Time Config */}
      {field.type === 'time' && (
        <div className="max-w-xs pt-1">
          <label
            htmlFor={`${prefix}-step`}
            className="block text-xs font-medium text-foreground mb-1"
          >
            {t('builder.stepMinutesLabel')}
          </label>
          <input
            id={`${prefix}-step`}
            type="number"
            min={1}
            max={60}
            data-index={idx}
            data-prop="stepMinutes"
            value={field.stepMinutes ?? ''}
            onChange={controller.handleFieldNumberChange}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
          />
        </div>
      )}

      {/* Repeatable Group Config */}
      {field.type === 'repeatable_group' && (
        <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3 min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="min-w-0">
              <label
                htmlFor={`${prefix}-preset`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('builder.presetKindLabel')}
              </label>
              <select
                id={`${prefix}-preset`}
                data-testid={`field-preset-${String(idx)}`}
                data-index={idx}
                value={field.presetKind}
                onChange={controller.handlePresetKindChange}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              >
                {REPEATABLE_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label
                htmlFor={`${prefix}-min-items`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('builder.minItemsLabel')}
              </label>
              <input
                id={`${prefix}-min-items`}
                type="number"
                min={0}
                max={5}
                data-testid={`field-min-items-${String(idx)}`}
                data-index={idx}
                data-prop="minItems"
                value={field.minItems}
                onChange={controller.handleFieldNumberChange}
                aria-invalid={Boolean(getError(errors, `${prefix}.minItems`))}
                aria-describedby={
                  getError(errors, `${prefix}.minItems`) ? `${prefix}-min-items-error` : undefined
                }
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
              {getError(errors, `${prefix}.minItems`) && (
                <p
                  id={`${prefix}-min-items-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {getError(errors, `${prefix}.minItems`)}
                </p>
              )}
            </div>
            <div className="min-w-0">
              <label
                htmlFor={`${prefix}-max-items`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('builder.maxItemsLabel')}
              </label>
              <input
                id={`${prefix}-max-items`}
                type="number"
                min={1}
                max={50}
                data-testid={`field-max-items-${String(idx)}`}
                data-index={idx}
                data-prop="maxItems"
                value={field.maxItems}
                onChange={controller.handleFieldNumberChange}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <span className="text-xs font-semibold text-foreground">
              {t('builder.subFieldsTitle')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`add-subfield-${String(idx)}`}
              data-index={idx}
              data-sub-type="short_text"
              onClick={controller.handleAddSubField}
              className="w-full sm:w-auto min-h-[34px]"
            >
              <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
              <span>{t('builder.addSubFieldButton')}</span>
            </Button>
          </div>

          {getError(errors, `${prefix}.subFields`) && (
            <p
              id={`${prefix}-subfields-error`}
              role="alert"
              className="text-xs text-red-600 dark:text-red-400"
            >
              {getError(errors, `${prefix}.subFields`)}
            </p>
          )}

          <div className="space-y-2">
            {field.subFields.map((sub, subIdx) => {
              const subPrefix = `${prefix}.sub.${String(subIdx)}`;
              const subIdErr = getError(errors, `${subPrefix}.id`);
              const subEnErr = getError(errors, `${subPrefix}.label_en`);
              const subDeErr = getError(errors, `${subPrefix}.label_de`);
              const subOptErr = getError(errors, `${subPrefix}.options`);
              return (
                <div
                  key={`${prefix}-sub-${String(subIdx)}`}
                  className="rounded border border-border bg-background p-2.5 space-y-2 min-w-0"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <div className="min-w-0">
                      <label
                        htmlFor={`${prefix}-sub-${String(subIdx)}-id`}
                        className="block text-[11px] text-muted-foreground mb-0.5"
                      >
                        {t('builder.fieldIdLabel')}
                      </label>
                      <input
                        id={`${prefix}-sub-${String(subIdx)}-id`}
                        type="text"
                        data-testid={`subfield-id-${String(idx)}-${String(subIdx)}`}
                        data-index={idx}
                        data-sub-index={subIdx}
                        data-prop="id"
                        value={sub.id}
                        onChange={controller.handleSubFieldTextChange}
                        aria-invalid={Boolean(subIdErr)}
                        aria-describedby={subIdErr ? `${subPrefix}-id-error` : undefined}
                        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[34px]"
                      />
                      {subIdErr && (
                        <p
                          id={`${subPrefix}-id-error`}
                          role="alert"
                          className="text-xs text-red-600 dark:text-red-400 mt-1"
                        >
                          {subIdErr}
                        </p>
                      )}
                    </div>
                    <div className="min-w-0">
                      <label
                        htmlFor={`${prefix}-sub-${String(subIdx)}-type`}
                        className="block text-[11px] text-muted-foreground mb-0.5"
                      >
                        {t('builder.subFieldTypeLabel')}
                      </label>
                      <select
                        id={`${prefix}-sub-${String(subIdx)}-type`}
                        data-index={idx}
                        data-sub-index={subIdx}
                        value={sub.type}
                        onChange={controller.handleSubFieldTypeChange}
                        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                      >
                        {REPEATABLE_SUBFIELD_TYPES.map((st) => (
                          <option key={st} value={st}>
                            {t(getFieldTypeLabelKey(st))}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="min-w-0">
                      <label
                        htmlFor={`${prefix}-sub-${String(subIdx)}-en`}
                        className="block text-[11px] text-muted-foreground mb-0.5"
                      >
                        {t('builder.labelEnLabel')}
                      </label>
                      <input
                        id={`${prefix}-sub-${String(subIdx)}-en`}
                        type="text"
                        data-testid={`subfield-en-${String(idx)}-${String(subIdx)}`}
                        data-index={idx}
                        data-sub-index={subIdx}
                        data-prop="label_en"
                        value={sub.label_en}
                        onChange={controller.handleSubFieldTextChange}
                        aria-invalid={Boolean(subEnErr)}
                        aria-describedby={subEnErr ? `${subPrefix}-en-error` : undefined}
                        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                      />
                      {subEnErr && (
                        <p
                          id={`${subPrefix}-en-error`}
                          role="alert"
                          className="text-xs text-red-600 dark:text-red-400 mt-1"
                        >
                          {subEnErr}
                        </p>
                      )}
                    </div>
                    <div className="min-w-0">
                      <label
                        htmlFor={`${prefix}-sub-${String(subIdx)}-de`}
                        className="block text-[11px] text-muted-foreground mb-0.5"
                      >
                        {t('builder.labelDeLabel')}
                      </label>
                      <input
                        id={`${prefix}-sub-${String(subIdx)}-de`}
                        type="text"
                        data-testid={`subfield-de-${String(idx)}-${String(subIdx)}`}
                        data-index={idx}
                        data-sub-index={subIdx}
                        data-prop="label_de"
                        value={sub.label_de}
                        onChange={controller.handleSubFieldTextChange}
                        aria-invalid={Boolean(subDeErr)}
                        aria-describedby={subDeErr ? `${subPrefix}-de-error` : undefined}
                        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                      />
                      {subDeErr && (
                        <p
                          id={`${subPrefix}-de-error`}
                          role="alert"
                          className="text-xs text-red-600 dark:text-red-400 mt-1"
                        >
                          {subDeErr}
                        </p>
                      )}
                    </div>
                  </div>
                  {subOptErr && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                      {subOptErr}
                    </p>
                  )}
                  {Object.entries(errors)
                    .filter(([errKey]) => errKey.startsWith(`${subPrefix}.opt.`))
                    .map(([errKey, errMsg]) => (
                      <p
                        key={errKey}
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400"
                      >
                        {errMsg}
                      </p>
                    ))}
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer min-h-[28px]">
                      <input
                        type="checkbox"
                        data-index={idx}
                        data-sub-index={subIdx}
                        checked={sub.required}
                        onChange={controller.handleSubFieldRequiredChange}
                        className="h-4 w-4 rounded border-input text-primary"
                      />
                      <span>{t('builder.requiredLabel')}</span>
                    </label>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.moveSubFieldUpAria')}
                        data-index={idx}
                        data-sub-index={subIdx}
                        onClick={controller.handleMoveSubFieldUp}
                        disabled={subIdx === 0}
                        className="h-8 w-8"
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.moveSubFieldDownAria')}
                        data-index={idx}
                        data-sub-index={subIdx}
                        onClick={controller.handleMoveSubFieldDown}
                        disabled={subIdx === field.subFields.length - 1}
                        className="h-8 w-8"
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.removeSubFieldAria')}
                        data-index={idx}
                        data-sub-index={subIdx}
                        onClick={controller.handleRemoveSubField}
                        disabled={field.subFields.length <= 1}
                        className="h-8 w-8 text-red-600 dark:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* File Upload Config */}
      {field.type === 'file_upload' && (
        <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3 min-w-0">
          <div>
            <span className="block text-xs font-semibold text-foreground mb-2">
              {t('builder.allowedMimeTypesLabel')}
            </span>
            <div className="flex flex-wrap gap-2">
              {MIME_TYPE_OPTIONS.map((opt) => {
                const checked = field.allowedMimeTypes.includes(opt.mime);
                return (
                  <label
                    key={opt.mime}
                    className="inline-flex items-center gap-2 rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground cursor-pointer min-h-[36px]"
                  >
                    <input
                      type="checkbox"
                      data-testid={`field-mime-${String(idx)}-${opt.shortLabel.toLowerCase()}`}
                      data-index={idx}
                      data-mime={opt.mime}
                      checked={checked}
                      onChange={controller.handleMimeCheckboxChange}
                      className="h-4 w-4 rounded border-input text-primary"
                    />
                    <span>{t(opt.labelKey)}</span>
                  </label>
                );
              })}
            </div>
            {getError(errors, `${prefix}.allowedMimeTypes`) && (
              <p
                id={`${prefix}-mime-error`}
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {getError(errors, `${prefix}.allowedMimeTypes`)}
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="min-w-0">
              <label
                htmlFor={`${prefix}-max-files`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('builder.maxFilesLabel')}
              </label>
              <input
                id={`${prefix}-max-files`}
                type="number"
                min={1}
                max={10}
                data-testid={`field-max-files-${String(idx)}`}
                data-index={idx}
                data-prop="maxFiles"
                value={field.maxFiles}
                onChange={controller.handleFieldNumberChange}
                aria-invalid={Boolean(getError(errors, `${prefix}.maxFiles`))}
                aria-describedby={
                  getError(errors, `${prefix}.maxFiles`) ? `${prefix}-max-files-error` : undefined
                }
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
              {getError(errors, `${prefix}.maxFiles`) && (
                <p
                  id={`${prefix}-max-files-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {getError(errors, `${prefix}.maxFiles`)}
                </p>
              )}
            </div>
            <div className="min-w-0">
              <label
                htmlFor={`${prefix}-max-size`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('builder.maxFileSizeMbLabel')}
              </label>
              <input
                id={`${prefix}-max-size`}
                type="number"
                min={1}
                max={10}
                data-testid={`field-max-size-${String(idx)}`}
                data-index={idx}
                data-prop="maxFileSizeMb"
                value={field.maxFileSizeMb}
                onChange={controller.handleFieldNumberChange}
                aria-invalid={Boolean(getError(errors, `${prefix}.maxFileSizeMb`))}
                aria-describedby={
                  getError(errors, `${prefix}.maxFileSizeMb`)
                    ? `${prefix}-max-size-error`
                    : undefined
                }
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
              {getError(errors, `${prefix}.maxFileSizeMb`) && (
                <p
                  id={`${prefix}-max-size-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {getError(errors, `${prefix}.maxFileSizeMb`)}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BuilderForm({ template, initialErrors, onClose, onSave }: BuilderFormProps) {
  const t = useTranslations('settings.questionnaires');
  const [formData, setFormData] = React.useState<QuestionnaireTemplateFormData>(() =>
    initialQuestionnaireTemplateFormData(template),
  );
  const [errors, setErrors] = React.useState<QuestionnaireTemplateFormErrors>(initialErrors ?? {});
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [newFieldType, setNewFieldType] = React.useState<QuestionnaireFieldType>('short_text');
  const [announcement, setAnnouncement] = React.useState('');

  const controller = createQuestionnaireBuilderController({
    formData,
    setFormData,
    setErrors,
    setServerError,
    setIsSubmitting,
    newFieldType,
    setNewFieldType,
    setAnnouncement,
    onClose,
    onSave,
    t,
  });

  const nameError = getError(errors, 'name');
  const slugError = getError(errors, 'slug');
  const titleEnError = getError(errors, 'titleEn');
  const titleDeError = getError(errors, 'titleDe');
  const descriptionEnError = getError(errors, 'descriptionEn');
  const descriptionDeError = getError(errors, 'descriptionDe');
  const fieldsError = getError(errors, 'fields');
  const errorCount = Object.keys(errors).length;

  return (
    <>
      <DialogHeader className="pr-10 text-left">
        <DialogTitle className="text-xl font-bold">
          {template ? t('builder.editTitle') : t('builder.createTitle')}
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {t('builder.description')}
        </DialogDescription>
      </DialogHeader>

      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="field-reorder-announcement"
      >
        {announcement}
      </div>

      {serverError && (
        <div
          role="alert"
          data-testid="builder-server-error"
          className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-600 dark:text-red-400"
        >
          {serverError}
        </div>
      )}

      <form onSubmit={controller.handleSubmit} noValidate className="space-y-6 mt-2 min-w-0">
        {/* Internal Name, Slug & Project Type */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 min-w-0">
          <div className="min-w-0">
            <label
              htmlFor="qt-name-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.nameLabel')} <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id="qt-name-input"
              type="text"
              data-testid="qt-name-input"
              value={formData.name}
              onChange={controller.handleNameChange}
              placeholder={t('builder.namePlaceholder')}
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'qt-name-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground min-h-[38px]"
            />
            {nameError && (
              <p
                id="qt-name-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {nameError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="qt-slug-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.slugLabel')} <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id="qt-slug-input"
              type="text"
              data-testid="qt-slug-input"
              value={formData.slug}
              onChange={controller.handleSlugChange}
              placeholder={t('builder.slugPlaceholder')}
              aria-invalid={Boolean(slugError)}
              aria-describedby={slugError ? 'qt-slug-error' : 'qt-slug-help'}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground min-h-[38px]"
            />
            {slugError ? (
              <p
                id="qt-slug-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {slugError}
              </p>
            ) : (
              <p id="qt-slug-help" className="text-xs text-muted-foreground mt-1">
                {t('builder.slugHelp')}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="qt-project-type-select"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.projectTypeLabel')}
            </label>
            <select
              id="qt-project-type-select"
              data-testid="qt-project-type-select"
              value={formData.projectTypeKey}
              onChange={controller.handleProjectTypeChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            >
              {BUILDER_PROJECT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Bilingual Client Titles & Descriptions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="qt-title-en-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.titleEnLabel')} <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id="qt-title-en-input"
              type="text"
              data-testid="qt-title-en-input"
              value={formData.titleEn}
              onChange={controller.handleTitleEnChange}
              placeholder={t('builder.titleEnPlaceholder')}
              aria-invalid={Boolean(titleEnError)}
              aria-describedby={titleEnError ? 'qt-title-en-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground min-h-[38px]"
            />
            {titleEnError && (
              <p
                id="qt-title-en-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {titleEnError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="qt-title-de-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.titleDeLabel')} <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id="qt-title-de-input"
              type="text"
              data-testid="qt-title-de-input"
              value={formData.titleDe}
              onChange={controller.handleTitleDeChange}
              placeholder={t('builder.titleDePlaceholder')}
              aria-invalid={Boolean(titleDeError)}
              aria-describedby={titleDeError ? 'qt-title-de-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground min-h-[38px]"
            />
            {titleDeError && (
              <p
                id="qt-title-de-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {titleDeError}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <label
              htmlFor="qt-desc-en-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.descriptionEnLabel')}
            </label>
            <textarea
              id="qt-desc-en-input"
              rows={2}
              data-testid="qt-desc-en-input"
              value={formData.descriptionEn}
              onChange={controller.handleDescriptionEnChange}
              placeholder={t('builder.descriptionEnPlaceholder')}
              aria-invalid={Boolean(descriptionEnError)}
              aria-describedby={descriptionEnError ? 'qt-desc-en-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
            />
            {descriptionEnError && (
              <p
                id="qt-desc-en-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {descriptionEnError}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <label
              htmlFor="qt-desc-de-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('builder.descriptionDeLabel')}
            </label>
            <textarea
              id="qt-desc-de-input"
              rows={2}
              data-testid="qt-desc-de-input"
              value={formData.descriptionDe}
              onChange={controller.handleDescriptionDeChange}
              placeholder={t('builder.descriptionDePlaceholder')}
              aria-invalid={Boolean(descriptionDeError)}
              aria-describedby={descriptionDeError ? 'qt-desc-de-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
            />
            {descriptionDeError && (
              <p
                id="qt-desc-de-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {descriptionDeError}
              </p>
            )}
          </div>
        </div>

        {/* Ordered Fields Builder */}
        <div className="space-y-4 border-t pt-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                {t('builder.fieldsSectionTitle')}
              </h3>
              <p className="text-xs text-muted-foreground">{t('builder.fieldsSectionHelp')}</p>
            </div>
          </div>

          {/* Add Field Control Row (Mobile Reflow Safe) */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-md border border-border bg-muted/30 p-3">
            <label htmlFor="add-field-type-select" className="sr-only">
              {t('builder.addFieldTypeLabel')}
            </label>
            <select
              id="add-field-type-select"
              data-testid="add-field-type-select"
              value={newFieldType}
              onChange={controller.handleNewFieldTypeChange}
              className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            >
              {QUESTIONNAIRE_FIELD_TYPES.map((ft) => (
                <option key={ft} value={ft}>
                  {t(getFieldTypeLabelKey(ft))}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="secondary"
              data-testid="add-field-btn"
              onClick={controller.handleAddField}
              className="w-full sm:w-auto min-h-[38px]"
            >
              <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
              <span>{t('builder.addFieldButton')}</span>
            </Button>
          </div>

          {fieldsError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {fieldsError}
            </p>
          )}

          {/* Field Cards */}
          <div className="space-y-4">
            {formData.schemaJson.fields.map((field, idx) => {
              const idErr = getError(errors, `field.${String(idx)}.id`);
              return (
                <div
                  key={`builder-field-${String(idx)}-${field.type}`}
                  data-testid={`builder-field-card-${String(idx)}`}
                  className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3 min-w-0"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-border min-w-0">
                    <div className="flex items-center gap-2 flex-wrap min-w-0 w-full sm:w-auto">
                      <span className="inline-flex items-center rounded bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
                        {t(getFieldTypeLabelKey(field.type))}
                      </span>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-1.5 min-w-0 w-full sm:w-auto">
                        <label
                          htmlFor={`field-id-${String(idx)}`}
                          className="text-xs text-muted-foreground shrink-0"
                        >
                          {t('builder.fieldIdLabel')}:
                        </label>
                        <input
                          id={`field-id-${String(idx)}`}
                          type="text"
                          data-testid={`field-id-input-${String(idx)}`}
                          data-index={idx}
                          data-prop="id"
                          value={field.id}
                          onChange={controller.handleFieldTextChange}
                          aria-invalid={Boolean(idErr)}
                          aria-describedby={idErr ? `field-${String(idx)}-id-error` : undefined}
                          className="w-full sm:w-40 flex-1 min-w-0 rounded border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[32px]"
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1 self-end sm:self-auto">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.moveUpAria')}
                        data-testid={`field-move-up-${String(idx)}`}
                        data-index={idx}
                        onClick={controller.handleMoveFieldUp}
                        disabled={idx === 0}
                        className="h-9 w-9"
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.moveDownAria')}
                        data-testid={`field-move-down-${String(idx)}`}
                        data-index={idx}
                        onClick={controller.handleMoveFieldDown}
                        disabled={idx === formData.schemaJson.fields.length - 1}
                        className="h-9 w-9"
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('builder.removeFieldAria')}
                        data-testid={`field-remove-${String(idx)}`}
                        data-index={idx}
                        onClick={controller.handleRemoveField}
                        disabled={formData.schemaJson.fields.length <= 1}
                        className="h-9 w-9 text-red-600 dark:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  {idErr && (
                    <p
                      id={`field-${String(idx)}-id-error`}
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400"
                    >
                      {idErr}
                    </p>
                  )}

                  {renderFieldSpecificEditor(field, idx, errors, controller, t)}
                </div>
              );
            })}
          </div>
        </div>

        {errorCount > 0 && (
          <div
            role="alert"
            data-testid="builder-validation-summary"
            className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-xs font-medium text-red-600 dark:text-red-400"
          >
            {t('builder.errors.validationSummary', { count: errorCount })}
          </div>
        )}

        <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t">
          <Button
            type="button"
            variant="outline"
            data-testid="builder-cancel-btn"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-full sm:w-auto min-h-[38px]"
          >
            {t('builder.cancelButton')}
          </Button>
          <Button
            type="submit"
            data-testid="save-questionnaire-template-btn"
            disabled={isSubmitting}
            className="w-full sm:w-auto bg-primary text-primary-foreground shadow-sm min-h-[38px]"
          >
            {isSubmitting ? t('builder.savingButton') : t('builder.saveButton')}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function QuestionnaireTemplateBuilderModal({
  template,
  isOpen,
  triggerTestId,
  initialErrors,
  onClose,
  onSave,
}: QuestionnaireTemplateBuilderModalProps) {
  const t = useTranslations('settings.questionnaires');
  const dialogHandlers = createQuestionnaireDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="questionnaire-template-builder-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-4xl max-h-[92vh] overflow-y-auto overflow-x-hidden min-w-0 p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && (
          <BuilderForm
            key={`${template?.id ?? 'new'}-${String(template?.version ?? 0)}`}
            template={template}
            initialErrors={initialErrors}
            onClose={onClose}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
