'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { QuestionnaireField, RepeatableSubField } from '@/lib/questionnaires/schema';
import { Button } from '@/components/ui/button';
import {
  createRepeatableDomHandlersFromValues,
  getLocalizedFieldText,
  type ClientValidationErrors,
} from './public-form-helpers';

export interface RepeatableGroupInputProps {
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>;
  rows: readonly Record<string, string>[];
  locale: 'en' | 'de';
  disabled?: boolean;
  errors?: ClientValidationErrors;
  onChange: (nextRows: Record<string, string>[], fieldId?: string) => void;
}

function getPresetBadgeKey(presetKind: 'timeline' | 'shot_list' | 'custom'): string {
  if (presetKind === 'timeline') return 'repeatable.presetTimeline';
  if (presetKind === 'shot_list') return 'repeatable.presetShotList';
  return 'repeatable.presetCustom';
}

function getAddButtonKey(presetKind: 'timeline' | 'shot_list' | 'custom'): string {
  if (presetKind === 'timeline') return 'repeatable.addTimelineRow';
  if (presetKind === 'shot_list') return 'repeatable.addShotListRow';
  return 'repeatable.addRow';
}

function getSubFieldValue(row: Record<string, string>, subId: string): string {
  return new Map(Object.entries(row)).get(subId) ?? '';
}

function getErrorMsg(errors: ClientValidationErrors | undefined, key: string): string | undefined {
  if (!errors) return undefined;
  return new Map(Object.entries(errors)).get(key);
}

