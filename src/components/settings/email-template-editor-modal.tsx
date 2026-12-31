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
import { AlertTriangle, Bold, Eye, Italic, Link2, List, ShieldAlert, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EmailTemplate } from '@/server/db/schema/automations';
import {
  EMAIL_TOKEN_GROUPS,
  createEmailDialogHandlers,
  createEmailTemplateEditorController,
  extractUnknownTokensFromForm,
  initialEmailTemplateFormData,
  type EmailTemplateActiveField,
  type EmailTemplateErrorKey,
  type EmailTemplateFormData,
  type EmailTemplateFormErrors,
  type EmailTemplateLocale,
} from './email-templates-helpers';

export interface EmailTemplateEditorModalProps {
  template: EmailTemplate | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  initialErrors?: EmailTemplateFormErrors;
  initialTab?: EmailTemplateLocale;
  onClose: () => void;
  onSave: (
    formData: EmailTemplateFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string; field?: EmailTemplateErrorKey }>;
  onPreviewUnsaved?: (draft: EmailTemplateFormData) => void;
}

interface EditorFormProps {
  template: EmailTemplate | null;
  initialErrors?: EmailTemplateFormErrors;
  initialTab?: EmailTemplateLocale;
  onClose: () => void;
  onSave: (
    formData: EmailTemplateFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string; field?: EmailTemplateErrorKey }>;
  onPreviewUnsaved?: (draft: EmailTemplateFormData) => void;
}

