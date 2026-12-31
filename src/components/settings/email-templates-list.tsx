'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Archive,
  CheckCircle2,
  Copy,
  Eye,
  FileText,
  MailCheck,
  Pencil,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EmailTemplate } from '@/server/db/schema/automations';
import {
  archiveEmailTemplateAction,
  createEmailTemplateAction,
  duplicateEmailTemplateAction,
  updateEmailTemplateAction,
  type EmailTemplateActionResult,
} from '@/server/email/templates-actions';
import type {
  ArchiveEmailTemplateActionInput,
  CreateEmailTemplateInput,
  DuplicateEmailTemplateActionInput,
  UpdateEmailTemplateActionInput,
} from '@/server/email/templates-schema';
import {
  createEmailTemplatesListController,
  filterEmailTemplates,
  getTemplateLocaleReadiness,
  type EmailTemplateCategoryFilter,
  type EmailTemplateLocale,
  type EmailTemplateStatusFilter,
} from './email-templates-helpers';
import { EmailTemplateEditorModal } from './email-template-editor-modal';
import { EmailTemplatePreviewModal } from './email-template-preview-modal';

export interface EmailTemplatesListProps {
  initialTemplates: EmailTemplate[];
  locale?: EmailTemplateLocale;
  initialSearchQuery?: string;
  initialCategoryFilter?: EmailTemplateCategoryFilter;
  initialStatusFilter?: EmailTemplateStatusFilter;
  initialEditingTemplate?: EmailTemplate | null;
  initialIsEditorOpen?: boolean;
  initialPreviewTemplate?: EmailTemplate | null;
  initialTemplateToArchive?: EmailTemplate | null;
  createAction?: (
    input: CreateEmailTemplateInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  updateAction?: (
    input: UpdateEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  duplicateAction?: (
    input: DuplicateEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  archiveAction?: (
    input: ArchiveEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<{ id: string; isActive: boolean }>>;
}

export function EmailTemplatesList({
  initialTemplates,
  locale = 'en',
  initialSearchQuery = '',
  initialCategoryFilter = '',
  initialStatusFilter = 'all',
  initialEditingTemplate = null,
  initialIsEditorOpen = false,
  initialPreviewTemplate = null,
  initialTemplateToArchive = null,
  createAction = createEmailTemplateAction,
  updateAction = updateEmailTemplateAction,
  duplicateAction = duplicateEmailTemplateAction,
  archiveAction = archiveEmailTemplateAction,
}: EmailTemplatesListProps) {
  const t = useTranslations('settings.emails');
  const tTemplates = useTranslations('settings.emails.templates');
  const router = useRouter();

  const [templatesOverride, setTemplatesOverride] = React.useState<{
    data: EmailTemplate[];
    basedOn: EmailTemplate[];
  } | null>(null);
  const templates =
    templatesOverride?.basedOn === initialTemplates ? templatesOverride.data : initialTemplates;
  const setTemplates: React.Dispatch<React.SetStateAction<EmailTemplate[]>> = (updater) => {
    setTemplatesOverride((prev) => {
      const current = prev?.basedOn === initialTemplates ? prev.data : initialTemplates;
      const next = typeof updater === 'function' ? updater(current) : updater;
      return { data: next, basedOn: initialTemplates };
    });
  };
  const [searchQuery, setSearchQuery] = React.useState(initialSearchQuery);
  const [categoryFilter, setCategoryFilter] =
    React.useState<EmailTemplateCategoryFilter>(initialCategoryFilter);
  const [statusFilter, setStatusFilter] =
    React.useState<EmailTemplateStatusFilter>(initialStatusFilter);
  const [editingTemplate, setEditingTemplate] = React.useState<EmailTemplate | null>(
    initialEditingTemplate,
  );
  const [isEditorOpen, setIsEditorOpen] = React.useState(initialIsEditorOpen);
  const [previewTemplate, setPreviewTemplate] = React.useState<EmailTemplate | null>(
    initialPreviewTemplate,
  );
  const [templateToArchive, setTemplateToArchive] = React.useState<EmailTemplate | null>(
    initialTemplateToArchive,
  );
  const [isArchiving, setIsArchiving] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionStatus, setActionStatus] = React.useState<string | null>(null);

  const [editorTriggerTestId, setEditorTriggerTestId] = React.useState<string | null>(null);
  const [previewTriggerTestId, setPreviewTriggerTestId] = React.useState<string | null>(null);
  const [archiveTriggerTestId, setArchiveTriggerTestId] = React.useState<string | null>(null);

  const controller = createEmailTemplatesListController({
    templates,
    setTemplates,
    setSearchQuery,
    setCategoryFilter,
    setStatusFilter,
    setEditingTemplate,
    setIsEditorOpen,
    setPreviewTemplate,
    templateToArchive,
    setTemplateToArchive,
    setIsArchiving,
    setActionError,
    setActionStatus,
    setEditorTriggerTestId,
    setPreviewTriggerTestId,
    archiveTriggerTestId,
    setArchiveTriggerTestId,
    createAction,
    updateAction,
    duplicateAction,
    archiveAction,
    router,
    t: tTemplates,
  });

  const filtered = filterEmailTemplates(templates, {
    searchQuery,
    category: categoryFilter,
    status: statusFilter,
  });

  return (
    <section
      data-testid="email-templates-section"
      aria-labelledby="email-templates-heading"
      className="rounded-lg border bg-card p-4 sm:p-6 text-card-foreground shadow-sm space-y-5 min-w-0 max-w-full"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <MailCheck className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="email-templates-heading"
              className="text-lg font-semibold tracking-tight text-foreground"
            >
              {t('templates.title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground max-w-2xl">{t('templates.description')}</p>
        </div>

        <Button
          type="button"
          onClick={controller.handleNewTemplateClick}
          data-testid="create-email-template-btn"
          className="inline-flex items-center gap-2 bg-primary text-primary-foreground min-h-[40px] w-full sm:w-auto shadow-sm shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{t('templates.list.createButton')}</span>
        </Button>
      </div>

      {/* Feedback Banners */}
      {actionError && (
        <div
          role="alert"
          data-testid="email-templates-error-banner"
          className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300"
        >
          {actionError}
        </div>
      )}

      {actionStatus && (
        <div
          role="status"
          aria-live="polite"
          data-testid="email-templates-status-banner"
          className="flex items-center gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span>{actionStatus}</span>
        </div>
      )}

      {/* Search & Category / Status Filter Chips (in-memory only, zero URL query params) */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search
              className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label={t('templates.list.searchLabel')}
              data-testid="email-template-search-input"
              value={searchQuery}
              onChange={controller.handleSearchChange}
              placeholder={t('templates.list.searchPlaceholder')}
              className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Category Chips */}
            <div
              role="group"
              aria-label={t('templates.list.categoryFilterLabel')}
              className="flex flex-wrap items-center gap-1"
            >
              {(
                [
                  { value: '', key: 'allCategories', testId: 'all' },
                  { value: 'transactional', key: 'transactional', testId: 'transactional' },
                  { value: 'marketing', key: 'marketing', testId: 'marketing' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.testId}
                  type="button"
                  data-testid={`email-template-filter-category-${opt.testId}`}
                  data-category={opt.value}
                  aria-pressed={categoryFilter === opt.value}
                  onClick={controller.handleCategoryChipClick}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium min-h-[36px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    categoryFilter === opt.value
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-foreground border-input hover:bg-muted',
                  )}
                >
                  {t(`templates.list.filters.${opt.key}`)}
                </button>
              ))}
            </div>

            {/* Status Chips */}
            <div
              role="group"
              aria-label={t('templates.list.statusFilterLabel')}
              className="flex flex-wrap items-center gap-1"
            >
              {(
                [
                  { value: 'all', key: 'allStatuses' },
                  { value: 'active', key: 'active' },
                  { value: 'archived', key: 'archived' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`email-template-filter-status-${opt.value}`}
                  data-status={opt.value}
                  aria-pressed={statusFilter === opt.value}
                  onClick={controller.handleStatusChipClick}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium min-h-[36px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    statusFilter === opt.value
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-foreground border-input hover:bg-muted',
                  )}
                >
                  {t(`templates.list.filters.${opt.key}`)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Templates Table or Empty State */}
      {filtered.length === 0 ? (
        <div
          data-testid="email-templates-empty-state"
          className="rounded-lg border border-dashed p-8 text-center bg-background"
        >
          <FileText className="mx-auto h-10 w-10 text-muted-foreground mb-3" aria-hidden="true" />
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {t('templates.list.emptyState')}
          </p>
        </div>
      ) : (
        <div
          data-testid="email-templates-table-wrapper"
          className="w-full max-w-full overflow-x-auto rounded-lg border bg-background"
        >
          <table className="w-full text-left text-sm" data-testid="email-templates-table">
            <thead className="bg-muted/50 border-b text-xs font-semibold uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-3">
                  {t('templates.list.table.name')}
                </th>
                <th scope="col" className="px-2.5 py-3 hidden sm:table-cell">
                  {t('templates.list.table.category')}
                </th>
                <th scope="col" className="px-2.5 py-3 hidden sm:table-cell">
                  {t('templates.list.table.version')}
                </th>
                <th scope="col" className="px-2.5 py-3 hidden xl:table-cell">
                  {t('templates.list.table.languages')}
                </th>
                <th scope="col" className="px-2.5 py-3 hidden sm:table-cell">
                  {t('templates.list.table.status')}
                </th>
                <th scope="col" className="px-3 py-3 text-right">
                  {t('templates.list.table.actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((item) => {
                const readiness = getTemplateLocaleReadiness(item);
                const subjectSummary = locale === 'de' ? item.subjectDe : item.subjectEn;

                return (
                  <tr
                    key={item.id}
                    data-testid={`email-template-row-${item.slug}`}
                    className="hover:bg-muted/30 transition-colors"
                  >
                    <td className="px-3 py-3.5 min-w-0 max-w-[200px] sm:max-w-[240px] xl:max-w-[300px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          data-testid={`email-template-name-${item.slug}`}
                          className="font-medium text-foreground break-words"
                        >
                          {item.name}
                        </span>
                        {item.isSystem && (
                          <span
                            data-testid={`email-template-system-${item.slug}`}
                            className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold bg-secondary text-secondary-foreground border border-border"
                          >
                            {t('templates.list.systemBadge')}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <code
                          data-testid={`email-template-slug-${item.slug}`}
                          className="text-xs font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded break-all"
                        >
                          {item.slug}
                        </code>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1 line-clamp-2 break-words">
                        {subjectSummary}
                      </p>
                      <div className="flex items-center gap-1.5 mt-1.5 sm:hidden flex-wrap">
                        <span
                          className={cn(
                            'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold border',
                            item.category === 'marketing'
                              ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                              : 'bg-muted text-foreground border-border',
                          )}
                        >
                          {t(`templates.list.categories.${item.category}`)}
                        </span>
                        <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-mono font-semibold bg-muted text-foreground">
                          {t('templates.list.versionBadge', { version: item.version })}
                        </span>
                        <span
                          data-testid={`email-template-mobile-status-${item.slug}`}
                          className={cn(
                            'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium border',
                            item.isActive
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
                              : 'text-muted-foreground border-border',
                          )}
                        >
                          {item.isActive
                            ? t('templates.list.activeBadge')
                            : t('templates.list.archivedBadge')}
                        </span>
                      </div>
                    </td>

                    <td className="px-2.5 py-3.5 hidden sm:table-cell whitespace-nowrap">
                      <span
                        data-testid={`email-template-category-${item.slug}`}
                        className={cn(
                          'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold border',
                          item.category === 'marketing'
                            ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                            : 'bg-background text-foreground border-input',
                        )}
                      >
                        {t(`templates.list.categories.${item.category}`)}
                      </span>
                    </td>

                    <td className="px-2.5 py-3.5 hidden sm:table-cell whitespace-nowrap">
                      <span
                        data-testid={`email-template-version-${item.slug}`}
                        className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-mono font-semibold bg-muted text-foreground"
                      >
                        {t('templates.list.versionBadge', { version: item.version })}
                      </span>
                    </td>

                    <td className="px-2.5 py-3.5 hidden xl:table-cell whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          data-testid={`email-template-en-ready-${item.slug}`}
                          className={cn(
                            'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium border',
                            readiness.enReady
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
                              : 'text-muted-foreground border-border',
                          )}
                        >
                          {readiness.enReady
                            ? t('templates.list.readinessEn')
                            : t('templates.list.readinessMissing')}
                        </span>
                        <span
                          data-testid={`email-template-de-ready-${item.slug}`}
                          className={cn(
                            'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium border',
                            readiness.deReady
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
                              : 'text-muted-foreground border-border',
                          )}
                        >
                          {readiness.deReady
                            ? t('templates.list.readinessDe')
                            : t('templates.list.readinessMissing')}
                        </span>
                      </div>
                    </td>

                    <td className="px-2.5 py-3.5 hidden sm:table-cell whitespace-nowrap">
                      {item.isActive ? (
                        <span
                          data-testid={`email-template-status-${item.slug}`}
                          className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                        >
                          {t('templates.list.activeBadge')}
                        </span>
                      ) : (
                        <span
                          data-testid={`email-template-status-${item.slug}`}
                          className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium text-muted-foreground border border-border"
                        >
                          {t('templates.list.archivedBadge')}
                        </span>
                      )}
                    </td>

                    <td className="px-2.5 sm:px-3 py-3.5 text-right">
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          title={t('templates.list.previewAction')}
                          data-testid={`preview-email-template-${item.slug}`}
                          data-id={item.id}
                          onClick={controller.handlePreviewRowClick}
                          className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                        >
                          <Eye className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">{t('templates.list.previewAction')}</span>
                        </Button>

                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          title={t('templates.list.editAction')}
                          data-testid={`edit-email-template-${item.slug}`}
                          data-id={item.id}
                          onClick={controller.handleEditRowClick}
                          className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">{t('templates.list.editAction')}</span>
                        </Button>

                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          title={t('templates.list.duplicateAction')}
                          data-testid={`duplicate-email-template-${item.slug}`}
                          data-id={item.id}
                          onClick={controller.handleDuplicateRowClick}
                          className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                        >
                          <Copy className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">{t('templates.list.duplicateAction')}</span>
                        </Button>

                        {item.isActive ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            title={t('templates.list.archiveAction')}
                            data-testid={`archive-email-template-${item.slug}`}
                            data-id={item.id}
                            onClick={controller.handleArchiveRowClick}
                            className="min-h-[36px] min-w-[36px] px-2 text-red-600 dark:text-red-400 hover:bg-destructive/10"
                          >
                            <Archive className="h-4 w-4" aria-hidden="true" />
                            <span className="sr-only">{t('templates.list.archiveAction')}</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            title={t('templates.list.restoreAction')}
                            data-testid={`restore-email-template-${item.slug}`}
                            data-id={item.id}
                            onClick={controller.handleRestoreRowClick}
                            className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                          >
                            <RotateCcw className="h-4 w-4" aria-hidden="true" />
                            <span className="sr-only">{t('templates.list.restoreAction')}</span>
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Archive Confirmation Dialog */}
      <Dialog
        open={Boolean(templateToArchive)}
        onOpenChange={controller.handleArchiveDialogOpenChange}
      >
        <DialogContent
          data-testid="email-template-archive-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleArchiveDialogCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {t('templates.list.archiveDialog.title')}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2">
              {t('templates.list.archiveDialog.description', {
                name: templateToArchive?.name ?? '',
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-archive-email-template-btn"
              onClick={controller.handleCloseArchiveDialog}
              disabled={isArchiving}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {t('templates.list.archiveDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-archive-email-template-btn"
              onClick={controller.handleConfirmArchiveClick}
              disabled={isArchiving}
              className="w-full sm:w-auto min-h-[40px]"
            >
              {isArchiving
                ? t('templates.list.archiveDialog.archivingButton')
                : t('templates.list.archiveDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Editor Modal */}
      <EmailTemplateEditorModal
        template={editingTemplate}
        isOpen={isEditorOpen}
        triggerTestId={editorTriggerTestId}
        initialTab={locale}
        onClose={controller.handleCloseEditor}
        onSave={controller.handleSaveTemplate}
        onPreviewUnsaved={controller.handlePreviewUnsavedDraft}
      />

      {/* Preview Modal */}
      <EmailTemplatePreviewModal
        template={previewTemplate}
        isOpen={Boolean(previewTemplate)}
        triggerTestId={previewTriggerTestId}
        initialPreviewLocale={locale}
        onClose={controller.handleClosePreview}
      />
    </section>
  );
}