interface SubFieldRendererProps {
  fieldId: string;
  rowIdx: number;
  subField: RepeatableSubField;
  value: string;
  locale: 'en' | 'de';
  disabled: boolean;
  error?: string;
  onCellChange: (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => void;
  t: (key: string) => string;
}

function RepeatableSubFieldControl({
  fieldId,
  rowIdx,
  subField,
  value,
  locale,
  disabled,
  error,
  onCellChange,
  t,
}: SubFieldRendererProps) {
  const inputId = `q-${fieldId}-${String(rowIdx)}-${subField.id}`;
  const errorId = `${inputId}-error`;
  const label = getLocalizedFieldText(subField.label_en, subField.label_de, locale);
  const placeholder =
    subField.type === 'short_text' || subField.type === 'long_text'
      ? getLocalizedFieldText(subField.placeholder_en ?? '', subField.placeholder_de ?? '', locale)
      : '';

  return (
    <div className="space-y-1 min-w-0">
      <label htmlFor={inputId} className="block text-xs font-medium text-foreground">
        {label}
        {subField.required && (
          <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
            {t('fields.requiredIndicator')}
          </span>
        )}
      </label>

      {subField.type === 'long_text' && (
        <textarea
          id={inputId}
          data-testid={inputId}
          data-row-index={rowIdx}
          data-subfield-id={subField.id}
          value={value}
          onChange={onCellChange}
          disabled={disabled}
          maxLength={subField.maxLength}
          rows={2}
          placeholder={placeholder || undefined}
          aria-required={subField.required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
        />
      )}

      {subField.type === 'short_text' && (
        <input
          id={inputId}
          data-testid={inputId}
          data-row-index={rowIdx}
          data-subfield-id={subField.id}
          type="text"
          value={value}
          onChange={onCellChange}
          disabled={disabled}
          maxLength={subField.maxLength}
          placeholder={placeholder || undefined}
          aria-required={subField.required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
        />
      )}

      {subField.type === 'time' && (
        <input
          id={inputId}
          data-testid={inputId}
          data-row-index={rowIdx}
          data-subfield-id={subField.id}
          type="time"
          step={subField.stepMinutes ? subField.stepMinutes * 60 : undefined}
          value={value}
          onChange={onCellChange}
          disabled={disabled}
          aria-required={subField.required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
        />
      )}

      {subField.type === 'single_choice' && (
        <select
          id={inputId}
          data-testid={inputId}
          data-row-index={rowIdx}
          data-subfield-id={subField.id}
          value={value}
          onChange={onCellChange}
          disabled={disabled}
          aria-required={subField.required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
        >
          <option value="">{t('fields.selectOptionPlaceholder')}</option>
          {subField.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {getLocalizedFieldText(opt.label_en, opt.label_de, locale)}
            </option>
          ))}
        </select>
      )}

      {error && (
        <p id={errorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

export function RepeatableGroupInput({
  field,
  rows,
  locale,
  disabled = false,
  errors,
  onChange,
}: RepeatableGroupInputProps) {
  const t = useTranslations('publicQuestionnaire');
  const label = getLocalizedFieldText(field.label_en, field.label_de, locale);
  const help =
    field.help_en || field.help_de
      ? getLocalizedFieldText(field.help_en ?? '', field.help_de ?? '', locale)
      : '';
  const groupError = getErrorMsg(errors, field.id);
  const groupErrorId = `q-${field.id}-error`;

  const handlers = React.useMemo(
    () => createRepeatableDomHandlersFromValues(field, rows, onChange),
    [field, rows, onChange],
  );

  return (
    <fieldset
      data-testid={`repeatable-group-${field.id}`}
      aria-describedby={groupError ? groupErrorId : undefined}
      className="rounded-lg border border-border bg-muted/20 p-3 sm:p-4 space-y-3 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <legend className="text-sm font-semibold text-foreground break-words">
          {label}
          {field.required && (
            <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
              {t('fields.requiredIndicator')}
            </span>
          )}
        </legend>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-secondary-foreground">
            {t(getPresetBadgeKey(field.presetKind))}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('repeatable.itemCount', { count: rows.length, max: field.maxItems })}
          </span>
        </div>
      </div>

      {help && <p className="text-xs text-muted-foreground leading-relaxed">{help}</p>}

      {groupError && (
        <p id={groupErrorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
          {groupError}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground italic py-2">{t('repeatable.emptyHint')}</p>
      ) : (
        <div className="space-y-3">
          {rows.map((row, rowIdx) => (
            <div
              key={`${field.id}-row-${String(rowIdx)}`}
              data-testid={`repeatable-row-${field.id}-${String(rowIdx)}`}
              className="rounded-md border border-border bg-card p-3 space-y-3 min-w-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <span className="text-xs font-semibold text-muted-foreground">
                  {t('repeatable.rowLabel', { index: rowIdx + 1 })}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid={`repeatable-up-${field.id}-${String(rowIdx)}`}
                    data-row-index={rowIdx}
                    data-row-action="up"
                    aria-label={t('repeatable.moveUpAria', { index: rowIdx + 1 })}
                    disabled={disabled || rowIdx === 0}
                    onClick={handlers.handleRowButtonClick}
                    className="h-9 w-9 min-h-[36px] min-w-[36px]"
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid={`repeatable-down-${field.id}-${String(rowIdx)}`}
                    data-row-index={rowIdx}
                    data-row-action="down"
                    aria-label={t('repeatable.moveDownAria', { index: rowIdx + 1 })}
                    disabled={disabled || rowIdx === rows.length - 1}
                    onClick={handlers.handleRowButtonClick}
                    className="h-9 w-9 min-h-[36px] min-w-[36px]"
                  >
                    <ArrowDown className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid={`repeatable-remove-${field.id}-${String(rowIdx)}`}
                    data-row-index={rowIdx}
                    data-row-action="remove"
                    aria-label={t('repeatable.removeRowAria', { index: rowIdx + 1 })}
                    disabled={disabled || rows.length <= field.minItems}
                    onClick={handlers.handleRowButtonClick}
                    className="h-9 w-9 min-h-[36px] min-w-[36px] text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {field.subFields.map((subField) => {
                  const subErrKey = `${field.id}.${String(rowIdx)}.${subField.id}`;
                  return (
                    <RepeatableSubFieldControl
                      key={subField.id}
                      fieldId={field.id}
                      rowIdx={rowIdx}
                      subField={subField}
                      value={getSubFieldValue(row, subField.id)}
                      locale={locale}
                      disabled={disabled}
                      error={getErrorMsg(errors, subErrKey)}
                      onCellChange={handlers.handleSubFieldChange}
                      t={t}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <div>
        <Button
          type="button"
          variant="outline"
          data-testid={`repeatable-add-${field.id}`}
          disabled={disabled || rows.length >= field.maxItems}
          onClick={handlers.handleAddClick}
          className="w-full sm:w-auto min-h-[40px] gap-1.5"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{t(getAddButtonKey(field.presetKind))}</span>
        </Button>
      </div>
    </fieldset>
  );
}
