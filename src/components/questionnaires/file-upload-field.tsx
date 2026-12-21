'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2, Paperclip, Trash2, Upload } from 'lucide-react';
import type { QuestionnaireField } from '@/lib/questionnaires/schema';
import { Button } from '@/components/ui/button';
import {
  createFileUploadDomHandlersFromProps,
  formatAllowedTypesHint,
  formatPublicFileSize,
  getAcceptAttribute,
  getLocalizedFieldText,
  resolvePublicUploadBasePath,
  type PublicQuestionnaireFileDto,
} from './public-form-helpers';

export interface FileUploadFieldProps {
  field: Extract<QuestionnaireField, { type: 'file_upload' }>;
  token: string;
  uploadBasePath?: string;
  files: readonly PublicQuestionnaireFileDto[];
  selectedFileIds: readonly string[];
  locale: 'en' | 'de';
  disabled?: boolean;
  error?: string;
  onFilesChanged: (
    nextFileIds: string[],
    nextAllFiles: PublicQuestionnaireFileDto[],
    fieldId?: string,
  ) => void;
}

export function FileUploadField({
  field,
  token,
  uploadBasePath,
  files,
  selectedFileIds,
  locale,
  disabled = false,
  error,
  onFilesChanged,
}: FileUploadFieldProps) {
  const t = useTranslations('publicQuestionnaire');
  const [isUploading, setIsUploading] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const handlers = React.useMemo(
    () =>
      createFileUploadDomHandlersFromProps({
        field,
        token,
        uploadBasePath,
        t: t as (key: string, params?: Record<string, string | number>) => string,
        files,
        selectedFileIds,
        setIsUploading,
        setDeletingId,
        setLocalError,
        onFilesChanged,
      }),
    [field, token, uploadBasePath, t, files, selectedFileIds, onFilesChanged],
  );

  const basePath = React.useMemo(
    () => resolvePublicUploadBasePath(token, uploadBasePath),
    [token, uploadBasePath],
  );

  const fieldFiles = React.useMemo(
    () => files.filter((f) => f.fieldId === field.id),
    [files, field.id],
  );

  const label = getLocalizedFieldText(field.label_en, field.label_de, locale);
  const help =
    field.help_en || field.help_de
      ? getLocalizedFieldText(field.help_en ?? '', field.help_de ?? '', locale)
      : '';
  const typesHint = formatAllowedTypesHint(field.allowedMimeTypes);
  const inputId = `q-file-${field.id}`;
  const labelId = `${inputId}-label`;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const activeError = localError ?? error;
  const uploadDisabled = disabled || isUploading || fieldFiles.length >= field.maxFiles;

  return (
    <div
      data-testid={`file-upload-field-${field.id}`}
      className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <span id={labelId} className="text-sm font-semibold text-foreground break-words">
          {label}
          {field.required && (
            <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
              {t('fields.requiredIndicator')}
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          {t('fileUpload.uploadedCount', { count: fieldFiles.length, max: field.maxFiles })}
        </span>
      </div>

      {help && <p className="text-xs text-muted-foreground leading-relaxed">{help}</p>}

      <p id={hintId} className="text-xs text-muted-foreground">
        {t('fileUpload.limitsHint', {
          types: typesHint,
          maxFiles: field.maxFiles,
          maxSizeMb: field.maxFileSizeMb,
        })}
      </p>

      {!disabled && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 min-w-0">
          <input
            id={inputId}
            data-testid={`file-input-${field.id}`}
            type="file"
            accept={getAcceptAttribute(field.allowedMimeTypes)}
            disabled={uploadDisabled}
            onChange={handlers.handleFileInputChange}
            aria-labelledby={labelId}
            aria-required={field.required}
            aria-invalid={Boolean(activeError)}
            aria-describedby={activeError ? `${hintId} ${errorId}` : hintId}
            className="peer sr-only"
          />
          <label
            htmlFor={inputId}
            data-testid={`file-trigger-${field.id}`}
            className={`inline-flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 min-h-[36px] w-full sm:w-auto peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 ring-offset-background ${
              uploadDisabled ? 'pointer-events-none opacity-50' : 'cursor-pointer'
            }`}
          >
            <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t('fileUpload.selectFileLabel')}</span>
          </label>
          {isUploading && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground shrink-0"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{t('fileUpload.uploading')}</span>
            </span>
          )}
        </div>
      )}

      {activeError && (
        <p
          id={errorId}
          data-testid={`file-error-${field.id}`}
          role="alert"
          className="text-xs text-red-600 dark:text-red-400"
        >
          {activeError}
        </p>
      )}

      {fieldFiles.length > 0 && (
        <ul className="space-y-2 pt-1" data-testid={`file-list-${field.id}`}>
          {fieldFiles.map((file) => {
            const downloadHref = `${basePath}/${encodeURIComponent(file.id)}`;
            const isDeleting = deletingId === file.id;
            return (
              <li
                key={file.id}
                data-testid={`file-item-${file.id}`}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 min-w-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Paperclip
                    className="h-4 w-4 text-muted-foreground shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground truncate">
                      {file.originalFilename}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatPublicFileSize(file.byteSize)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                  <a
                    href={downloadHref}
                    download={file.originalFilename}
                    data-testid={`file-download-${file.id}`}
                    className="inline-flex items-center gap-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent min-h-[36px]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('fileUpload.downloadLink')}</span>
                  </a>

                  {!disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`file-delete-${file.id}`}
                      data-file-id={file.id}
                      aria-label={t('fileUpload.removeFileAria', {
                        filename: file.originalFilename,
                      })}
                      disabled={isDeleting || isUploading}
                      onClick={handlers.handleDeleteClick}
                      className="min-h-[36px] min-w-[36px] text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
