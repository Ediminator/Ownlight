'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Lock,
  Plus,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import type { QuestionnaireField } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireAction,
  updateQuestionnaireAction,
  sendQuestionnaireAction,
} from '@/server/questionnaires/actions';
import {
  QUESTIONNAIRE_FIELD_TYPES,
  REPEATABLE_PRESET_OPTIONS,
} from '@/components/settings/questionnaires-helpers';
import {
  COMPOSER_MIME_TYPE_OPTIONS,
  composerReducer,
  createInitialComposerState,
  createQuestionnaireComposerController,
  getComposerFieldTypeLabelKey,
  getComposerPresetLabelKey,
  prioritizeTemplatesForProject,
  type QuestionnaireComposerClient,
  type QuestionnaireComposerErrors,
  type QuestionnaireComposerProject,
} from './questionnaire-composer-helpers';
import type { QuestionnaireOwnerView } from './questionnaire-viewer-helpers';
import { SendQuestionnaireModal } from './send-questionnaire-modal';

export interface QuestionnaireComposerProps {
  project: QuestionnaireComposerProject;
  client: QuestionnaireComposerClient;
  templates: QuestionnaireTemplate[];
  initialQuestionnaire: QuestionnaireOwnerView | null;
  locale: string;
  initialErrors?: QuestionnaireComposerErrors;
  onSendModalOpenChange?: (open: boolean) => void;
}

function getErr(errors: QuestionnaireComposerErrors, key: string): string | undefined {
  return new Map(Object.entries(errors)).get(key);
}

interface FieldEditorProps {
  field: QuestionnaireField;
  idx: number;
  totalFields: number;
  errors: QuestionnaireComposerErrors;
  controller: ReturnType<typeof createQuestionnaireComposerController>;
  t: (key: string, values?: Record<string, string | number | Date>) => string;
}

