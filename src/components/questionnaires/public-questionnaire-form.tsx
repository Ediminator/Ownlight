'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Paperclip,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { QuestionnaireField } from '@/lib/questionnaires/schema';
import {
  saveQuestionnaireDraftAction,
  submitQuestionnaireAction,
} from '@/server/questionnaires/public-actions';
import { Button } from '@/components/ui/button';
import { RepeatableGroupInput } from './repeatable-group-input';
import { FileUploadField } from './file-upload-field';
import {
  areAnswersEqual,
  buildReadOnlyAnswerSummary,
  createPublicQuestionnaireHandlersBundle,
  createPublicQuestionnaireRuntime,
  formatPublicDate,
  formatPublicDateTime,
  formatPublicFileSize,
  getAnswerValue,
  getLocalizedFieldText,
  groupFieldsBySection,
  hydrateInitialAnswers,
  resolvePublicUploadBasePath,
  syncPublicQuestionnaireRuntime,
  type AutosaveStatus,
  type ClientValidationErrors,
  type DraftConflictState,
  type PublicQuestionnaireDto,
  type PublicQuestionnaireFileDto,
  type SaveDraftFn,
  type SubmitQuestionnaireFn,
} from './public-form-helpers';

export interface PublicQuestionnaireFormProps {
  questionnaire: PublicQuestionnaireDto;
  initialFiles: PublicQuestionnaireFileDto[];
  token: string;
  locale: 'en' | 'de';
  studioName: string;
  studioEmail?: string | null;
  onSaveDraft?: SaveDraftFn;
  onSubmit?: SubmitQuestionnaireFn;
  uploadBasePath?: string;
  initialSectionIndex?: number;
  initialConflict?: DraftConflictState | null;
  embeddedMode?: boolean;
}

const OTHER_SENTINEL = '__other__';

function getErr(errors: ClientValidationErrors, key: string): string | undefined {
  return new Map(Object.entries(errors)).get(key);
}

function getStatusBadgeClasses(status: 'sent' | 'in_progress' | 'completed'): string {
  if (status === 'completed') {
    return 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-200';
  }
  if (status === 'in_progress') {
    return 'bg-amber-500/15 text-amber-900 dark:text-amber-200';
  }
  return 'bg-primary/10 text-foreground';
}

function getAutosaveStatusText(
  autosaveStatus: AutosaveStatus,
  autosaveMessage: string | null,
  isDirty: boolean,
  lastSavedAt: string | null,
  locale: 'en' | 'de',
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (autosaveMessage) return autosaveMessage;
  if (autosaveStatus === 'idle') {
    if (isDirty) return t('autosave.unsaved');
    if (lastSavedAt) {
      return t('autosave.savedAt', { time: formatPublicDateTime(lastSavedAt, locale) });
    }
    return t('autosave.idle');
  }
  return t(`autosave.${autosaveStatus}`);
}

interface CompletedSummaryViewProps {
  sections: ReturnType<typeof groupFieldsBySection>;
  answers: Record<string, unknown>;
  files: readonly PublicQuestionnaireFileDto[];
  locale: 'en' | 'de';
  basePath: string;
  embeddedMode?: boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
}

