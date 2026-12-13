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
import { Eye, Plus, Trash2, Upload, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import type { QuestionnaireField, RepeatableSubField } from '@/lib/questionnaires/schema';
import {
  createQuestionnaireDialogHandlers,
  createQuestionnairePreviewController,
  formatAllowedMimeLabels,
  type PreviewLocale,
  type TranslationFunction,
} from './questionnaires-helpers';

export interface QuestionnaireTemplatePreviewModalProps {
  template: QuestionnaireTemplate | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  initialPreviewLocale?: PreviewLocale;
  onClose: () => void;
}

function getPreviewCopy(
  t: TranslationFunction,
  previewLocale: PreviewLocale,
  key: string,
  values?: Record<string, string | number | Date>,
): string {
  return t(`previewLocaleStrings.${previewLocale}.${key}`, values);
}

function renderSubFieldPreview(
  sub: RepeatableSubField,
  rowKey: string,
  previewLocale: PreviewLocale,
  t: TranslationFunction,
) {
  const inputId = `preview-${rowKey}-${sub.id}`;
  const label = previewLocale === 'de' ? sub.label_de : sub.label_en;
  const placeholder =
    sub.type === 'short_text' || sub.type === 'long_text'
      ? previewLocale === 'de'
        ? sub.placeholder_de
        : sub.placeholder_en
      : undefined;

  return (
    <div key={sub.id} className="space-y-1">
      <label htmlFor={inputId} className="block text-xs font-medium text-foreground">
        {label}
        {sub.required && (
          <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
            *
          </span>
        )}
      </label>

      {sub.type === 'long_text' ? (
        <textarea
          id={inputId}
          rows={2}
          maxLength={sub.maxLength}
          placeholder={placeholder ?? ''}
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : sub.type === 'time' ? (
        <input
          id={inputId}
          type="time"
          step={sub.stepMinutes ? sub.stepMinutes * 60 : undefined}
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
        />
      ) : sub.type === 'single_choice' ? (
        <select
          id={inputId}
          defaultValue=""
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
        >
          <option value="">{getPreviewCopy(t, previewLocale, 'selectPlaceholder')}</option>
          {sub.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {previewLocale === 'de' ? opt.label_de : opt.label_en}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={inputId}
          type="text"
          maxLength={sub.maxLength}
          placeholder={placeholder ?? ''}
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
        />
      )}
    </div>
  );
}

interface PreviewBodyProps {
  template: QuestionnaireTemplate;
  initialPreviewLocale: PreviewLocale;
  onClose: () => void;
}

function PreviewBody({ template, initialPreviewLocale, onClose }: PreviewBodyProps) {
  const t = useTranslations('settings.questionnaires');
  const [previewLocale, setPreviewLocale] = React.useState<PreviewLocale>(initialPreviewLocale);
  const [previewRows, setPreviewRows] = React.useState<
    Record<string, readonly Record<string, string>[]>
  >(() => {
    const entries: [string, readonly Record<string, string>[]][] = [];
    for (const field of template.schemaJson.fields) {
      if (field.type === 'repeatable_group') {
        const count = Math.max(1, field.minItems);
        entries.push([field.id, Array.from({ length: count }, () => ({}))]);
      }
    }
    return Object.fromEntries(entries);
  });

  const controller = createQuestionnairePreviewController({
    previewLocale,
    setPreviewLocale,
    setPreviewRows,
  });

  const title = previewLocale === 'de' ? template.titleDe : template.titleEn;
  const description = previewLocale === 'de' ? template.descriptionDe : template.descriptionEn;
  const previewRowsMap = new Map(Object.entries(previewRows));

  const renderField = (field: QuestionnaireField) => {
    if (field.type === 'section') {
      const secTitle = previewLocale === 'de' ? field.title_de : field.title_en;
      const secDesc = previewLocale === 'de' ? field.description_de : field.description_en;
      return (
        <div
          key={field.id}
          data-testid={`preview-section-${field.id}`}
          className="pt-3 pb-1 border-b border-border"
        >
          <h3 className="text-base font-semibold text-foreground">{secTitle}</h3>
          {secDesc && <p className="text-xs text-muted-foreground mt-0.5">{secDesc}</p>}
        </div>
      );
    }

    const label = previewLocale === 'de' ? field.label_de : field.label_en;
    const help = previewLocale === 'de' ? field.help_de : field.help_en;
    const inputId = `preview-field-${field.id}`;

    if (field.type === 'short_text') {
      const placeholder = previewLocale === 'de' ? field.placeholder_de : field.placeholder_en;
      return (
        <div key={field.id} className="space-y-1.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </label>
          <input
            id={inputId}
            type="text"
            maxLength={field.maxLength}
            placeholder={placeholder ?? ''}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
          />
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
        </div>
      );
    }

    if (field.type === 'long_text') {
      const placeholder = previewLocale === 'de' ? field.placeholder_de : field.placeholder_en;
      return (
        <div key={field.id} className="space-y-1.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </label>
          <textarea
            id={inputId}
            rows={3}
            maxLength={field.maxLength}
            placeholder={placeholder ?? ''}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
        </div>
      );
    }

    if (field.type === 'single_choice') {
      return (
        <fieldset key={field.id} className="space-y-2">
          <legend className="text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </legend>
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
          <div className="space-y-2 pt-1">
            {field.options.map((opt) => (
              <label
                key={opt.value}
                className="flex items-center gap-2.5 text-sm text-foreground cursor-pointer min-h-[28px]"
              >
                <input
                  type="radio"
                  name={inputId}
                  value={opt.value}
                  className="h-4 w-4 border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
                />
                <span>{previewLocale === 'de' ? opt.label_de : opt.label_en}</span>
              </label>
            ))}
            {field.allowOther && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                <label className="flex items-center gap-2.5 text-sm text-foreground cursor-pointer min-h-[28px]">
                  <input
                    type="radio"
                    name={inputId}
                    value="__other__"
                    className="h-4 w-4 border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span>{getPreviewCopy(t, previewLocale, 'otherOptionLabel')}</span>
                </label>
                <input
                  type="text"
                  aria-label={getPreviewCopy(t, previewLocale, 'otherOptionLabel')}
                  placeholder={getPreviewCopy(t, previewLocale, 'otherPlaceholder')}
                  className="flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground min-h-[34px]"
                />
              </div>
            )}
          </div>
        </fieldset>
      );
    }

    if (field.type === 'multi_choice') {
      return (
        <fieldset key={field.id} className="space-y-2">
          <legend className="text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </legend>
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
          {(field.minSelections !== undefined || field.maxSelections !== undefined) && (
            <p className="text-xs text-muted-foreground">
              {getPreviewCopy(t, previewLocale, 'selectionRangeHint', {
                min: field.minSelections ?? 0,
                max: field.maxSelections ?? field.options.length,
              })}
            </p>
          )}
          <div className="space-y-2 pt-1">
            {field.options.map((opt) => (
              <label
                key={opt.value}
                className="flex items-center gap-2.5 text-sm text-foreground cursor-pointer min-h-[28px]"
              >
                <input
                  type="checkbox"
                  value={opt.value}
                  className="h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
                />
                <span>{previewLocale === 'de' ? opt.label_de : opt.label_en}</span>
              </label>
            ))}
            {field.allowOther && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                <label className="flex items-center gap-2.5 text-sm text-foreground cursor-pointer min-h-[28px]">
                  <input
                    type="checkbox"
                    value="__other__"
                    className="h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span>{getPreviewCopy(t, previewLocale, 'otherOptionLabel')}</span>
                </label>
                <input
                  type="text"
                  aria-label={getPreviewCopy(t, previewLocale, 'otherOptionLabel')}
                  placeholder={getPreviewCopy(t, previewLocale, 'otherPlaceholder')}
                  className="flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground min-h-[34px]"
                />
              </div>
            )}
          </div>
        </fieldset>
      );
    }

    if (field.type === 'date') {
      return (
        <div key={field.id} className="space-y-1.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </label>
          <input
            id={inputId}
            type="date"
            min={field.minDate}
            max={field.maxDate}
            className="w-full sm:w-64 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
          />
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
        </div>
      );
    }

    if (field.type === 'time') {
      return (
        <div key={field.id} className="space-y-1.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
            {label}
            {field.required && (
              <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                *
              </span>
            )}
          </label>
          <input
            id={inputId}
            type="time"
            step={field.stepMinutes ? field.stepMinutes * 60 : undefined}
            className="w-full sm:w-48 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[38px]"
          />
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
        </div>
      );
    }

    if (field.type === 'repeatable_group') {
      const rows = previewRowsMap.get(field.id) ?? [{}];
      return (
        <div
          key={field.id}
          data-testid={`preview-repeatable-${field.id}`}
          className="rounded-lg border border-border bg-muted/20 p-3 sm:p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-foreground">
                {label}
                {field.required && (
                  <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
                    *
                  </span>
                )}
              </h4>
              {help && <p className="text-xs text-muted-foreground mt-0.5">{help}</p>}
              <p className="text-xs text-muted-foreground mt-0.5">
                {getPreviewCopy(t, previewLocale, 'itemsRangeHint', {
                  min: field.minItems,
                  max: field.maxItems,
                })}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`preview-add-row-${field.id}`}
              data-field-id={field.id}
              data-max-items={field.maxItems}
              onClick={controller.handleAddPreviewRow}
              disabled={rows.length >= field.maxItems}
              className="w-full sm:w-auto min-h-[36px]"
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
              <span>{getPreviewCopy(t, previewLocale, 'addRowButton')}</span>
            </Button>
          </div>

          <div className="space-y-3">
            {rows.map((_, rowIdx) => {
              const rowKey = `${field.id}-row-${String(rowIdx)}`;
              return (
                <div
                  key={rowKey}
                  className="rounded-md border border-border bg-background p-3 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">
                      {getPreviewCopy(t, previewLocale, 'rowLabel', { index: rowIdx + 1 })}
                    </span>
                    {rows.length > Math.max(1, field.minItems) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-field-id={field.id}
                        data-row-index={rowIdx}
                        data-min-items={field.minItems}
                        onClick={controller.handleRemovePreviewRow}
                        className="h-8 px-2 text-red-600 dark:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                        <span>{getPreviewCopy(t, previewLocale, 'removeRowButton')}</span>
                      </Button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {field.subFields.map((sub) =>
                      renderSubFieldPreview(sub, rowKey, previewLocale, t),
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // file_upload
    const formats = formatAllowedMimeLabels(field.allowedMimeTypes);
    return (
      <div key={field.id} data-testid={`preview-file-upload-${field.id}`} className="space-y-1.5">
        <span className="block text-sm font-medium text-foreground">
          {label}
          {field.required && (
            <span className="text-red-600 dark:text-red-400 ml-1" aria-hidden="true">
              *
            </span>
          )}
        </span>
        {help && <p className="text-xs text-muted-foreground">{help}</p>}
        <div className="rounded-md border border-dashed border-border bg-muted/20 p-4 text-center space-y-1">
          <Upload className="h-5 w-5 mx-auto text-muted-foreground" aria-hidden="true" />
          <p className="text-xs font-medium text-foreground">
            {getPreviewCopy(t, previewLocale, 'fileUploadDropzone')}
          </p>
          <p
            data-testid={`preview-file-hint-${field.id}`}
            className="text-xs text-muted-foreground"
          >
            {getPreviewCopy(t, previewLocale, 'fileUploadHint', {
              formats,
              maxFiles: field.maxFiles,
              maxSize: field.maxFileSizeMb,
            })}
          </p>
        </div>
      </div>
    );
  };

  return (
    <>
      <DialogHeader className="pr-10 text-left">
        <DialogTitle className="flex items-center gap-2 text-xl font-bold">
          <Eye className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <span>{t('preview.title')}</span>
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {t('preview.description')}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 mt-2">
        {/* Non-persisting notice & Locale switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-border bg-muted/30 p-3">
          <span data-testid="preview-mode-banner" className="text-xs font-medium text-foreground">
            {t('preview.nonPersistingBanner')}
          </span>
          <div
            role="tablist"
            aria-label={t('preview.localeSwitchAria')}
            className="inline-flex rounded-md border border-border bg-background p-0.5 self-start sm:self-auto"
          >
            <button
              type="button"
              id="preview-locale-tab-en"
              role="tab"
              aria-selected={previewLocale === 'en'}
              aria-controls="preview-locale-panel"
              tabIndex={previewLocale === 'en' ? 0 : -1}
              data-testid="preview-locale-en"
              data-locale="en"
              onClick={controller.handleSelectEn}
              onKeyDown={controller.handleLocaleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                previewLocale === 'en'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('preview.tabEnglish')}
            </button>
            <button
              type="button"
              id="preview-locale-tab-de"
              role="tab"
              aria-selected={previewLocale === 'de'}
              aria-controls="preview-locale-panel"
              tabIndex={previewLocale === 'de' ? 0 : -1}
              data-testid="preview-locale-de"
              data-locale="de"
              onClick={controller.handleSelectDe}
              onKeyDown={controller.handleLocaleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                previewLocale === 'de'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('preview.tabGerman')}
            </button>
          </div>
        </div>

        {/* Rendered Client Preview Canvas */}
        <div
          id="preview-locale-panel"
          role="tabpanel"
          aria-labelledby={`preview-locale-tab-${previewLocale}`}
          data-testid="questionnaire-preview-canvas"
          className="rounded-lg border border-border bg-card p-4 sm:p-6 space-y-5"
        >
          <div className="space-y-1.5">
            <h2 data-testid="preview-template-title" className="text-lg font-bold text-foreground">
              {title}
            </h2>
            <p data-testid="preview-template-description" className="text-sm text-muted-foreground">
              {description?.trim()
                ? description
                : getPreviewCopy(t, previewLocale, 'noDescription')}
            </p>
          </div>

          <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
            <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
            <p data-testid="preview-discretion-notice">
              {getPreviewCopy(t, previewLocale, 'discretionNotice')}
            </p>
          </div>

          <div className="space-y-5">
            {template.schemaJson.fields.map((field) => renderField(field))}
          </div>
        </div>
      </div>

      <DialogFooter className="pt-4 border-t mt-4">
        <Button
          type="button"
          variant="outline"
          data-testid="close-preview-btn"
          onClick={onClose}
          className="w-full sm:w-auto min-h-[38px]"
        >
          {t('preview.closeButton')}
        </Button>
      </DialogFooter>
    </>
  );
}

export function QuestionnaireTemplatePreviewModal({
  template,
  isOpen,
  triggerTestId,
  initialPreviewLocale = 'en',
  onClose,
}: QuestionnaireTemplatePreviewModalProps) {
  const t = useTranslations('settings.questionnaires');
  const dialogHandlers = createQuestionnaireDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen && Boolean(template)} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="questionnaire-template-preview-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-3xl max-h-[92vh] overflow-y-auto overflow-x-hidden min-w-0 p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && template && (
          <PreviewBody
            key={`${template.id}-${String(template.version)}-${initialPreviewLocale}`}
            template={template}
            initialPreviewLocale={initialPreviewLocale}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