function ComposerFieldCard({ field, idx, totalFields, errors, controller, t }: FieldEditorProps) {
  const prefix = `field.${String(idx)}`;
  const idErr = getErr(errors, `${prefix}.id`);

  return (
    <div
      data-testid={`composer-field-card-${String(idx)}`}
      className="rounded-lg border border-border bg-background p-3 sm:p-4 space-y-3 min-w-0"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-border min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center rounded bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
            {t(getComposerFieldTypeLabelKey(field.type))}
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            <label
              htmlFor={`composer-field-id-${String(idx)}`}
              className="text-xs text-muted-foreground shrink-0"
            >
              {t('fields.fieldIdLabel')}:
            </label>
            <input
              id={`composer-field-id-${String(idx)}`}
              data-testid={`composer-field-id-${String(idx)}`}
              type="text"
              data-index={idx}
              data-prop="id"
              value={field.id}
              onChange={controller.handleFieldTextChange}
              aria-invalid={Boolean(idErr)}
              aria-describedby={idErr ? `${prefix}-id-error` : undefined}
              className="w-36 sm:w-44 rounded border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[32px]"
            />
          </div>
        </div>

        <div className="flex items-center gap-1 self-end sm:self-auto">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('fields.moveUpAria')}
            data-testid={`composer-field-up-${String(idx)}`}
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
            aria-label={t('fields.moveDownAria')}
            data-testid={`composer-field-down-${String(idx)}`}
            data-index={idx}
            onClick={controller.handleMoveFieldDown}
            disabled={idx === totalFields - 1}
            className="h-9 w-9"
          >
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('fields.removeAria')}
            data-testid={`composer-field-remove-${String(idx)}`}
            data-index={idx}
            onClick={controller.handleRemoveField}
            disabled={totalFields <= 1}
            className="h-9 w-9 text-red-600 dark:text-red-400"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {idErr && (
        <p
          id={`${prefix}-id-error`}
          role="alert"
          className="text-xs text-red-600 dark:text-red-400"
        >
          {idErr}
        </p>
      )}

      {field.type === 'section' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor={`${prefix}-title-en`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('fields.sectionTitleEnLabel')}{' '}
              <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id={`${prefix}-title-en`}
              type="text"
              data-testid={`composer-field-title-en-${String(idx)}`}
              data-index={idx}
              data-prop="title_en"
              value={field.title_en}
              onChange={controller.handleFieldTextChange}
              aria-invalid={Boolean(getErr(errors, `${prefix}.title_en`))}
              aria-describedby={
                getErr(errors, `${prefix}.title_en`) ? `${prefix}-title-en-error` : undefined
              }
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
            {getErr(errors, `${prefix}.title_en`) && (
              <p
                id={`${prefix}-title-en-error`}
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {getErr(errors, `${prefix}.title_en`)}
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor={`${prefix}-title-de`}
              className="block text-xs font-medium text-foreground mb-1"
            >
              {t('fields.sectionTitleDeLabel')}{' '}
              <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id={`${prefix}-title-de`}
              type="text"
              data-testid={`composer-field-title-de-${String(idx)}`}
              data-index={idx}
              data-prop="title_de"
              value={field.title_de}
              onChange={controller.handleFieldTextChange}
              aria-invalid={Boolean(getErr(errors, `${prefix}.title_de`))}
              aria-describedby={
                getErr(errors, `${prefix}.title_de`) ? `${prefix}-title-de-error` : undefined
              }
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
            />
            {getErr(errors, `${prefix}.title_de`) && (
              <p
                id={`${prefix}-title-de-error`}
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {getErr(errors, `${prefix}.title_de`)}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor={`${prefix}-label-en`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('fields.labelEnLabel')} <span className="text-red-600 dark:text-red-400">*</span>
              </label>
              <input
                id={`${prefix}-label-en`}
                type="text"
                data-testid={`composer-field-label-en-${String(idx)}`}
                data-index={idx}
                data-prop="label_en"
                value={field.label_en}
                onChange={controller.handleFieldTextChange}
                aria-invalid={Boolean(getErr(errors, `${prefix}.label_en`))}
                aria-describedby={
                  getErr(errors, `${prefix}.label_en`) ? `${prefix}-label-en-error` : undefined
                }
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
              {getErr(errors, `${prefix}.label_en`) && (
                <p
                  id={`${prefix}-label-en-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {getErr(errors, `${prefix}.label_en`)}
                </p>
              )}
            </div>
            <div>
              <label
                htmlFor={`${prefix}-label-de`}
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t('fields.labelDeLabel')} <span className="text-red-600 dark:text-red-400">*</span>
              </label>
              <input
                id={`${prefix}-label-de`}
                type="text"
                data-testid={`composer-field-label-de-${String(idx)}`}
                data-index={idx}
                data-prop="label_de"
                value={field.label_de}
                onChange={controller.handleFieldTextChange}
                aria-invalid={Boolean(getErr(errors, `${prefix}.label_de`))}
                aria-describedby={
                  getErr(errors, `${prefix}.label_de`) ? `${prefix}-label-de-error` : undefined
                }
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground min-h-[36px]"
              />
              {getErr(errors, `${prefix}.label_de`) && (
                <p
                  id={`${prefix}-label-de-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {getErr(errors, `${prefix}.label_de`)}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 min-h-[28px] text-xs font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                data-testid={`composer-field-required-${String(idx)}`}
                data-index={idx}
                data-prop="required"
                checked={field.required}
                onChange={controller.handleFieldCheckboxChange}
                className="h-4 w-4 rounded border-input text-primary"
              />
              <span>{t('fields.requiredLabel')}</span>
            </label>

            {(field.type === 'short_text' || field.type === 'long_text') && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor={`${prefix}-maxlength`}
                  className="text-xs text-muted-foreground shrink-0"
                >
                  {t('fields.maxLengthLabel')}:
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
                  className="w-24 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[32px]"
                />
              </div>
            )}
          </div>

          {(field.type === 'single_choice' || field.type === 'multi_choice') && (
            <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t('fields.optionsTitle')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-index={idx}
                  onClick={controller.handleAddOption}
                  className="w-full sm:w-auto min-h-[32px]"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                  <span>{t('fields.addOptionButton')}</span>
                </Button>
              </div>
              {getErr(errors, `${prefix}.options`) && (
                <p
                  id={`${prefix}-options-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400"
                >
                  {getErr(errors, `${prefix}.options`)}
                </p>
              )}
              <div>
                <label className="inline-flex items-center gap-2 min-h-[28px] text-xs text-foreground cursor-pointer">
                  <input
                    id={`${prefix}-allow-other`}
                    type="checkbox"
                    data-testid={`composer-field-allow-other-${String(idx)}`}
                    data-index={idx}
                    data-prop="allowOther"
                    checked={field.allowOther}
                    onChange={controller.handleFieldCheckboxChange}
                    className="h-4 w-4 rounded border-input text-primary"
                  />
                  <span>{t('fields.allowOtherLabel')}</span>
                </label>
              </div>
              <div className="space-y-2.5">
                {field.options.map((opt, optIdx) => {
                  const optValErr = getErr(errors, `${prefix}.opt.${String(optIdx)}.value`);
                  const optEnErr = getErr(errors, `${prefix}.opt.${String(optIdx)}.label_en`);
                  const optDeErr = getErr(errors, `${prefix}.opt.${String(optIdx)}.label_de`);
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
                          {t('fields.optionValueLabel')}
                        </label>
                        <input
                          id={`${prefix}-opt-${String(optIdx)}-val`}
                          type="text"
                          data-testid={`composer-opt-val-${String(idx)}-${String(optIdx)}`}
                          data-index={idx}
                          data-opt-index={optIdx}
                          data-prop="value"
                          value={opt.value}
                          onChange={controller.handleOptionTextChange}
                          aria-invalid={Boolean(optValErr)}
                          aria-describedby={
                            optValErr ? `${prefix}-opt-${String(optIdx)}-val-error` : undefined
                          }
                          className="w-full rounded border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[32px]"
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
                          {t('fields.optionLabelEn')}
                        </label>
                        <input
                          id={`${prefix}-opt-${String(optIdx)}-en`}
                          type="text"
                          data-testid={`composer-opt-en-${String(idx)}-${String(optIdx)}`}
                          data-index={idx}
                          data-opt-index={optIdx}
                          data-prop="label_en"
                          value={opt.label_en}
                          onChange={controller.handleOptionTextChange}
                          aria-invalid={Boolean(optEnErr)}
                          aria-describedby={
                            optEnErr ? `${prefix}-opt-${String(optIdx)}-en-error` : undefined
                          }
                          className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[32px]"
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
                          {t('fields.optionLabelDe')}
                        </label>
                        <input
                          id={`${prefix}-opt-${String(optIdx)}-de`}
                          type="text"
                          data-testid={`composer-opt-de-${String(idx)}-${String(optIdx)}`}
                          data-index={idx}
                          data-opt-index={optIdx}
                          data-prop="label_de"
                          value={opt.label_de}
                          onChange={controller.handleOptionTextChange}
                          aria-invalid={Boolean(optDeErr)}
                          aria-describedby={
                            optDeErr ? `${prefix}-opt-${String(optIdx)}-de-error` : undefined
                          }
                          className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[32px]"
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
                        aria-label={t('fields.removeOptionAria')}
                        data-index={idx}
                        data-opt-index={optIdx}
                        onClick={controller.handleRemoveOption}
                        disabled={field.options.length <= 1}
                        className="h-8 w-8 sm:mt-4 text-red-600 dark:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {field.type === 'repeatable_group' && (
            <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor={`${prefix}-preset`}
                    className="block text-xs font-medium text-foreground mb-1"
                  >
                    {t('fields.presetKindLabel')}
                  </label>
                  <select
                    id={`${prefix}-preset`}
                    data-index={idx}
                    value={field.presetKind}
                    onChange={controller.handlePresetKindChange}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                  >
                    {REPEATABLE_PRESET_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {t(getComposerPresetLabelKey(opt.value))}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={`${prefix}-min-items`}
                    className="block text-xs font-medium text-foreground mb-1"
                  >
                    {t('fields.minItemsLabel')}
                  </label>
                  <input
                    id={`${prefix}-min-items`}
                    type="number"
                    min={0}
                    max={5}
                    data-testid={`composer-min-items-${String(idx)}`}
                    data-index={idx}
                    data-prop="minItems"
                    value={field.minItems}
                    onChange={controller.handleFieldNumberChange}
                    aria-invalid={Boolean(getErr(errors, `${prefix}.minItems`))}
                    aria-describedby={
                      getErr(errors, `${prefix}.minItems`) ? `${prefix}-min-items-error` : undefined
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                  />
                  {getErr(errors, `${prefix}.minItems`) && (
                    <p
                      id={`${prefix}-min-items-error`}
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {getErr(errors, `${prefix}.minItems`)}
                    </p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor={`${prefix}-max-items`}
                    className="block text-xs font-medium text-foreground mb-1"
                  >
                    {t('fields.maxItemsLabel')}
                  </label>
                  <input
                    id={`${prefix}-max-items`}
                    type="number"
                    min={1}
                    max={50}
                    data-testid={`composer-max-items-${String(idx)}`}
                    data-index={idx}
                    data-prop="maxItems"
                    value={field.maxItems}
                    onChange={controller.handleFieldNumberChange}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                  />
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t('fields.subFieldsTitle')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-index={idx}
                  data-sub-type="short_text"
                  onClick={controller.handleAddSubField}
                  className="w-full sm:w-auto min-h-[32px]"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                  <span>{t('fields.addSubFieldButton')}</span>
                </Button>
              </div>
              {getErr(errors, `${prefix}.subFields`) && (
                <p
                  id={`${prefix}-subfields-error`}
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400"
                >
                  {getErr(errors, `${prefix}.subFields`)}
                </p>
              )}
              <div className="space-y-2.5">
                {field.subFields.map((sub, subIdx) => {
                  const subPrefix = `${prefix}.sub.${String(subIdx)}`;
                  const subIdErr = getErr(errors, `${subPrefix}.id`);
                  const subEnErr = getErr(errors, `${subPrefix}.label_en`);
                  const subDeErr = getErr(errors, `${subPrefix}.label_de`);
                  const subOptErr = getErr(errors, `${subPrefix}.options`);
                  return (
                    <div key={`${prefix}-sub-${String(subIdx)}`} className="space-y-1">
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-start">
                        <div className="min-w-0">
                          <label
                            htmlFor={`${prefix}-sub-${String(subIdx)}-id`}
                            className="block text-[11px] text-muted-foreground mb-0.5"
                          >
                            {t('fields.fieldIdLabel')}
                          </label>
                          <input
                            id={`${prefix}-sub-${String(subIdx)}-id`}
                            type="text"
                            data-testid={`composer-sub-id-${String(idx)}-${String(subIdx)}`}
                            data-index={idx}
                            data-sub-index={subIdx}
                            data-prop="id"
                            value={sub.id}
                            onChange={controller.handleSubFieldTextChange}
                            aria-invalid={Boolean(subIdErr)}
                            aria-describedby={subIdErr ? `${subPrefix}-id-error` : undefined}
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs font-mono text-foreground min-h-[32px]"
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
                            htmlFor={`${prefix}-sub-${String(subIdx)}-en`}
                            className="block text-[11px] text-muted-foreground mb-0.5"
                          >
                            {t('fields.labelEnLabel')}
                          </label>
                          <input
                            id={`${prefix}-sub-${String(subIdx)}-en`}
                            type="text"
                            data-testid={`composer-sub-en-${String(idx)}-${String(subIdx)}`}
                            data-index={idx}
                            data-sub-index={subIdx}
                            data-prop="label_en"
                            value={sub.label_en}
                            onChange={controller.handleSubFieldTextChange}
                            aria-invalid={Boolean(subEnErr)}
                            aria-describedby={subEnErr ? `${subPrefix}-en-error` : undefined}
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[32px]"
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
                            {t('fields.labelDeLabel')}
                          </label>
                          <input
                            id={`${prefix}-sub-${String(subIdx)}-de`}
                            type="text"
                            data-testid={`composer-sub-de-${String(idx)}-${String(subIdx)}`}
                            data-index={idx}
                            data-sub-index={subIdx}
                            data-prop="label_de"
                            value={sub.label_de}
                            onChange={controller.handleSubFieldTextChange}
                            aria-invalid={Boolean(subDeErr)}
                            aria-describedby={subDeErr ? `${subPrefix}-de-error` : undefined}
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[32px]"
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t('fields.removeSubFieldAria')}
                          data-index={idx}
                          data-sub-index={subIdx}
                          onClick={controller.handleRemoveSubField}
                          disabled={field.subFields.length <= 1}
                          className="h-8 w-8 sm:mt-4 text-red-600 dark:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                      {subOptErr && (
                        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                          {subOptErr}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {field.type === 'file_upload' && (
            <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
              <div>
                <span
                  id={`${prefix}-mime-label`}
                  className="block text-xs font-semibold text-foreground mb-1.5"
                >
                  {t('fields.allowedMimeTypesLabel')}
                </span>
                <div
                  role="group"
                  aria-labelledby={`${prefix}-mime-label`}
                  aria-describedby={
                    getErr(errors, `${prefix}.allowedMimeTypes`)
                      ? `${prefix}-mime-error`
                      : undefined
                  }
                  className="flex flex-wrap gap-2"
                >
                  {COMPOSER_MIME_TYPE_OPTIONS.map((opt) => (
                    <label
                      key={opt.mime}
                      className="inline-flex items-center gap-1.5 rounded border border-input bg-background px-2 py-1 text-xs text-foreground cursor-pointer min-h-[32px]"
                    >
                      <input
                        type="checkbox"
                        data-testid={`composer-mime-${String(idx)}-${opt.shortLabel.toLowerCase()}`}
                        data-index={idx}
                        data-mime={opt.mime}
                        checked={field.allowedMimeTypes.includes(opt.mime)}
                        onChange={controller.handleMimeCheckboxChange}
                        aria-invalid={Boolean(getErr(errors, `${prefix}.allowedMimeTypes`))}
                        className="h-3.5 w-3.5 rounded border-input text-primary"
                      />
                      <span>{t(opt.labelKey)}</span>
                    </label>
                  ))}
                </div>
                {getErr(errors, `${prefix}.allowedMimeTypes`) && (
                  <p
                    id={`${prefix}-mime-error`}
                    role="alert"
                    className="text-xs text-red-600 dark:text-red-400 mt-1"
                  >
                    {getErr(errors, `${prefix}.allowedMimeTypes`)}
                  </p>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor={`${prefix}-max-files`}
                    className="block text-xs text-muted-foreground mb-1"
                  >
                    {t('fields.maxFilesLabel')}
                  </label>
                  <input
                    id={`${prefix}-max-files`}
                    type="number"
                    min={1}
                    max={10}
                    data-testid={`composer-max-files-${String(idx)}`}
                    data-index={idx}
                    data-prop="maxFiles"
                    value={field.maxFiles}
                    onChange={controller.handleFieldNumberChange}
                    aria-invalid={Boolean(getErr(errors, `${prefix}.maxFiles`))}
                    aria-describedby={
                      getErr(errors, `${prefix}.maxFiles`) ? `${prefix}-max-files-error` : undefined
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                  />
                  {getErr(errors, `${prefix}.maxFiles`) && (
                    <p
                      id={`${prefix}-max-files-error`}
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {getErr(errors, `${prefix}.maxFiles`)}
                    </p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor={`${prefix}-max-size`}
                    className="block text-xs text-muted-foreground mb-1"
                  >
                    {t('fields.maxFileSizeMbLabel')}
                  </label>
                  <input
                    id={`${prefix}-max-size`}
                    type="number"
                    min={1}
                    max={10}
                    data-testid={`composer-max-size-${String(idx)}`}
                    data-index={idx}
                    data-prop="maxFileSizeMb"
                    value={field.maxFileSizeMb}
                    onChange={controller.handleFieldNumberChange}
                    aria-invalid={Boolean(getErr(errors, `${prefix}.maxFileSizeMb`))}
                    aria-describedby={
                      getErr(errors, `${prefix}.maxFileSizeMb`)
                        ? `${prefix}-max-size-error`
                        : undefined
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground min-h-[34px]"
                  />
                  {getErr(errors, `${prefix}.maxFileSizeMb`) && (
                    <p
                      id={`${prefix}-max-size-error`}
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {getErr(errors, `${prefix}.maxFileSizeMb`)}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function QuestionnaireComposer({
  project,
  client,
  templates,
  initialQuestionnaire,
  locale,
  initialErrors,
  onSendModalOpenChange,
}: QuestionnaireComposerProps) {
  const t = useTranslations('questionnaires.composer');
  const router = useRouter();

  const [state, dispatch] = React.useReducer(composerReducer, undefined, () =>
    createInitialComposerState(project, client, templates, initialQuestionnaire, locale),
  );
  const [errors, setErrors] = React.useState<QuestionnaireComposerErrors>(initialErrors ?? {});

  const prioritizedTemplates = React.useMemo(
    () => prioritizeTemplatesForProject(templates, project.projectTypeKey),
    [templates, project.projectTypeKey],
  );

  const controller = createQuestionnaireComposerController({
    state,
    project,
    client,
    templates,
    dispatch,
    setErrors,
    createAction: createQuestionnaireAction,
    updateAction: updateQuestionnaireAction,
    sendAction: sendQuestionnaireAction,
    router,
    onSendModalOpenChange,
    t,
  });

  const titleErr = getErr(errors, 'title');
  const descErr = getErr(errors, 'description');
  const dueAtErr = getErr(errors, 'dueAt');
  const validUntilErr = getErr(errors, 'validUntil');
  const notesErr = getErr(errors, 'internalNotes');
  const fieldsErr = getErr(errors, 'fields');
  const errorCount = Object.keys(errors).length;

  return (
    <div
      data-testid="questionnaire-composer"
      className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6"
    >
      {/* Breadcrumb */}
      <nav
        aria-label={t('breadcrumbLabel')}
        className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      >
        <Link
          href="/projects"
          className="inline-flex items-center min-h-[24px] hover:text-foreground underline-offset-4 hover:underline"
        >
          {t('projectsLabel')}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <Link
          href={`/projects/${project.id}`}
          className="inline-flex items-center min-h-[24px] hover:text-foreground underline-offset-4 hover:underline truncate max-w-[200px]"
        >
          {project.title}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="font-medium text-foreground truncate">
          {state.questionnaireId ? state.title : t('newQuestionnaire')}
        </span>
      </nav>

      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-border bg-card p-5 shadow-sm">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ClipboardList className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {state.questionnaireId ? t('editDraftTitle') : t('title')}
            </h1>
            <span
              data-testid="composer-status-badge"
              className="inline-flex items-center rounded-full bg-neutral-100 dark:bg-neutral-800 px-2.5 py-0.5 text-xs font-medium text-neutral-700 dark:text-neutral-300"
            >
              {t('draftStatusBadge')}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>

        <div className="text-xs text-muted-foreground shrink-0">
          <span className="font-medium text-foreground">{client.displayName}</span>
          {client.email && <span className="block">{client.email}</span>}
        </div>
      </header>

      {/* Template Selector (prioritizing project.projectTypeKey) */}
      <section
        aria-labelledby="composer-template-heading"
        className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 id="composer-template-heading" className="text-base font-semibold text-foreground">
              {t('templateSelector.title')}
            </h2>
            <p className="text-xs text-muted-foreground">{t('templateSelector.description')}</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="questionnaire-template-select"
            className="block text-sm font-medium text-foreground"
          >
            {t('templateSelector.selectLabel')}
          </label>
          <select
            id="questionnaire-template-select"
            data-testid="questionnaire-template-select"
            value={state.templateId ?? ''}
            onChange={controller.handleTemplateSelectChange}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
          >
            <option value="">{t('templateSelector.blankOption')}</option>
            {prioritizedTemplates.map(({ template, isRecommended }) => (
              <option key={template.id} value={template.id}>
                {isRecommended
                  ? `${template.name} (${t('templateSelector.recommendedTag')})`
                  : template.name}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Metadata & Studio Notes */}
      <section
        aria-labelledby="composer-metadata-heading"
        className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4"
      >
        <h2 id="composer-metadata-heading" className="text-base font-semibold text-foreground">
          {t('metadata.title')}
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2 min-w-0">
            <label
              htmlFor="questionnaire-title-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('metadata.titleLabel')} <span className="text-red-600 dark:text-red-400">*</span>
            </label>
            <input
              id="questionnaire-title-input"
              data-testid="questionnaire-title-input"
              type="text"
              value={state.title}
              onChange={controller.handleTitleChange}
              placeholder={t('metadata.titlePlaceholder')}
              aria-invalid={Boolean(titleErr)}
              aria-describedby={titleErr ? 'questionnaire-title-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            />
            {titleErr && (
              <p
                id="questionnaire-title-error"
                role="alert"
                data-testid="questionnaire-title-error"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {titleErr}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <label
              htmlFor="questionnaire-locale-select"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('metadata.localeLabel')}
            </label>
            <select
              id="questionnaire-locale-select"
              data-testid="questionnaire-locale-select"
              value={state.locale}
              onChange={controller.handleLocaleChange}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            >
              <option value="en">{t('metadata.localeEn')}</option>
              <option value="de">{t('metadata.localeDe')}</option>
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="questionnaire-description-input"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t('metadata.descriptionLabel')}
          </label>
          <textarea
            id="questionnaire-description-input"
            data-testid="questionnaire-description-input"
            rows={2}
            value={state.description}
            onChange={controller.handleDescriptionChange}
            placeholder={t('metadata.descriptionPlaceholder')}
            aria-invalid={Boolean(descErr)}
            aria-describedby={descErr ? 'questionnaire-description-error' : undefined}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
          />
          {descErr && (
            <p
              id="questionnaire-description-error"
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 mt-1"
            >
              {descErr}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="min-w-0">
            <label
              htmlFor="questionnaire-due-at-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('metadata.dueAtLabel')}
            </label>
            <input
              id="questionnaire-due-at-input"
              data-testid="questionnaire-due-at-input"
              type="date"
              value={state.dueAt}
              onChange={controller.handleDueAtChange}
              aria-invalid={Boolean(dueAtErr)}
              aria-describedby={dueAtErr ? 'questionnaire-due-at-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            />
            {dueAtErr && (
              <p
                id="questionnaire-due-at-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {dueAtErr}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <label
              htmlFor="questionnaire-valid-until-input"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('metadata.validUntilLabel')}
            </label>
            <input
              id="questionnaire-valid-until-input"
              data-testid="questionnaire-valid-until-input"
              type="date"
              value={state.validUntil}
              onChange={controller.handleValidUntilChange}
              aria-invalid={Boolean(validUntilErr)}
              aria-describedby={
                validUntilErr ? 'questionnaire-valid-until-error' : 'questionnaire-valid-until-help'
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
            />
            {validUntilErr ? (
              <p
                id="questionnaire-valid-until-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {validUntilErr}
              </p>
            ) : (
              <p id="questionnaire-valid-until-help" className="text-xs text-muted-foreground mt-1">
                {t('metadata.validUntilHelp')}
              </p>
            )}
          </div>
        </div>

        {/* Private Studio Internal Notes */}
        <div className="pt-2 border-t border-border space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="questionnaire-internal-notes-input"
              className="text-sm font-medium text-foreground"
            >
              {t('metadata.internalNotesLabel')}
            </label>
            <span
              data-testid="studio-only-notes-badge"
              className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-200"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              <span>{t('metadata.studioOnlyBadge')}</span>
            </span>
          </div>
          <textarea
            id="questionnaire-internal-notes-input"
            data-testid="questionnaire-internal-notes-input"
            rows={2}
            value={state.internalNotes}
            onChange={controller.handleInternalNotesChange}
            placeholder={t('metadata.internalNotesPlaceholder')}
            aria-invalid={Boolean(notesErr)}
            aria-describedby={notesErr ? 'questionnaire-notes-error' : 'questionnaire-notes-help'}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground"
          />
          {notesErr ? (
            <p
              id="questionnaire-notes-error"
              role="alert"
              className="text-xs text-red-600 dark:text-red-400"
            >
              {notesErr}
            </p>
          ) : (
            <p id="questionnaire-notes-help" className="text-xs text-muted-foreground">
              {t('metadata.internalNotesHelp')}
            </p>
          )}
        </div>
      </section>

      {/* Questions / Schema Snapshot Editor */}
      <section
        aria-labelledby="composer-fields-heading"
        className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4"
      >
        <div>
          <h2 id="composer-fields-heading" className="text-base font-semibold text-foreground">
            {t('fields.title')}
          </h2>
          <p className="text-xs text-muted-foreground">{t('fields.description')}</p>
        </div>

        {/* Add Field Bar (Mobile Reflow Safe) */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-md border border-border bg-muted/30 p-3">
          <label htmlFor="composer-add-field-select" className="sr-only">
            {t('fields.addFieldTypeLabel')}
          </label>
          <select
            id="composer-add-field-select"
            data-testid="composer-add-field-select"
            value={state.newFieldType}
            onChange={controller.handleNewFieldTypeChange}
            className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[38px]"
          >
            {QUESTIONNAIRE_FIELD_TYPES.map((ft) => (
              <option key={ft} value={ft}>
                {t(getComposerFieldTypeLabelKey(ft))}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="secondary"
            data-testid="composer-add-field-btn"
            onClick={controller.handleAddField}
            className="w-full sm:w-auto min-h-[38px]"
          >
            <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
            <span>{t('fields.addFieldButton')}</span>
          </Button>
        </div>

        {fieldsErr && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {fieldsErr}
          </p>
        )}

        <div className="space-y-3">
          {state.schemaSnapshot.fields.map((field, idx) => (
            <ComposerFieldCard
              key={`composer-field-${String(idx)}-${field.type}`}
              field={field}
              idx={idx}
              totalFields={state.schemaSnapshot.fields.length}
              errors={errors}
              controller={controller}
              t={t}
            />
          ))}
        </div>
      </section>

      {/* Action Bar */}
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-3">
        {errorCount > 0 && (
          <div
            role="alert"
            data-testid="composer-validation-summary"
            className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300"
          >
            {t('errors.validationSummary', { count: errorCount })}
          </div>
        )}

        {state.saveSuccess && (
          <div
            role="status"
            data-testid="composer-save-success"
            className="rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('actions.saveSuccess')}</span>
          </div>
        )}

        {state.generalError && (
          <div
            role="alert"
            data-testid="composer-general-error"
            className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium"
          >
            {state.generalError}
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
          <Button
            type="button"
            variant="outline"
            data-testid="save-questionnaire-draft-btn"
            disabled={state.isSaving || state.isSending}
            onClick={controller.handleSaveDraft}
            className="w-full sm:w-auto flex items-center justify-center gap-2 min-h-[38px]"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{state.isSaving ? t('actions.saving') : t('actions.saveDraft')}</span>
          </Button>

          <Button
            type="button"
            data-testid="open-send-questionnaire-btn"
            disabled={state.isSaving || state.isSending}
            onClick={controller.handleOpenSendModal}
            className="w-full sm:w-auto flex items-center justify-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90 min-h-[38px]"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>{t('actions.sendToClient')}</span>
          </Button>
        </div>
      </div>

      {/* Send Confirmation & Copy Link Modal */}
      <SendQuestionnaireModal
        state={state}
        client={client}
        triggerTestId="open-send-questionnaire-btn"
        onClose={controller.handleCloseSendModal}
        onPresetChange={controller.handleSendPresetChange}
        onValidUntilChange={controller.handleSendValidUntilChange}
        onConfirmSend={controller.handleConfirmSend}
        onDone={controller.handleDoneAfterSend}
      />
    </div>
  );
}