function CompletedSummaryView({
  sections,
  answers,
  files,
  locale,
  basePath,
  embeddedMode = false,
  t,
}: CompletedSummaryViewProps) {
  const SummaryHeadingTag = embeddedMode ? 'h3' : 'h2';
  const SectionHeadingTag = embeddedMode ? 'h4' : 'h3';

  return (
    <section
      data-testid="questionnaire-completed-summary"
      className="space-y-6 rounded-lg border border-border bg-card p-4 sm:p-6 min-w-0"
    >
      <SummaryHeadingTag className="text-lg font-semibold text-foreground">
        {t('completed.summaryHeading')}
      </SummaryHeadingTag>
      {sections.map((section) => (
        <div
          key={section.id}
          className="space-y-4 border-t border-border pt-4 first:border-t-0 first:pt-0"
        >
          {section.title && (
            <div className="space-y-1">
              <SectionHeadingTag className="text-base font-semibold text-foreground">
                {section.title}
              </SectionHeadingTag>
              {section.description && (
                <p className="text-xs text-muted-foreground">{section.description}</p>
              )}
            </div>
          )}

          <dl className="space-y-4">
            {section.fields.map((field) => {
              const summary = buildReadOnlyAnswerSummary(
                field,
                getAnswerValue(answers, field.id),
                files,
                locale,
              );
              const label = getLocalizedFieldText(field.label_en, field.label_de, locale);

              return (
                <div key={field.id} className="space-y-1.5 min-w-0">
                  <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
                  <dd className="text-sm text-foreground break-words">
                    {field.type === 'repeatable_group' ? (
                      summary.rows.length === 0 ? (
                        <span className="text-xs italic text-muted-foreground">
                          {t('completed.noRows')}
                        </span>
                      ) : (
                        <div className="space-y-2">
                          {summary.rows.map((row, rIdx) => (
                            <div
                              key={`${field.id}-sum-${String(rIdx)}`}
                              className="rounded-md border border-border bg-muted/20 p-2.5 text-xs space-y-1"
                            >
                              {field.subFields.map((sf) => {
                                const sfVal = new Map(Object.entries(row)).get(sf.id) ?? '';
                                const sfLabel = getLocalizedFieldText(
                                  sf.label_en,
                                  sf.label_de,
                                  locale,
                                );
                                return (
                                  <div key={sf.id} className="flex flex-wrap gap-1.5">
                                    <span className="font-semibold text-muted-foreground">
                                      {sfLabel}:
                                    </span>
                                    <span className="text-foreground">{sfVal || '—'}</span>
                                  </div>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      )
                    ) : field.type === 'file_upload' ? (
                      summary.files.length === 0 ? (
                        <span className="text-xs italic text-muted-foreground">
                          {t('completed.noFiles')}
                        </span>
                      ) : (
                        <ul className="space-y-1.5">
                          {summary.files.map((f) => (
                            <li
                              key={f.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs"
                            >
                              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                                <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span className="truncate font-medium">{f.originalFilename}</span>
                                <span className="text-muted-foreground">
                                  ({formatPublicFileSize(f.byteSize)})
                                </span>
                              </span>
                              <a
                                href={`${basePath}/${encodeURIComponent(f.id)}`}
                                download={f.originalFilename}
                                data-testid={`completed-file-download-${f.id}`}
                                className="inline-flex items-center gap-1 rounded border border-input bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent min-h-[32px]"
                              >
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{t('fileUpload.downloadLink')}</span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      )
                    ) : summary.text ? (
                      <span className="whitespace-pre-wrap">{summary.text}</span>
                    ) : (
                      <span className="text-xs italic text-muted-foreground">
                        {t('completed.noAnswer')}
                      </span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ))}
    </section>
  );
}

interface FieldRendererProps {
  field: Exclude<QuestionnaireField, { type: 'section' }>;
  value: unknown;
  files: readonly PublicQuestionnaireFileDto[];
  token: string;
  uploadBasePath?: string;
  locale: 'en' | 'de';
  disabled: boolean;
  errors: ClientValidationErrors;
  onFieldEvent: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onRepeatableChange: (nextRows: Record<string, string>[], fieldId?: string) => void;
  onFilesChange: (
    nextIds: string[],
    nextAllFiles: PublicQuestionnaireFileDto[],
    fieldId?: string,
  ) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

function PublicFieldControl({
  field,
  value,
  files,
  token,
  uploadBasePath,
  locale,
  disabled,
  errors,
  onFieldEvent,
  onRepeatableChange,
  onFilesChange,
  t,
}: FieldRendererProps) {
  const label = getLocalizedFieldText(field.label_en, field.label_de, locale);
  const help =
    field.help_en || field.help_de
      ? getLocalizedFieldText(field.help_en ?? '', field.help_de ?? '', locale)
      : '';
  const fieldError = getErr(errors, field.id);
  const inputId = `q-field-${field.id}`;
  const helpId = `${inputId}-help`;
  const errorId = `${inputId}-error`;
  const describedBy =
    [help ? helpId : '', fieldError ? errorId : ''].filter(Boolean).join(' ') || undefined;

  if (field.type === 'repeatable_group') {
    const rows = Array.isArray(value) ? (value as Record<string, string>[]) : [];
    return (
      <RepeatableGroupInput
        field={field}
        rows={rows}
        locale={locale}
        disabled={disabled}
        errors={errors}
        onChange={onRepeatableChange}
      />
    );
  }

  if (field.type === 'file_upload') {
    const selectedIds = Array.isArray(value) ? (value as string[]) : [];
    return (
      <FileUploadField
        field={field}
        token={token}
        uploadBasePath={uploadBasePath}
        files={files}
        selectedFileIds={selectedIds}
        locale={locale}
        disabled={disabled}
        error={fieldError}
        onFilesChanged={onFilesChange}
      />
    );
  }

  if (field.type === 'single_choice') {
    const valObj =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { selected?: string; otherText?: string })
        : {};
    const selected = typeof valObj.selected === 'string' ? valObj.selected : '';
    const otherText = typeof valObj.otherText === 'string' ? valObj.otherText : '';

    return (
      <fieldset
        data-testid={`field-single-choice-${field.id}`}
        aria-invalid={Boolean(fieldError)}
        aria-describedby={describedBy}
        className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-2.5 min-w-0"
      >
        <legend className="text-sm font-semibold text-foreground px-1">
          {label}
          {field.required && (
            <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
              {t('fields.requiredIndicator')}
            </span>
          )}
        </legend>
        {help && (
          <p id={helpId} className="text-xs text-muted-foreground">
            {help}
          </p>
        )}
        <div className="space-y-1.5">
          {field.options.map((opt) => {
            const optId = `${inputId}-${opt.value}`;
            return (
              <label
                key={opt.value}
                htmlFor={optId}
                className="flex items-center gap-3 min-h-[36px] py-1 cursor-pointer text-sm text-foreground"
              >
                <input
                  id={optId}
                  data-testid={`radio-${field.id}-${opt.value}`}
                  type="radio"
                  name={inputId}
                  value={opt.value}
                  data-handler-kind="single"
                  data-field-id={field.id}
                  checked={selected === opt.value}
                  disabled={disabled}
                  onChange={onFieldEvent}
                  className="h-6 w-6 shrink-0 accent-primary"
                />
                <span className="break-words">
                  {getLocalizedFieldText(opt.label_en, opt.label_de, locale)}
                </span>
              </label>
            );
          })}
          {field.allowOther && (
            <div className="space-y-2">
              <label
                htmlFor={`${inputId}-other`}
                className="flex items-center gap-3 min-h-[36px] py-1 cursor-pointer text-sm text-foreground"
              >
                <input
                  id={`${inputId}-other`}
                  data-testid={`radio-${field.id}-__other__`}
                  type="radio"
                  name={inputId}
                  value={OTHER_SENTINEL}
                  data-handler-kind="single"
                  data-field-id={field.id}
                  checked={selected === OTHER_SENTINEL}
                  disabled={disabled}
                  onChange={onFieldEvent}
                  className="h-6 w-6 shrink-0 accent-primary"
                />
                <span>{t('fields.otherOptionLabel')}</span>
              </label>
              {selected === OTHER_SENTINEL && (
                <div className="pl-9 space-y-1">
                  <label
                    htmlFor={`${inputId}-other-text`}
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    {t('fields.otherTextLabel')}
                  </label>
                  <input
                    id={`${inputId}-other-text`}
                    data-testid={`other-text-${field.id}`}
                    type="text"
                    data-handler-kind="single_other"
                    data-field-id={field.id}
                    value={otherText}
                    disabled={disabled}
                    maxLength={500}
                    placeholder={t('fields.otherTextPlaceholder')}
                    onChange={onFieldEvent}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
                  />
                </div>
              )}
            </div>
          )}
        </div>
        {fieldError && (
          <p id={errorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
            {fieldError}
          </p>
        )}
      </fieldset>
    );
  }

  if (field.type === 'multi_choice') {
    const valObj =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { selected?: string[]; otherText?: string })
        : {};
    const selected = Array.isArray(valObj.selected) ? valObj.selected : [];
    const otherText = typeof valObj.otherText === 'string' ? valObj.otherText : '';

    return (
      <fieldset
        data-testid={`field-multi-choice-${field.id}`}
        aria-invalid={Boolean(fieldError)}
        aria-describedby={describedBy}
        className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-2.5 min-w-0"
      >
        <legend className="text-sm font-semibold text-foreground px-1">
          {label}
          {field.required && (
            <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
              {t('fields.requiredIndicator')}
            </span>
          )}
        </legend>
        {help && (
          <p id={helpId} className="text-xs text-muted-foreground">
            {help}
          </p>
        )}
        <div className="space-y-1.5">
          {field.options.map((opt) => {
            const optId = `${inputId}-${opt.value}`;
            return (
              <label
                key={opt.value}
                htmlFor={optId}
                className="flex items-center gap-3 min-h-[36px] py-1 cursor-pointer text-sm text-foreground"
              >
                <input
                  id={optId}
                  data-testid={`checkbox-${field.id}-${opt.value}`}
                  type="checkbox"
                  value={opt.value}
                  data-handler-kind="multi"
                  data-field-id={field.id}
                  checked={selected.includes(opt.value)}
                  disabled={disabled}
                  onChange={onFieldEvent}
                  className="h-6 w-6 shrink-0 accent-primary"
                />
                <span className="break-words">
                  {getLocalizedFieldText(opt.label_en, opt.label_de, locale)}
                </span>
              </label>
            );
          })}
          {field.allowOther && (
            <div className="space-y-2">
              <label
                htmlFor={`${inputId}-other`}
                className="flex items-center gap-3 min-h-[36px] py-1 cursor-pointer text-sm text-foreground"
              >
                <input
                  id={`${inputId}-other`}
                  data-testid={`checkbox-${field.id}-__other__`}
                  type="checkbox"
                  value={OTHER_SENTINEL}
                  data-handler-kind="multi"
                  data-field-id={field.id}
                  checked={selected.includes(OTHER_SENTINEL)}
                  disabled={disabled}
                  onChange={onFieldEvent}
                  className="h-6 w-6 shrink-0 accent-primary"
                />
                <span>{t('fields.otherOptionLabel')}</span>
              </label>
              {selected.includes(OTHER_SENTINEL) && (
                <div className="pl-9 space-y-1">
                  <label
                    htmlFor={`${inputId}-other-text`}
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    {t('fields.otherTextLabel')}
                  </label>
                  <input
                    id={`${inputId}-other-text`}
                    data-testid={`other-text-${field.id}`}
                    type="text"
                    data-handler-kind="multi_other"
                    data-field-id={field.id}
                    value={otherText}
                    disabled={disabled}
                    maxLength={500}
                    placeholder={t('fields.otherTextPlaceholder')}
                    onChange={onFieldEvent}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[40px]"
                  />
                </div>
              )}
            </div>
          )}
        </div>
        {fieldError && (
          <p id={errorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
            {fieldError}
          </p>
        )}
      </fieldset>
    );
  }

  const strValue = typeof value === 'string' ? value : '';
  const placeholder =
    field.type === 'short_text' || field.type === 'long_text'
      ? getLocalizedFieldText(field.placeholder_en ?? '', field.placeholder_de ?? '', locale)
      : '';

  return (
    <div className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-1.5 min-w-0">
      <label htmlFor={inputId} className="block text-sm font-semibold text-foreground break-words">
        {label}
        {field.required && (
          <span className="ml-1 text-red-600 dark:text-red-400" aria-hidden="true">
            {t('fields.requiredIndicator')}
          </span>
        )}
      </label>
      {help && (
        <p id={helpId} className="text-xs text-muted-foreground leading-relaxed">
          {help}
        </p>
      )}

      {field.type === 'long_text' ? (
        <textarea
          id={inputId}
          data-testid={`input-${field.id}`}
          data-handler-kind="text"
          data-field-id={field.id}
          value={strValue}
          onChange={onFieldEvent}
          disabled={disabled}
          maxLength={field.maxLength}
          rows={4}
          placeholder={placeholder || undefined}
          aria-required={field.required}
          aria-invalid={Boolean(fieldError)}
          aria-describedby={describedBy}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[96px]"
        />
      ) : (
        <input
          id={inputId}
          data-testid={`input-${field.id}`}
          data-handler-kind="text"
          data-field-id={field.id}
          type={field.type === 'date' ? 'date' : field.type === 'time' ? 'time' : 'text'}
          value={strValue}
          onChange={onFieldEvent}
          disabled={disabled}
          maxLength={field.type === 'short_text' ? field.maxLength : undefined}
          min={field.type === 'date' ? field.minDate : undefined}
          max={field.type === 'date' ? field.maxDate : undefined}
          step={field.type === 'time' && field.stepMinutes ? field.stepMinutes * 60 : undefined}
          placeholder={placeholder || undefined}
          aria-required={field.required}
          aria-invalid={Boolean(fieldError)}
          aria-describedby={describedBy}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground min-h-[42px]"
        />
      )}

      {fieldError && (
        <p id={errorId} role="alert" className="text-xs text-red-600 dark:text-red-400">
          {fieldError}
        </p>
      )}
    </div>
  );
}

export function PublicQuestionnaireForm({
  questionnaire,
  initialFiles,
  token,
  locale,
  studioName,
  studioEmail,
  onSaveDraft = saveQuestionnaireDraftAction,
  onSubmit = submitQuestionnaireAction,
  uploadBasePath,
  initialSectionIndex = 0,
  initialConflict = null,
  embeddedMode = false,
}: PublicQuestionnaireFormProps) {
  const t = useTranslations('publicQuestionnaire');

  const initialHydrated = React.useMemo(
    () =>
      hydrateInitialAnswers(
        questionnaire.schemaSnapshot,
        questionnaire.status,
        questionnaire.draftAnswers,
        questionnaire.submittedAnswers,
        initialFiles,
      ),
    [questionnaire, initialFiles],
  );

  const [answers, setAnswers] = React.useState<Record<string, unknown>>(initialHydrated);
  const [savedSnapshot, setSavedSnapshot] =
    React.useState<Record<string, unknown>>(initialHydrated);
  const [files, setFiles] = React.useState<PublicQuestionnaireFileDto[]>(initialFiles);
  const [status, setStatus] = React.useState<'sent' | 'in_progress' | 'completed'>(
    questionnaire.status,
  );
  const [revision, setRevision] = React.useState<number>(questionnaire.draftRevision);
  const [submittedAt, setSubmittedAt] = React.useState<string | null>(questionnaire.submittedAt);
  const [lastSavedAt, setLastSavedAt] = React.useState<string | null>(questionnaire.draftSavedAt);
  const [autosaveStatus, setAutosaveStatus] = React.useState<AutosaveStatus>(
    initialConflict ? 'conflict' : 'idle',
  );
  const [autosaveMessage, setAutosaveMessage] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState<DraftConflictState | null>(initialConflict);
  const [errors, setErrors] = React.useState<ClientValidationErrors>({});
  const [sectionIndex, setSectionIndex] = React.useState<number>(initialSectionIndex);
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const isDirty = React.useMemo(
    () => status !== 'completed' && !areAnswersEqual(answers, savedSnapshot),
    [answers, savedSnapshot, status],
  );

  const sections = React.useMemo(
    () => groupFieldsBySection(questionnaire.schemaSnapshot, locale),
    [questionnaire.schemaSnapshot, locale],
  );

  const [runtime] = React.useState(() =>
    createPublicQuestionnaireRuntime({
      answers: initialHydrated,
      status: questionnaire.status,
      revision: questionnaire.draftRevision,
      isDirty: false,
    }),
  );

  React.useEffect(() => {
    syncPublicQuestionnaireRuntime(runtime, { answers, status, revision, isDirty });
  }, [runtime, answers, status, revision, isDirty]);

  const handlers = React.useMemo(
    () =>
      createPublicQuestionnaireHandlersBundle({
        token,
        schema: questionnaire.schemaSnapshot,
        locale,
        t: t as (key: string, params?: Record<string, string | number>) => string,
        runtime,
        sectionCount: sections.length,
        setAnswers,
        setSavedSnapshot,
        setRevision,
        setStatus,
        setSubmittedAt,
        setLastSavedAt,
        setAutosaveStatus,
        setAutosaveMessage,
        setConflict,
        setErrors,
        setSectionIndex,
        setIsSubmitting,
        setSubmitError,
        onFilesUpdated: setFiles,
        onSaveDraft,
        onSubmit,
      }),
    [
      token,
      questionnaire.schemaSnapshot,
      locale,
      t,
      runtime,
      sections.length,
      onSaveDraft,
      onSubmit,
    ],
  );

  React.useEffect(() => {
    return () => {
      handlers.controller.dispose();
    };
  }, [handlers]);

  React.useEffect(() => {
    if (!isDirty || status === 'completed') return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isDirty, status]);

  const safeSectionIdx = Math.min(Math.max(sectionIndex, 0), Math.max(0, sections.length - 1));
  const activeSection = sections.at(safeSectionIdx);
  const uploadPath = resolvePublicUploadBasePath(token, uploadBasePath);
  const statusText = getAutosaveStatusText(
    autosaveStatus,
    autosaveMessage,
    isDirty,
    lastSavedAt,
    locale,
    t as (key: string, params?: Record<string, string | number>) => string,
  );
  const headerTitle = questionnaire.title.trim() ? questionnaire.title : t('pageTitle');
  const hasDateBadges = Boolean(questionnaire.dueAt ?? questionnaire.validUntil);
  const TitleTag = embeddedMode ? 'h2' : 'h1';
  const SectionHeadingTag = embeddedMode ? 'h3' : 'h2';

  return (
    <div
      data-testid="public-questionnaire-view"
      className={
        embeddedMode
          ? 'w-full min-w-0 space-y-6 p-4 sm:p-6'
          : 'mx-auto w-full max-w-3xl px-3 sm:px-6 py-6 sm:py-10 space-y-6 min-w-0'
      }
    >
      {/* Header */}
      <header className="space-y-3 border-b border-border pb-5 min-w-0">
        <div
          className={`flex flex-wrap items-center gap-2 ${embeddedMode ? 'justify-end' : 'justify-between'}`}
        >
          {!embeddedMode && (
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {studioName}
            </p>
          )}
          <span
            data-testid="questionnaire-status-badge"
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${getStatusBadgeClasses(status)}`}
          >
            {status === 'completed' && <Lock className="h-3 w-3" aria-hidden="true" />}
            <span>{t(`status.${status}`)}</span>
          </span>
        </div>

        <TitleTag
          className={
            embeddedMode
              ? 'text-xl sm:text-2xl font-bold tracking-tight text-foreground break-words'
              : 'text-2xl sm:text-3xl font-bold tracking-tight text-foreground break-words'
          }
        >
          {headerTitle}
        </TitleTag>

        {questionnaire.description && (
          <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-wrap break-words">
            {questionnaire.description}
          </p>
        )}

        {hasDateBadges && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {questionnaire.dueAt && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-3 py-1">
                <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('dueAtLabel', { date: formatPublicDate(questionnaire.dueAt, locale) })}
                </span>
              </span>
            )}
            {questionnaire.validUntil && status !== 'completed' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-3 py-1">
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('validUntilLabel', {
                    date: formatPublicDate(questionnaire.validUntil, locale),
                  })}
                </span>
              </span>
            )}
          </div>
        )}
      </header>

      {/* GDPR Art. 9 / Art. 15(4) Discretion Banner */}
      <section
        data-testid="art9-discretion-banner"
        className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-amber-950 dark:text-amber-100 space-y-1.5 min-w-0"
      >
        <div className="flex items-start gap-2.5">
          <ShieldCheck
            className="h-5 w-5 mt-0.5 shrink-0 text-amber-700 dark:text-amber-300"
            aria-hidden="true"
          />
          <div className="space-y-1 min-w-0">
            <SectionHeadingTag className="text-sm font-semibold">
              {t('art9Banner.title')}
            </SectionHeadingTag>
            <p className="text-xs leading-relaxed">{t('art9Banner.body')}</p>
          </div>
        </div>
      </section>

      {/* Completed Confirmation Summary OR Interactive Form */}
      {status === 'completed' ? (
        <>
          <section
            data-testid="questionnaire-completed-banner"
            role="status"
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 sm:p-5 text-emerald-950 dark:text-emerald-100 space-y-2"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2
                className="h-6 w-6 mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <SectionHeadingTag className="text-base font-semibold">
                  {t('completed.title')}
                </SectionHeadingTag>
                <p className="text-sm leading-relaxed">
                  {t('completed.message', {
                    date: formatPublicDateTime(submittedAt ?? new Date().toISOString(), locale),
                    studioName,
                  })}
                </p>
              </div>
            </div>
          </section>

          <CompletedSummaryView
            sections={sections}
            answers={answers}
            files={files}
            locale={locale}
            basePath={uploadPath}
            embeddedMode={embeddedMode}
            t={t as (key: string, params?: Record<string, string | number>) => string}
          />
        </>
      ) : (
        <form
          onSubmit={handlers.handleFormSubmit}
          noValidate
          data-testid="public-questionnaire-form"
          className="space-y-6 min-w-0"
        >
          {/* Optimistic Revision Conflict Banner */}
          {conflict && (
            <section
              data-testid="draft-conflict-banner"
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-red-800 dark:text-red-200 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-5 w-5 mt-0.5 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <SectionHeadingTag className="text-sm font-semibold">
                    {t('conflictBanner.title', { serverRevision: conflict.serverRevision })}
                  </SectionHeadingTag>
                  <p className="text-xs leading-relaxed">
                    {t('conflictBanner.message', { clientRevision: conflict.clientRevision })}
                  </p>
                </div>
              </div>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  data-testid="reload-latest-btn"
                  data-action-kind="reload"
                  onClick={handlers.handleActionClick}
                  className="w-full sm:w-auto min-h-[38px] gap-1.5"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>{t('conflictBanner.reloadButton')}</span>
                </Button>
              </div>
            </section>
          )}

          {/* Live Autosave Status */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
            <p
              data-testid="autosave-status"
              aria-live="polite"
              className={`text-xs ${
                autosaveStatus === 'error' || autosaveStatus === 'conflict'
                  ? 'text-red-600 dark:text-red-400 font-medium'
                  : 'text-muted-foreground'
              }`}
            >
              {statusText}
            </p>
            {sections.length > 1 && (
              <span className="text-xs font-medium text-muted-foreground shrink-0">
                {t('sections.stepCounter', {
                  current: safeSectionIdx + 1,
                  total: sections.length,
                })}
              </span>
            )}
          </div>

          {/* Section Navigation */}
          {sections.length > 1 && (
            <nav aria-label={t('sections.navAriaLabel')} className="flex flex-wrap gap-2 min-w-0">
              {sections.map((sec, idx) => {
                const isActive = idx === safeSectionIdx;
                return (
                  <Button
                    key={sec.id}
                    type="button"
                    variant={isActive ? 'default' : 'outline'}
                    data-testid={`section-tab-${String(idx)}`}
                    data-action-kind="section"
                    data-section-index={idx}
                    aria-current={isActive ? 'step' : undefined}
                    onClick={handlers.handleActionClick}
                    className={`max-w-full whitespace-normal text-left h-auto py-2 min-h-[36px] ${
                      isActive ? 'bg-primary text-primary-foreground' : ''
                    }`}
                  >
                    {sec.title ?? String(idx + 1)}
                  </Button>
                );
              })}
            </nav>
          )}

          {/* Active Section Fields */}
          {activeSection && (
            <section
              data-testid={`questionnaire-section-${String(safeSectionIdx)}`}
              className="space-y-4 min-w-0"
            >
              {activeSection.title && (
                <div className="space-y-1">
                  <SectionHeadingTag className="text-lg font-semibold text-foreground">
                    {activeSection.title}
                  </SectionHeadingTag>
                  {activeSection.description && (
                    <p className="text-sm text-muted-foreground">{activeSection.description}</p>
                  )}
                </div>
              )}

              <div className="space-y-4">
                {activeSection.fields.map((field) => (
                  <PublicFieldControl
                    key={field.id}
                    field={field}
                    value={getAnswerValue(answers, field.id)}
                    files={files}
                    token={token}
                    uploadBasePath={uploadBasePath}
                    locale={locale}
                    disabled={isSubmitting || Boolean(conflict)}
                    errors={errors}
                    onFieldEvent={handlers.handleFieldEvent}
                    onRepeatableChange={handlers.handleRepeatableFieldChange}
                    onFilesChange={handlers.handleFieldFilesChange}
                    t={t as (key: string, params?: Record<string, string | number>) => string}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Submit Validation / Server Error Alert */}
          {submitError && (
            <div
              data-testid="submit-error-banner"
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          )}

          {/* Section Prev/Next + Manual Save Draft + Submit Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-border pt-4">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {sections.length > 1 && safeSectionIdx > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="prev-section-btn"
                  data-action-kind="section"
                  data-section-index={safeSectionIdx - 1}
                  onClick={handlers.handleActionClick}
                  className="w-full sm:w-auto min-h-[40px]"
                >
                  {t('sections.previousButton')}
                </Button>
              )}
              {sections.length > 1 && safeSectionIdx < sections.length - 1 && (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="next-section-btn"
                  data-action-kind="section"
                  data-section-index={safeSectionIdx + 1}
                  onClick={handlers.handleActionClick}
                  className="w-full sm:w-auto min-h-[40px]"
                >
                  {t('sections.nextButton')}
                </Button>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <Button
                type="button"
                variant="outline"
                data-testid="save-draft-btn"
                data-action-kind="save"
                disabled={isSubmitting || autosaveStatus === 'saving' || Boolean(conflict)}
                onClick={handlers.handleActionClick}
                className="w-full sm:w-auto min-h-[40px] gap-1.5"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>
                  {autosaveStatus === 'saving' ? t('actions.savingDraft') : t('actions.saveDraft')}
                </span>
              </Button>
              <Button
                type="submit"
                data-testid="submit-questionnaire-btn"
                disabled={isSubmitting || Boolean(conflict)}
                className="w-full sm:w-auto min-h-[40px] gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>{isSubmitting ? t('actions.submitting') : t('actions.submit')}</span>
              </Button>
            </div>
          </div>

          <p data-testid="submit-lock-hint" className="text-xs text-muted-foreground sm:text-right">
            {t('actions.submitLockHint')}
          </p>
        </form>
      )}

      {/* Footer */}
      {!embeddedMode && (
        <footer className="border-t border-border pt-4 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
          <span>{t('studioFooter', { studioName })}</span>
          {studioEmail && (
            <a
              href={`mailto:${studioEmail}`}
              className="underline hover:text-foreground min-h-[24px] inline-flex items-center"
            >
              {studioEmail}
            </a>
          )}
        </footer>
      )}
    </div>
  );
}
