'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Archive,
  ChevronRight,
  ClipboardList,
  Copy,
  Eye,
  Pencil,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { QuestionnaireTemplate } from '@/server/db/schema/questionnaires';
import {
  createQuestionnaireTemplateAction,
  updateQuestionnaireTemplateAction,
  duplicateQuestionnaireTemplateAction,
  archiveQuestionnaireTemplateAction,
} from '@/server/questionnaires/template-actions';
import type {
  CreateQuestionnaireTemplateInput,
  UpdateQuestionnaireTemplateActionInput,
  DuplicateQuestionnaireTemplateActionInput,
  ArchiveQuestionnaireTemplateActionInput,
} from '@/server/questionnaires/schema';
import type { QuestionnaireActionResult } from '@/server/questionnaires/actions';
import {
  PROJECT_TYPE_OPTIONS,
  createQuestionnaireTemplatesListController,
  filterQuestionnaireTemplates,
  getQuestionnaireProjectTypeLabelKey,
  type PreviewLocale,
} from './questionnaires-helpers';
import { QuestionnaireTemplateBuilderModal } from './questionnaire-template-builder-modal';
import { QuestionnaireTemplatePreviewModal } from './questionnaire-template-preview-modal';

export interface QuestionnaireTemplatesListProps {
  initialTemplates: QuestionnaireTemplate[];
  locale?: PreviewLocale;
  initialProjectTypeKey?: string;
  initialShowArchived?: boolean;
  initialSearchQuery?: string;
  initialEditingTemplate?: QuestionnaireTemplate | null;
  initialIsBuilderOpen?: boolean;
  initialPreviewTemplate?: QuestionnaireTemplate | null;
  initialTemplateToArchive?: QuestionnaireTemplate | null;
  createAction?: (
    input: CreateQuestionnaireTemplateInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  updateAction?: (
    input: UpdateQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  duplicateAction?: (
    input: DuplicateQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<QuestionnaireTemplate>>;
  archiveAction?: (
    input: ArchiveQuestionnaireTemplateActionInput,
  ) => Promise<QuestionnaireActionResult<{ id: string; isActive: boolean }>>;
}

export function QuestionnaireTemplatesList({
  initialTemplates,
  locale = 'en',
  initialProjectTypeKey = '',
  initialShowArchived = false,
  initialSearchQuery = '',
  initialEditingTemplate = null,
  initialIsBuilderOpen = false,
  initialPreviewTemplate = null,
  initialTemplateToArchive = null,
  createAction = createQuestionnaireTemplateAction,
  updateAction = updateQuestionnaireTemplateAction,
  duplicateAction = duplicateQuestionnaireTemplateAction,
  archiveAction = archiveQuestionnaireTemplateAction,
}: QuestionnaireTemplatesListProps) {
  const t = useTranslations('settings.questionnaires');
  const router = useRouter();

  const [templates, setTemplates] = React.useState<QuestionnaireTemplate[]>(initialTemplates);
  const [projectTypeKey, setProjectTypeKey] = React.useState(initialProjectTypeKey);
  const [showArchived, setShowArchived] = React.useState(initialShowArchived);
  const [searchQuery, setSearchQuery] = React.useState(initialSearchQuery);
  const [editingTemplate, setEditingTemplate] = React.useState<QuestionnaireTemplate | null>(
    initialEditingTemplate,
  );
  const [isBuilderOpen, setIsBuilderOpen] = React.useState(initialIsBuilderOpen);
  const [previewTemplate, setPreviewTemplate] = React.useState<QuestionnaireTemplate | null>(
    initialPreviewTemplate,
  );
  const [templateToArchive, setTemplateToArchive] = React.useState<QuestionnaireTemplate | null>(
    initialTemplateToArchive,
  );
  const [isArchiving, setIsArchiving] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const [builderTriggerTestId, setBuilderTriggerTestId] = React.useState<string | null>(null);
  const [previewTriggerTestId, setPreviewTriggerTestId] = React.useState<string | null>(null);
  const [archiveTriggerTestId, setArchiveTriggerTestId] = React.useState<string | null>(null);

  const controller = createQuestionnaireTemplatesListController({
    templates,
    setTemplates,
    setProjectTypeKey,
    setSearchQuery,
    showArchived,
    setShowArchived,
    setEditingTemplate,
    setIsBuilderOpen,
    setPreviewTemplate,
    templateToArchive,
    setTemplateToArchive,
    setIsArchiving,
    setActionError,
    setBuilderTriggerTestId,
    setPreviewTriggerTestId,
    archiveTriggerTestId,
    setArchiveTriggerTestId,
    createAction,
    updateAction,
    duplicateAction,
    archiveAction,
    router,
  });

  const archivedCount = templates.filter((item) => !item.isActive).length;
  const filtered = filterQuestionnaireTemplates(templates, {
    projectTypeKey,
    showArchived,
    searchQuery,
  });

  return (
    <div
      className="space-y-6 max-w-5xl mx-auto"
      data-testid="questionnaire-templates-settings-view"
    >
      {/* Breadcrumbs */}
      <nav
        aria-label={t('breadcrumbs.ariaLabel')}
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Link
          href="/settings"
          className="inline-flex items-center min-h-[24px] hover:text-foreground transition-colors"
          data-testid="breadcrumb-settings"
        >
          {t('breadcrumbs.settings')}
        </Link>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-medium text-foreground select-none" aria-current="page">
          {t('breadcrumbs.questionnaires')}
        </span>
      </nav>

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {t('title')}
          </h1>
          <p className="text-sm text-muted-foreground max-w-3xl">{t('description')}</p>
        </div>

        <Button
          type="button"
          onClick={controller.handleNewTemplateClick}
          data-testid="create-questionnaire-template-btn"
          className="inline-flex items-center gap-2 bg-primary text-primary-foreground min-h-[38px] w-full sm:w-auto shadow-sm shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{t('list.createButton')}</span>
        </Button>
      </div>

      {actionError && (
        <div
          role="alert"
          data-testid="questionnaire-templates-error-banner"
          className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-600 dark:text-red-400"
        >
          {actionError}
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-muted/20 p-3 rounded-lg border border-border">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative min-w-[180px]">
            <select
              aria-label={t('list.filterByType')}
              data-testid="questionnaire-template-type-filter"
              value={projectTypeKey}
              onChange={controller.handleProjectTypeChange}
              className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
            >
              {PROJECT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </select>
          </div>

          <div className="relative flex-1 max-w-sm">
            <Search
              className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label={t('list.filterSearchPlaceholder')}
              data-testid="questionnaire-template-search-input"
              value={searchQuery}
              onChange={controller.handleSearchChange}
              placeholder={t('list.filterSearchPlaceholder')}
              className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[36px]"
            />
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="toggle-archived-questionnaire-templates-btn"
          onClick={controller.handleToggleArchived}
          className="w-full sm:w-auto min-h-[36px]"
        >
          {showArchived ? t('list.hideArchived') : t('list.showArchived', { count: archivedCount })}
        </Button>
      </div>

      {/* Templates Table / Empty State */}
      {filtered.length === 0 ? (
        <div
          data-testid="questionnaire-templates-empty-state"
          className="rounded-lg border border-dashed p-8 text-center bg-card text-card-foreground"
        >
          <ClipboardList
            className="mx-auto h-10 w-10 text-muted-foreground mb-3"
            aria-hidden="true"
          />
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {showArchived ? t('list.emptyArchived') : t('list.emptyActive')}
          </p>
        </div>
      ) : (
        <div className="w-full max-w-full overflow-x-auto rounded-lg border bg-card text-card-foreground shadow-xs">
          <table className="w-full text-left text-sm" data-testid="questionnaire-templates-table">
            <thead className="bg-muted/50 border-b text-xs font-semibold uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 sm:px-4 py-3">
                  {t('list.table.name')}
                </th>
                <th scope="col" className="px-4 py-3 hidden lg:table-cell">
                  {t('list.table.slug')}
                </th>
                <th scope="col" className="px-4 py-3 hidden sm:table-cell">
                  {t('list.table.projectType')}
                </th>
                <th scope="col" className="px-4 py-3 hidden sm:table-cell">
                  {t('list.table.version')}
                </th>
                <th scope="col" className="px-4 py-3 hidden lg:table-cell">
                  {t('list.table.fields')}
                </th>
                <th scope="col" className="px-4 py-3 hidden sm:table-cell">
                  {t('list.table.status')}
                </th>
                <th scope="col" className="px-3 sm:px-4 py-3 text-right">
                  {t('list.table.actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((item) => (
                <tr
                  key={item.id}
                  data-testid={`questionnaire-template-row-${item.slug}`}
                  className="hover:bg-muted/30 transition-colors"
                >
                  <td className="px-3 sm:px-4 py-3.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        data-testid={`qt-name-${item.slug}`}
                        className="font-medium text-foreground"
                      >
                        {item.name}
                      </span>
                      {item.isSystem && (
                        <span
                          data-testid={`qt-system-badge-${item.slug}`}
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold bg-secondary text-secondary-foreground border border-border"
                        >
                          {t('list.systemBadge')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1 max-w-md">
                      {locale === 'de' ? item.titleDe : item.titleEn}
                    </p>
                    <div className="flex items-center gap-2 mt-1.5 sm:hidden flex-wrap">
                      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-mono font-semibold bg-muted text-foreground">
                        {t('list.versionBadge', { version: item.version })}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {t(getQuestionnaireProjectTypeLabelKey(item.projectTypeKey))}
                      </span>
                    </div>
                  </td>

                  <td className="px-4 py-3.5 hidden lg:table-cell">
                    <code
                      data-testid={`qt-slug-${item.slug}`}
                      className="text-xs font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded"
                    >
                      {item.slug}
                    </code>
                  </td>

                  <td className="px-4 py-3.5 hidden sm:table-cell">
                    <span
                      data-testid={`qt-type-${item.slug}`}
                      className="inline-flex items-center rounded-md border border-input px-2 py-0.5 text-xs text-foreground bg-background"
                    >
                      {t(getQuestionnaireProjectTypeLabelKey(item.projectTypeKey))}
                    </span>
                  </td>

                  <td className="px-4 py-3.5 hidden sm:table-cell whitespace-nowrap">
                    <span
                      data-testid={`qt-version-${item.slug}`}
                      className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-mono font-semibold bg-muted text-foreground"
                    >
                      {t('list.versionBadge', { version: item.version })}
                    </span>
                  </td>

                  <td className="px-4 py-3.5 hidden lg:table-cell text-xs text-muted-foreground whitespace-nowrap">
                    <span data-testid={`qt-field-count-${item.slug}`}>
                      {t('list.fieldCount', { count: item.schemaJson.fields.length })}
                    </span>
                  </td>

                  <td className="px-4 py-3.5 hidden sm:table-cell whitespace-nowrap">
                    {item.isActive ? (
                      <span
                        data-testid={`qt-active-badge-${item.slug}`}
                        className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                      >
                        {t('list.activeBadge')}
                      </span>
                    ) : (
                      <span
                        data-testid={`qt-archived-badge-${item.slug}`}
                        className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium text-muted-foreground border border-border"
                      >
                        {t('list.archivedBadge')}
                      </span>
                    )}
                  </td>

                  <td className="px-3 sm:px-4 py-3.5 text-right lg:whitespace-nowrap">
                    <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`preview-qt-${item.slug}`}
                        data-slug={item.slug}
                        onClick={controller.handlePreviewRowClick}
                        className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                      >
                        <Eye className="h-3.5 w-3.5 lg:mr-1" aria-hidden="true" />
                        <span className="sr-only lg:not-sr-only lg:inline">
                          {t('list.previewAction')}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`edit-qt-${item.slug}`}
                        data-slug={item.slug}
                        onClick={controller.handleEditRowClick}
                        className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                      >
                        <Pencil className="h-3.5 w-3.5 lg:mr-1" aria-hidden="true" />
                        <span className="sr-only lg:not-sr-only lg:inline">
                          {t('list.editAction')}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`duplicate-qt-${item.slug}`}
                        data-slug={item.slug}
                        onClick={controller.handleDuplicateRowClick}
                        className="min-h-[36px] min-w-[36px] px-2 text-foreground hover:bg-muted"
                      >
                        <Copy className="h-3.5 w-3.5 lg:mr-1" aria-hidden="true" />
                        <span className="sr-only lg:not-sr-only lg:inline">
                          {t('list.duplicateAction')}
                        </span>
                      </Button>

                      {item.isActive ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-testid={`archive-qt-${item.slug}`}
                          data-slug={item.slug}
                          onClick={controller.handleArchiveRowClick}
                          className="min-h-[36px] min-w-[36px] px-2 text-red-600 dark:text-red-400 hover:bg-destructive/10"
                        >
                          <Archive className="h-3.5 w-3.5 lg:mr-1" aria-hidden="true" />
                          <span className="sr-only lg:not-sr-only lg:inline">
                            {t('list.archiveAction')}
                          </span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-testid={`restore-qt-${item.slug}`}
                          data-slug={item.slug}
                          onClick={controller.handleRestoreRowClick}
                          className="min-h-[36px] min-w-[36px] px-2 text-primary hover:bg-primary/10"
                        >
                          <RotateCcw className="h-3.5 w-3.5 lg:mr-1" aria-hidden="true" />
                          <span className="sr-only lg:not-sr-only lg:inline">
                            {t('list.restoreAction')}
                          </span>
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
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
          data-testid="questionnaire-template-archive-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="max-w-md p-4 sm:p-6"
          onCloseAutoFocus={controller.handleArchiveDialogCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">{t('list.archiveDialog.title')}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground mt-2">
              {t('list.archiveDialog.description', {
                name: templateToArchive?.name ?? '',
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t mt-4">
            <Button
              type="button"
              variant="outline"
              data-testid="cancel-archive-qt-btn"
              onClick={controller.handleCloseArchiveDialog}
              disabled={isArchiving}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('list.archiveDialog.cancelButton')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-archive-qt-btn"
              onClick={controller.handleConfirmArchiveClick}
              disabled={isArchiving}
              className="w-full sm:w-auto min-h-[38px]"
            >
              {t('list.archiveDialog.confirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Builder Modal */}
      <QuestionnaireTemplateBuilderModal
        template={editingTemplate}
        isOpen={isBuilderOpen}
        triggerTestId={builderTriggerTestId}
        onClose={controller.handleCloseBuilder}
        onSave={controller.handleSaveTemplate}
      />

      {/* Preview Modal */}
      <QuestionnaireTemplatePreviewModal
        template={previewTemplate}
        isOpen={Boolean(previewTemplate)}
        triggerTestId={previewTriggerTestId}
        initialPreviewLocale={locale}
        onClose={controller.handleClosePreview}
      />
    </div>
  );
}