function EmailTemplateEditorForm({
  template,
  initialErrors,
  initialTab = 'en',
  onClose,
  onSave,
  onPreviewUnsaved,
}: EditorFormProps) {
  const t = useTranslations('settings.emails');
  const tTemplates = useTranslations('settings.emails.templates');

  const [formData, setFormData] = React.useState<EmailTemplateFormData>(() =>
    initialEmailTemplateFormData(template),
  );
  const [errors, setErrors] = React.useState<EmailTemplateFormErrors>(initialErrors ?? {});
  const [activeTab, setActiveTab] = React.useState<EmailTemplateLocale>(initialTab);
  const [activeField, setActiveField] = React.useState<EmailTemplateActiveField>(
    initialTab === 'de' ? 'bodyDe' : 'bodyEn',
  );
  const [announcement, setAnnouncement] = React.useState('');
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [selection, setSelection] = React.useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });

  const controller = createEmailTemplateEditorController({
    template,
    formData,
    setFormData,
    setErrors,
    activeTab,
    setActiveTab,
    activeField,
    setActiveField,
    selection,
    setSelection,
    setAnnouncement,
    setIsSubmitting,
    onClose,
    onSave,
    onPreviewUnsaved,
    t: tTemplates,
  });

  const unknownTokens = extractUnknownTokensFromForm(formData);
  const errorCount = Object.values(errors).filter(Boolean).length;
  const hasEnErrors = Boolean(errors.subjectEn ?? errors.bodyEn);
  const hasDeErrors = Boolean(errors.subjectDe ?? errors.bodyDe);

  return (
    <>
      <DialogHeader className="pr-10 text-left">
        <DialogTitle className="text-xl font-bold text-foreground">
          {template ? t('templates.editor.editTitle') : t('templates.editor.createTitle')}
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {t('templates.editor.description')}
        </DialogDescription>
      </DialogHeader>

      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="email-editor-announcement"
      >
        {announcement}
      </div>

      <form onSubmit={controller.handleSubmit} noValidate className="space-y-5 mt-2 min-w-0">
        {errorCount > 0 && (
          <div
            role="alert"
            data-testid="email-editor-error-summary"
            className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {errors.form ?? t('templates.editor.validationSummary', { count: errorCount })}
            </span>
          </div>
        )}

        {/* Metadata Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="email-template-name"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('templates.editor.nameLabel')}{' '}
              <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="email-template-name"
              type="text"
              required
              data-testid="email-template-name-input"
              value={formData.name}
              onChange={controller.handleNameChange}
              placeholder={t('templates.editor.namePlaceholder')}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'email-template-name-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.name && (
              <p
                id="email-template-name-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.name}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="email-template-slug"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('templates.editor.slugLabel')}{' '}
              <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="email-template-slug"
              type="text"
              required
              data-testid="email-template-slug-input"
              value={formData.slug}
              onChange={controller.handleSlugChange}
              placeholder={t('templates.editor.slugPlaceholder')}
              aria-invalid={Boolean(errors.slug)}
              aria-describedby={
                errors.slug ? 'email-template-slug-error' : 'email-template-slug-help'
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.slug ? (
              <p
                id="email-template-slug-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.slug}
              </p>
            ) : (
              <p id="email-template-slug-help" className="text-xs text-muted-foreground mt-1">
                {t('templates.editor.slugHelp')}
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="email-template-description"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('templates.editor.descriptionLabel')}
            </label>
            <input
              id="email-template-description"
              type="text"
              data-testid="email-template-description-input"
              value={formData.description}
              onChange={controller.handleDescriptionChange}
              placeholder={t('templates.editor.descriptionPlaceholder')}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? 'email-template-description-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
            />
            {errors.description && (
              <p
                id="email-template-description-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 mt-1"
              >
                {errors.description}
              </p>
            )}
          </div>
        </div>

        {/* Category Radio Cards (>= 44px height) */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">
            {t('templates.editor.categoryLabel')}
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label
              htmlFor="email-template-category-transactional"
              className={cn(
                'flex items-start gap-3 rounded-md border p-3 min-h-[44px] cursor-pointer transition-colors',
                formData.category === 'transactional'
                  ? 'border-primary bg-primary/5'
                  : 'border-input hover:bg-muted/30',
              )}
            >
              <input
                id="email-template-category-transactional"
                type="radio"
                name="email-template-category"
                value="transactional"
                data-testid="email-template-category-transactional"
                checked={formData.category === 'transactional'}
                onChange={controller.handleCategoryRadioChange}
                className="mt-1 h-4 w-4 border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
              />
              <span className="text-sm font-medium text-foreground block">
                {t('templates.editor.categoryTransactionalTitle')}
                <span className="block text-xs font-normal text-muted-foreground mt-0.5">
                  {t('templates.editor.categoryTransactionalDesc')}
                </span>
              </span>
            </label>

            <label
              htmlFor="email-template-category-marketing"
              className={cn(
                'flex items-start gap-3 rounded-md border p-3 min-h-[44px] cursor-pointer transition-colors',
                formData.category === 'marketing'
                  ? 'border-primary bg-primary/5'
                  : 'border-input hover:bg-muted/30',
              )}
            >
              <input
                id="email-template-category-marketing"
                type="radio"
                name="email-template-category"
                value="marketing"
                data-testid="email-template-category-marketing"
                checked={formData.category === 'marketing'}
                onChange={controller.handleCategoryRadioChange}
                className="mt-1 h-4 w-4 border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
              />
              <span className="text-sm font-medium text-foreground block">
                {t('templates.editor.categoryMarketingTitle')}
                <span className="block text-xs font-normal text-muted-foreground mt-0.5">
                  {t('templates.editor.categoryMarketingDesc')}
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        {/* Prominent GDPR / UWG § 7 Marketing Consent Gate Banner (AC-2) */}
        {formData.category === 'marketing' && (
          <div
            role="note"
            data-testid="email-template-marketing-consent-banner"
            className="flex items-start gap-2.5 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5 min-w-0">
              <p className="font-semibold text-xs uppercase tracking-wide">
                {t('templates.editor.marketingConsentTitle')}
              </p>
              <p className="text-xs break-words">{t('templates.editor.marketingConsentBody')}</p>
            </div>
          </div>
        )}

        {/* Include HTML Part Checkbox (>= 44px height) */}
        <label
          htmlFor="email-template-include-html"
          className="flex items-start gap-3 rounded-md border border-input p-3 min-h-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
        >
          <input
            id="email-template-include-html"
            type="checkbox"
            data-testid="email-template-include-html-toggle"
            checked={formData.includeHtmlPart}
            onChange={controller.handleIncludeHtmlChange}
            className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring"
          />
          <span className="text-sm font-medium text-foreground block">
            {t('templates.editor.includeHtmlPartLabel')}
            <span className="block text-xs font-normal text-muted-foreground mt-0.5">
              {t('templates.editor.includeHtmlPartHelp')}
            </span>
          </span>
        </label>

        {/* Unknown Merge Token Warning Banner (AC-3) */}
        {unknownTokens.length > 0 && (
          <div
            role="status"
            data-testid="email-template-unknown-tokens-warning"
            className="flex items-start gap-2.5 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5 min-w-0">
              <p className="font-semibold text-xs">{t('templates.editor.unknownTokensTitle')}</p>
              <p className="text-xs break-words">
                {t('templates.editor.unknownTokensBody', {
                  tokens: unknownTokens.map((tok) => `{{${tok}}}`).join(', '),
                })}
              </p>
            </div>
          </div>
        )}

        {/* Language Tabs + Subject / Body Inputs */}
        <div className="space-y-3 rounded-lg border border-border p-3 sm:p-4 bg-muted/10">
          <div
            role="tablist"
            aria-label={t('templates.editor.languageTabsAria')}
            className="inline-flex rounded-md border border-border bg-background p-0.5"
          >
            <button
              type="button"
              id="email-editor-tab-en"
              role="tab"
              aria-selected={activeTab === 'en'}
              aria-controls="email-editor-tabpanel"
              tabIndex={activeTab === 'en' ? 0 : -1}
              data-testid="email-editor-tab-en"
              data-locale="en"
              onClick={controller.handleTabClick}
              onKeyDown={controller.handleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring inline-flex items-center gap-1.5',
                activeTab === 'en'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{t('templates.editor.tabEnglish')}</span>
              {hasEnErrors && (
                <>
                  <span
                    aria-hidden="true"
                    data-testid="email-editor-tab-en-error-dot"
                    className={cn(
                      'h-2 w-2 rounded-full shrink-0',
                      activeTab === 'en'
                        ? 'bg-red-400 dark:bg-red-600'
                        : 'bg-red-600 dark:bg-red-400',
                    )}
                  />
                  <span className="sr-only">({t('templates.editor.tabHasErrors')})</span>
                </>
              )}
            </button>
            <button
              type="button"
              id="email-editor-tab-de"
              role="tab"
              aria-selected={activeTab === 'de'}
              aria-controls="email-editor-tabpanel"
              tabIndex={activeTab === 'de' ? 0 : -1}
              data-testid="email-editor-tab-de"
              data-locale="de"
              onClick={controller.handleTabClick}
              onKeyDown={controller.handleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring inline-flex items-center gap-1.5',
                activeTab === 'de'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{t('templates.editor.tabGerman')}</span>
              {hasDeErrors && (
                <>
                  <span
                    aria-hidden="true"
                    data-testid="email-editor-tab-de-error-dot"
                    className={cn(
                      'h-2 w-2 rounded-full shrink-0',
                      activeTab === 'de'
                        ? 'bg-red-400 dark:bg-red-600'
                        : 'bg-red-600 dark:bg-red-400',
                    )}
                  />
                  <span className="sr-only">({t('templates.editor.tabHasErrors')})</span>
                </>
              )}
            </button>
          </div>

          <div
            id="email-editor-tabpanel"
            role="tabpanel"
            aria-labelledby={`email-editor-tab-${activeTab}`}
            className="space-y-3"
          >
            {activeTab === 'en' ? (
              <>
                <div>
                  <label
                    htmlFor="email-template-subject-en"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('templates.editor.subjectEnLabel')}{' '}
                    <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="email-template-subject-en"
                    type="text"
                    required
                    data-testid="email-template-subject-en-input"
                    data-field="subjectEn"
                    value={formData.subjectEn}
                    onChange={controller.handleSubjectEnChange}
                    onFocus={controller.handleFieldFocusOrSelect}
                    onSelect={controller.handleFieldFocusOrSelect}
                    placeholder={t('templates.editor.subjectPlaceholder')}
                    aria-invalid={Boolean(errors.subjectEn)}
                    aria-describedby={
                      errors.subjectEn ? 'email-template-subject-en-error' : undefined
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                  />
                  {errors.subjectEn && (
                    <p
                      id="email-template-subject-en-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.subjectEn}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="email-template-body-en"
                      className="block text-sm font-medium text-foreground"
                    >
                      {t('templates.editor.bodyEnLabel')}{' '}
                      <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                        *
                      </span>
                    </label>
                  </div>
                  <textarea
                    id="email-template-body-en"
                    rows={7}
                    required
                    data-testid="email-template-body-en-textarea"
                    data-field="bodyEn"
                    value={formData.bodyEn}
                    onChange={controller.handleBodyEnChange}
                    onFocus={controller.handleFieldFocusOrSelect}
                    onSelect={controller.handleFieldFocusOrSelect}
                    placeholder={t('templates.editor.bodyPlaceholder')}
                    aria-invalid={Boolean(errors.bodyEn)}
                    aria-describedby={
                      errors.bodyEn
                        ? 'email-template-body-en-error'
                        : 'email-template-markdown-guidance'
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  {errors.bodyEn && (
                    <p
                      id="email-template-body-en-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.bodyEn}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <>
                <div>
                  <label
                    htmlFor="email-template-subject-de"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('templates.editor.subjectDeLabel')}{' '}
                    <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="email-template-subject-de"
                    type="text"
                    required
                    data-testid="email-template-subject-de-input"
                    data-field="subjectDe"
                    value={formData.subjectDe}
                    onChange={controller.handleSubjectDeChange}
                    onFocus={controller.handleFieldFocusOrSelect}
                    onSelect={controller.handleFieldFocusOrSelect}
                    placeholder={t('templates.editor.subjectPlaceholder')}
                    aria-invalid={Boolean(errors.subjectDe)}
                    aria-describedby={
                      errors.subjectDe ? 'email-template-subject-de-error' : undefined
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
                  />
                  {errors.subjectDe && (
                    <p
                      id="email-template-subject-de-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.subjectDe}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="email-template-body-de"
                      className="block text-sm font-medium text-foreground"
                    >
                      {t('templates.editor.bodyDeLabel')}{' '}
                      <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                        *
                      </span>
                    </label>
                  </div>
                  <textarea
                    id="email-template-body-de"
                    rows={7}
                    required
                    data-testid="email-template-body-de-textarea"
                    data-field="bodyDe"
                    value={formData.bodyDe}
                    onChange={controller.handleBodyDeChange}
                    onFocus={controller.handleFieldFocusOrSelect}
                    onSelect={controller.handleFieldFocusOrSelect}
                    placeholder={t('templates.editor.bodyPlaceholder')}
                    aria-invalid={Boolean(errors.bodyDe)}
                    aria-describedby={
                      errors.bodyDe
                        ? 'email-template-body-de-error'
                        : 'email-template-markdown-guidance'
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  {errors.bodyDe && (
                    <p
                      id="email-template-body-de-error"
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 mt-1"
                    >
                      {errors.bodyDe}
                    </p>
                  )}
                </div>
              </>
            )}

            {/* Restricted-Markdown Toolbar & Guidance */}
            <div className="space-y-2 pt-1">
              <div
                role="group"
                aria-label={t('templates.editor.markdownToolbarAria')}
                className="flex flex-wrap items-center gap-1.5"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="markdown-insert-bold"
                  data-snippet="bold"
                  onClick={controller.handleInsertSnippetClick}
                  className="min-h-[32px] gap-1 text-xs"
                >
                  <Bold className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('templates.editor.insertBold')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="markdown-insert-italic"
                  data-snippet="italic"
                  onClick={controller.handleInsertSnippetClick}
                  className="min-h-[32px] gap-1 text-xs"
                >
                  <Italic className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('templates.editor.insertItalic')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="markdown-insert-list"
                  data-snippet="list"
                  onClick={controller.handleInsertSnippetClick}
                  className="min-h-[32px] gap-1 text-xs"
                >
                  <List className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('templates.editor.insertList')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="markdown-insert-link"
                  data-snippet="link"
                  onClick={controller.handleInsertSnippetClick}
                  className="min-h-[32px] gap-1 text-xs"
                >
                  <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('templates.editor.insertLink')}</span>
                </Button>
              </div>
              <p
                id="email-template-markdown-guidance"
                data-testid="email-markdown-guidance"
                className="text-xs text-muted-foreground"
              >
                {t('templates.editor.markdownGuidance')}
              </p>
            </div>
          </div>
        </div>

        {/* Grouped Allowlisted Merge-Token Picker */}
        <div
          data-testid="email-token-picker"
          className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3"
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <Sparkles className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
              <span>{t('templates.editor.tokenPickerTitle')}</span>
            </div>
            <p className="text-xs text-muted-foreground">{t('templates.editor.tokenPickerHint')}</p>
          </div>

          <div className="space-y-2.5">
            {EMAIL_TOKEN_GROUPS.map((group) => (
              <div key={group.id} className="space-y-1">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t(`templates.${group.labelKey}`)}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {group.tokens.map((token) => (
                    <button
                      key={token}
                      type="button"
                      data-testid={`insert-token-${token}`}
                      data-token={token}
                      onClick={controller.handleInsertTokenClick}
                      className="inline-flex items-center rounded-md border border-border bg-muted/40 hover:bg-muted px-2 py-1 text-xs font-mono text-foreground min-h-[28px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {`{{${token}}}`}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-4 border-t">
          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-email-template-btn"
              onClick={onClose}
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('templates.editor.cancelButton')}
            </Button>
            {onPreviewUnsaved && (
              <Button
                type="button"
                variant="outline"
                data-testid="email-editor-preview-btn"
                onClick={controller.handlePreviewClick}
                disabled={isSubmitting}
                className="w-full sm:w-auto min-h-[40px] gap-1.5"
              >
                <Eye className="h-4 w-4" aria-hidden="true" />
                <span>{t('templates.editor.previewUnsavedButton')}</span>
              </Button>
            )}
          </div>

          <Button
            type="submit"
            data-testid="save-email-template-btn"
            disabled={isSubmitting}
            className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
          >
            {isSubmitting ? t('templates.editor.savingButton') : t('templates.editor.saveButton')}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function EmailTemplateEditorModal({
  template,
  isOpen,
  triggerTestId,
  initialErrors,
  initialTab = 'en',
  onClose,
  onSave,
  onPreviewUnsaved,
}: EmailTemplateEditorModalProps) {
  const t = useTranslations('settings.emails');
  const dialogHandlers = createEmailDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="email-template-editor-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-4xl max-h-[92vh] overflow-y-auto overflow-x-hidden min-w-0 p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && (
          <EmailTemplateEditorForm
            key={`${template?.id ?? 'new'}-${String(template?.version ?? 0)}`}
            template={template}
            initialErrors={initialErrors}
            initialTab={initialTab}
            onClose={onClose}
            onSave={onSave}
            onPreviewUnsaved={onPreviewUnsaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
