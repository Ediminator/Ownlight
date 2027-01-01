import type * as React from 'react';
import type { EmailTemplate, EmailTemplateCategory } from '@/server/db/schema/automations';
import type { EmailTemplateActionResult } from '@/server/email/templates-actions';
import type {
  ArchiveEmailTemplateActionInput,
  CreateEmailTemplateInput,
  DuplicateEmailTemplateActionInput,
  PreviewEmailTemplateInput,
  UpdateEmailTemplateActionInput,
} from '@/server/email/templates-schema';
import type { EmailTemplatePreviewResult } from '@/server/email/templates-service';
import {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_TOKENS_SET,
  type AllowlistedMergeToken,
  type ContractMergeData,
} from '@/lib/contracts/merge-tokens';

export type TranslationFunction = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type EmailTemplateLocale = 'en' | 'de';
export type EmailTemplateStatusFilter = 'all' | 'active' | 'archived';
export type EmailTemplateCategoryFilter = '' | EmailTemplateCategory;
export type EmailTemplateActiveField = 'subjectEn' | 'subjectDe' | 'bodyEn' | 'bodyDe';
export type EmailMarkdownSnippetKind = 'bold' | 'italic' | 'list' | 'link';

export interface EmailTemplateFilterOptions {
  searchQuery?: string;
  category?: EmailTemplateCategoryFilter;
  status?: EmailTemplateStatusFilter;
}

export interface EmailTemplateFormData {
  name: string;
  slug: string;
  category: EmailTemplateCategory;
  description: string;
  subjectEn: string;
  subjectDe: string;
  bodyEn: string;
  bodyDe: string;
  includeHtmlPart: boolean;
  isActive: boolean;
}

export type EmailTemplateErrorKey =
  'name' | 'slug' | 'description' | 'subjectEn' | 'subjectDe' | 'bodyEn' | 'bodyDe' | 'form';

export type EmailTemplateFormErrors = Partial<Record<EmailTemplateErrorKey, string>>;

export interface EmailTokenGroup {
  id:
    'client' | 'project' | 'shoot' | 'package' | 'studio' | 'contract' | 'questionnaire' | 'portal';
  labelKey: string;
  tokens: readonly AllowlistedMergeToken[];
}

const TOKEN_GROUP_IDS: readonly EmailTokenGroup['id'][] = [
  'client',
  'project',
  'shoot',
  'package',
  'studio',
  'contract',
  'questionnaire',
  'portal',
];

export const EMAIL_TOKEN_GROUPS: readonly EmailTokenGroup[] = TOKEN_GROUP_IDS.map((groupId) => ({
  id: groupId,
  labelKey: `tokens.groups.${groupId}`,
  tokens: ALLOWLISTED_MERGE_TOKENS.filter((token) => token.startsWith(`${groupId}.`)),
}));

export const DEFAULT_EMAIL_PREVIEW_DATA: ContractMergeData = {
  client: {
    name: 'Emma & Liam',
    company: 'Northlight Design',
    email: 'emma@example.com',
    phone: '+49 30 000001',
    address: 'Musterstraße 42',
    city: 'Berlin',
    postal_code: '10115',
    country: 'Germany',
  },
  project: {
    title: 'Summer Garden Wedding',
    type: 'wedding',
    stage: 'Booked',
    price: '€2,800.00',
    currency: 'EUR',
    notes: 'Full-day coverage',
  },
  shoot: {
    date: '2026-08-15',
    time: '14:00',
    timezone: 'Europe/Berlin',
    location: 'Botanical Conservatory',
    address: '123 Park Lane, Berlin',
  },
  package: {
    name: 'Full Day Wedding Coverage',
    deliverables: '8 Hours Coverage, Online Gallery',
    total: '€2,800.00',
    subtotal: '€2,352.94',
    tax: '€447.06',
    addons: 'Fine Art Album',
  },
  studio: {
    name: 'Lumière Photo Studio',
    owner_name: 'Elena Rostova',
    email: 'studio@example.org',
    phone: '+49 30 000002',
    address: 'Kastanienallee 71, 10435 Berlin',
    tax_number: '34/567/89012',
    vat_id: 'DE123456789',
  },
  contract: {
    number: 'CTR-2026-0042',
    issue_date: '2026-06-01',
    valid_until: '2026-06-15',
  },
  questionnaire: {
    title: 'Wedding Day Timeline',
    due_date: '2026-08-01',
  },
  portal: {
    url: 'https://studio.example.org/portal/demo',
  },
};

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const TOKEN_MATCH_REGEX = /\{\{([^{}]+)\}\}/g;
const EMAIL_TEMPLATE_SLUG_REGEX = /^[a-z0-9-]+$/;

const ERROR_CODE_KEY_MAP = new Map<string, string>([
  ['SLUG_TAKEN', 'errors.SLUG_TAKEN'],
  ['NOT_FOUND', 'errors.NOT_FOUND'],
  ['VALIDATION_FAILED', 'errors.VALIDATION_FAILED'],
  ['UNAUTHENTICATED', 'errors.UNAUTHENTICATED'],
  ['FORBIDDEN', 'errors.FORBIDDEN'],
  ['INTERNAL_ERROR', 'errors.INTERNAL_ERROR'],
]);

/**
 * Maps server action error codes to `settings.emails.templates.errors.*` translation keys.
 */
export function mapEmailTemplateErrorCodeToKey(code: string | undefined): string {
  if (!code) {
    return 'errors.INTERNAL_ERROR';
  }
  return ERROR_CODE_KEY_MAP.get(code) ?? 'errors.INTERNAL_ERROR';
}

/**
 * Restores focus to a trigger element identified by `data-testid` when a Radix dialog closes.
 */
export function restoreTemplateFocusByTestId(e: Event, testId: string | null | undefined): void {
  if (!testId || typeof document === 'undefined') {
    return;
  }
  const target = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (target) {
    e.preventDefault();
    target.focus();
  }
}

/**
 * Converts a template display name into a valid kebab-case slug.
 */
export function deriveEmailTemplateSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 100);
}

/**
 * Validates slug format matching server-side `isValidEmailTemplateSlug`.
 */
export function isValidSlugFormat(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 100 &&
    EMAIL_TEMPLATE_SLUG_REGEX.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-') &&
    !value.includes('--')
  );
}

/**
 * Pure in-memory filter for email templates (never writes search terms to URL query params).
 */
export function filterEmailTemplates(
  templates: readonly EmailTemplate[],
  options: EmailTemplateFilterOptions = {},
): EmailTemplate[] {
  const { searchQuery = '', category = '', status = 'all' } = options;
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return templates.filter((tpl) => {
    if (status === 'active' && !tpl.isActive) {
      return false;
    }
    if (status === 'archived' && tpl.isActive) {
      return false;
    }
    if (category && tpl.category !== category) {
      return false;
    }
    if (normalizedQuery) {
      const haystacks = [tpl.name, tpl.slug, tpl.description ?? '', tpl.subjectEn, tpl.subjectDe];
      const matched = haystacks.some((text) => text.toLowerCase().includes(normalizedQuery));
      if (!matched) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Determines EN and DE readiness for a template row.
 */
export function getTemplateLocaleReadiness(tpl: EmailTemplate): {
  enReady: boolean;
  deReady: boolean;
} {
  return {
    enReady: tpl.subjectEn.trim().length > 0 && tpl.bodyEn.trim().length > 0,
    deReady: tpl.subjectDe.trim().length > 0 && tpl.bodyDe.trim().length > 0,
  };
}

function hasForbiddenTokenSegment(token: string): boolean {
  if (FORBIDDEN_SEGMENTS.has(token)) {
    return true;
  }
  const parts = token.split('.');
  return parts.some((part) => FORBIDDEN_SEGMENTS.has(part));
}

/**
 * Prototype-pollution-safe, strictly linear O(n) unknown merge-token extractor.
 * Flags any token not in `ALLOWLISTED_TOKENS_SET` or containing `__proto__`/`constructor`/`prototype`.
 */
export function extractUnknownMergeTokens(text: string): string[] {
  if (!text) {
    return [];
  }
  const unknownSet = new Set<string>();
  for (const match of text.matchAll(TOKEN_MATCH_REGEX)) {
    const raw = match[1];
    if (typeof raw !== 'string') {
      continue;
    }
    const token = raw.trim();
    if (!token) {
      continue;
    }
    if (hasForbiddenTokenSegment(token) || !ALLOWLISTED_TOKENS_SET.has(token)) {
      unknownSet.add(token);
    }
  }
  return Array.from(unknownSet);
}

/**
 * Extracts deduplicated unknown merge tokens across both EN and DE subject/body fields.
 */
export function extractUnknownTokensFromForm(fields: {
  subjectEn: string;
  subjectDe: string;
  bodyEn: string;
  bodyDe: string;
}): string[] {
  const combined = new Set<string>([
    ...extractUnknownMergeTokens(fields.subjectEn),
    ...extractUnknownMergeTokens(fields.subjectDe),
    ...extractUnknownMergeTokens(fields.bodyEn),
    ...extractUnknownMergeTokens(fields.bodyDe),
  ]);
  return Array.from(combined);
}

/**
 * Inserts an allowlisted merge token into text at the current cursor/selection range.
 */
export function insertEmailMergeToken(
  text: string,
  token: string,
  selectionStart?: number,
  selectionEnd?: number,
): { newText: string; newCursorPos: number } {
  const formatted = `{{${token}}}`;
  const start = Math.max(0, Math.min(selectionStart ?? text.length, text.length));
  const end = Math.max(start, Math.min(selectionEnd ?? start, text.length));
  const newText = `${text.slice(0, start)}${formatted}${text.slice(end)}`;
  return {
    newText,
    newCursorPos: start + formatted.length,
  };
}

/**
 * Inserts restricted-Markdown formatting snippets (`**bold**`, `*italic*`, `- list item`, `[link](https://example.com)`).
 */
export function insertEmailMarkdownSnippet(
  text: string,
  kind: EmailMarkdownSnippetKind,
  selectionStart?: number,
  selectionEnd?: number,
): { newText: string; newCursorPos: number } {
  const start = Math.max(0, Math.min(selectionStart ?? text.length, text.length));
  const end = Math.max(start, Math.min(selectionEnd ?? start, text.length));
  const selected = text.slice(start, end);

  let snippet: string;
  if (kind === 'bold') {
    snippet = `**${selected || 'bold'}**`;
  } else if (kind === 'italic') {
    snippet = `*${selected || 'italic'}*`;
  } else if (kind === 'list') {
    const needsLeadingNewline = start > 0 && text.charAt(start - 1) !== '\n';
    snippet = `${needsLeadingNewline ? '\n' : ''}- ${selected || 'list item'}`;
  } else {
    snippet = `[${selected || 'link'}](https://example.com)`;
  }

  const newText = `${text.slice(0, start)}${snippet}${text.slice(end)}`;
  return {
    newText,
    newCursorPos: start + snippet.length,
  };
}

/**
 * Initializes editor modal state from an existing template or empty defaults.
 */
export function initialEmailTemplateFormData(
  template: EmailTemplate | null,
): EmailTemplateFormData {
  if (!template) {
    return {
      name: '',
      slug: '',
      category: 'transactional',
      description: '',
      subjectEn: '',
      subjectDe: '',
      bodyEn: '',
      bodyDe: '',
      includeHtmlPart: true,
      isActive: true,
    };
  }

  return {
    name: template.name,
    slug: template.slug,
    category: template.category,
    description: template.description ?? '',
    subjectEn: template.subjectEn,
    subjectDe: template.subjectDe,
    bodyEn: template.bodyEn,
    bodyDe: template.bodyDe,
    includeHtmlPart: template.includeHtmlPart,
    isActive: template.isActive,
  };
}

/**
 * Validates editor form fields in the active locale.
 */
export function validateEmailTemplateForm(
  form: EmailTemplateFormData,
  t: TranslationFunction,
): EmailTemplateFormErrors {
  const errors: EmailTemplateFormErrors = {};

  const trimmedName = form.name.trim();
  if (!trimmedName) {
    errors.name = t('editor.validation.nameRequired');
  } else if (trimmedName.length > 150) {
    errors.name = t('editor.validation.nameTooLong');
  }

  const trimmedSlug = form.slug.trim();
  if (!trimmedSlug) {
    errors.slug = t('editor.validation.slugRequired');
  } else if (trimmedSlug.length > 100) {
    errors.slug = t('editor.validation.slugTooLong');
  } else if (!isValidSlugFormat(trimmedSlug)) {
    errors.slug = t('editor.validation.slugInvalid');
  }

  if (form.description.trim().length > 500) {
    errors.description = t('editor.validation.descriptionTooLong');
  }

  const trimmedSubjEn = form.subjectEn.trim();
  if (!trimmedSubjEn) {
    errors.subjectEn = t('editor.validation.subjectEnRequired');
  } else if (trimmedSubjEn.length > 200) {
    errors.subjectEn = t('editor.validation.subjectTooLong');
  }

  const trimmedSubjDe = form.subjectDe.trim();
  if (!trimmedSubjDe) {
    errors.subjectDe = t('editor.validation.subjectDeRequired');
  } else if (trimmedSubjDe.length > 200) {
    errors.subjectDe = t('editor.validation.subjectTooLong');
  }

  if (!form.bodyEn.trim()) {
    errors.bodyEn = t('editor.validation.bodyEnRequired');
  } else if (form.bodyEn.length > 20000) {
    errors.bodyEn = t('editor.validation.bodyTooLong');
  }

  if (!form.bodyDe.trim()) {
    errors.bodyDe = t('editor.validation.bodyDeRequired');
  } else if (form.bodyDe.length > 20000) {
    errors.bodyDe = t('editor.validation.bodyTooLong');
  }

  return errors;
}

export function buildCreateEmailTemplatePayload(
  form: EmailTemplateFormData,
): CreateEmailTemplateInput {
  return {
    name: form.name.trim(),
    slug: form.slug.trim(),
    category: form.category,
    description: form.description.trim() || null,
    subjectEn: form.subjectEn.trim(),
    subjectDe: form.subjectDe.trim(),
    bodyEn: form.bodyEn,
    bodyDe: form.bodyDe,
    includeHtmlPart: form.includeHtmlPart,
    isActive: form.isActive,
  };
}

export function buildUpdateEmailTemplatePayload(
  id: string,
  form: EmailTemplateFormData,
): UpdateEmailTemplateActionInput {
  return {
    id,
    name: form.name.trim(),
    slug: form.slug.trim(),
    category: form.category,
    description: form.description.trim() || null,
    subjectEn: form.subjectEn.trim(),
    subjectDe: form.subjectDe.trim(),
    bodyEn: form.bodyEn,
    bodyDe: form.bodyDe,
    includeHtmlPart: form.includeHtmlPart,
    isActive: form.isActive,
  };
}

export interface EmailTemplatesListControllerDeps {
  templates: EmailTemplate[];
  setTemplates: React.Dispatch<React.SetStateAction<EmailTemplate[]>>;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  setCategoryFilter: React.Dispatch<React.SetStateAction<EmailTemplateCategoryFilter>>;
  setStatusFilter: React.Dispatch<React.SetStateAction<EmailTemplateStatusFilter>>;
  setEditingTemplate: React.Dispatch<React.SetStateAction<EmailTemplate | null>>;
  setIsEditorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPreviewTemplate: React.Dispatch<React.SetStateAction<EmailTemplate | null>>;
  templateToArchive: EmailTemplate | null;
  setTemplateToArchive: React.Dispatch<React.SetStateAction<EmailTemplate | null>>;
  setIsArchiving: React.Dispatch<React.SetStateAction<boolean>>;
  setActionError: React.Dispatch<React.SetStateAction<string | null>>;
  setActionStatus: React.Dispatch<React.SetStateAction<string | null>>;
  setEditorTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  setPreviewTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  archiveTriggerTestId: string | null;
  setArchiveTriggerTestId: React.Dispatch<React.SetStateAction<string | null>>;
  createAction: (
    input: CreateEmailTemplateInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  updateAction: (
    input: UpdateEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  duplicateAction: (
    input: DuplicateEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplate>>;
  archiveAction: (
    input: ArchiveEmailTemplateActionInput,
  ) => Promise<EmailTemplateActionResult<{ id: string; isActive: boolean }>>;
  router: { refresh: () => void };
  t: TranslationFunction;
}

/**
 * Pure controller factory for `EmailTemplatesList`.
 */
export function createEmailTemplatesListController(deps: EmailTemplatesListControllerDeps) {
  const findById = (id: string | undefined) =>
    id ? (deps.templates.find((item) => item.id === id) ?? null) : null;

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setSearchQuery(e.target.value);
  };

  const handleCategoryChipClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const val = (e.currentTarget.dataset.category ?? '') as EmailTemplateCategoryFilter;
    deps.setCategoryFilter(val);
  };

  const handleStatusChipClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const val = (e.currentTarget.dataset.status ?? 'all') as EmailTemplateStatusFilter;
    deps.setStatusFilter(val);
  };

  const handleNewTemplateClick = () => {
    deps.setActionError(null);
    deps.setActionStatus(null);
    deps.setEditingTemplate(null);
    deps.setEditorTriggerTestId('create-email-template-btn');
    deps.setIsEditorOpen(true);
  };

  const handleEditRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setActionError(null);
    deps.setActionStatus(null);
    deps.setEditingTemplate(found);
    deps.setEditorTriggerTestId(`edit-email-template-${found.slug}`);
    deps.setIsEditorOpen(true);
  };

  const handlePreviewRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setActionError(null);
    deps.setPreviewTriggerTestId(`preview-email-template-${found.slug}`);
    deps.setPreviewTemplate(found);
  };

  const duplicateRowById = async (id: string | undefined) => {
    const found = findById(id);
    if (!found) return;
    deps.setActionError(null);
    deps.setActionStatus(null);

    try {
      const res = await deps.duplicateAction({ id: found.id });
      if (res.success) {
        deps.setTemplates((prev) =>
          [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
        );
        deps.setActionStatus(deps.t('list.duplicatedSuccess'));
        deps.router.refresh();
      } else {
        deps.setActionError(deps.t(mapEmailTemplateErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setActionError(deps.t('errors.INTERNAL_ERROR'));
    }
  };

  const handleDuplicateRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    void duplicateRowById(e.currentTarget.dataset.id);
  };

  const handleArchiveRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const found = findById(e.currentTarget.dataset.id);
    if (!found) return;
    deps.setActionError(null);
    deps.setActionStatus(null);
    deps.setArchiveTriggerTestId(`archive-email-template-${found.slug}`);
    deps.setTemplateToArchive(found);
  };

  const restoreRowById = async (id: string | undefined) => {
    const found = findById(id);
    if (!found) return;
    deps.setActionError(null);
    deps.setActionStatus(null);

    try {
      const res = await deps.updateAction({ id: found.id, isActive: true });
      if (res.success) {
        deps.setTemplates((prev) =>
          prev.map((item) => (item.id === res.data.id ? res.data : item)),
        );
        deps.setActionStatus(deps.t('list.restoredSuccess'));
        deps.router.refresh();
      } else {
        deps.setActionError(deps.t(mapEmailTemplateErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setActionError(deps.t('errors.INTERNAL_ERROR'));
    }
  };

  const handleRestoreRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    void restoreRowById(e.currentTarget.dataset.id);
  };

  const confirmArchive = async () => {
    const target = deps.templateToArchive;
    if (!target) return;
    deps.setIsArchiving(true);
    deps.setActionError(null);

    try {
      const res = await deps.archiveAction({ id: target.id });
      if (res.success) {
        deps.setTemplates((prev) =>
          prev.map((item) => (item.id === target.id ? { ...item, isActive: false } : item)),
        );
        deps.setTemplateToArchive(null);
        deps.setActionStatus(deps.t('list.archivedSuccess'));
        deps.router.refresh();
      } else {
        deps.setTemplateToArchive(null);
        deps.setActionError(deps.t(mapEmailTemplateErrorCodeToKey(res.code)));
      }
    } catch {
      deps.setTemplateToArchive(null);
      deps.setActionError(deps.t('errors.INTERNAL_ERROR'));
    } finally {
      deps.setIsArchiving(false);
    }
  };

  const handleConfirmArchiveClick = () => {
    void confirmArchive();
  };

  const handleCloseArchiveDialog = () => {
    deps.setTemplateToArchive(null);
  };

  const handleArchiveDialogOpenChange = (open: boolean) => {
    if (!open) {
      deps.setTemplateToArchive(null);
    }
  };

  const handleArchiveDialogCloseAutoFocus = (e: Event) => {
    restoreTemplateFocusByTestId(e, deps.archiveTriggerTestId);
  };

  const handleCloseEditor = () => {
    deps.setIsEditorOpen(false);
    deps.setEditingTemplate(null);
  };

  const handleClosePreview = () => {
    deps.setPreviewTemplate(null);
  };

  const handleSaveTemplate = async (
    formData: EmailTemplateFormData,
    existingId?: string,
  ): Promise<{ ok: boolean; error?: string; field?: EmailTemplateErrorKey }> => {
    deps.setActionError(null);
    deps.setActionStatus(null);

    try {
      if (existingId) {
        const res = await deps.updateAction(buildUpdateEmailTemplatePayload(existingId, formData));
        if (res.success) {
          deps.setTemplates((prev) =>
            prev
              .map((item) => (item.id === res.data.id ? res.data : item))
              .sort((a, b) => a.name.localeCompare(b.name)),
          );
          deps.setIsEditorOpen(false);
          deps.setEditingTemplate(null);
          deps.setActionStatus(deps.t('list.savedSuccess'));
          deps.router.refresh();
          return { ok: true };
        }
        return {
          ok: false,
          error: deps.t(mapEmailTemplateErrorCodeToKey(res.code)),
          field: res.code === 'SLUG_TAKEN' ? 'slug' : 'form',
        };
      }

      const res = await deps.createAction(buildCreateEmailTemplatePayload(formData));
      if (res.success) {
        deps.setTemplates((prev) =>
          [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
        );
        deps.setIsEditorOpen(false);
        deps.setEditingTemplate(null);
        deps.setActionStatus(deps.t('list.savedSuccess'));
        deps.router.refresh();
        return { ok: true };
      }
      return {
        ok: false,
        error: deps.t(mapEmailTemplateErrorCodeToKey(res.code)),
        field: res.code === 'SLUG_TAKEN' ? 'slug' : 'form',
      };
    } catch {
      return {
        ok: false,
        error: deps.t('errors.INTERNAL_ERROR'),
        field: 'form',
      };
    }
  };

  const handlePreviewUnsavedDraft = (draft: EmailTemplateFormData) => {
    const now = new Date();
    const trimmedSlug = draft.slug.trim();
    const trimmedName = draft.name.trim();
    const trimmedDesc = draft.description.trim();
    const syntheticDraft: EmailTemplate = {
      id: 'unsaved-draft-preview',
      slug: trimmedSlug.length > 0 ? trimmedSlug : 'unsaved-draft',
      name: trimmedName.length > 0 ? trimmedName : 'Draft Preview',
      category: draft.category,
      description: trimmedDesc.length > 0 ? trimmedDesc : null,
      subjectEn: draft.subjectEn,
      subjectDe: draft.subjectDe,
      bodyEn: draft.bodyEn,
      bodyDe: draft.bodyDe,
      includeHtmlPart: draft.includeHtmlPart,
      version: 1,
      isSystem: false,
      isActive: draft.isActive,
      createdAt: now,
      updatedAt: now,
    };
    deps.setPreviewTriggerTestId('email-editor-preview-btn');
    deps.setPreviewTemplate(syntheticDraft);
  };

  return {
    handleSearchChange,
    handleCategoryChipClick,
    handleStatusChipClick,
    handleNewTemplateClick,
    handleEditRowClick,
    handlePreviewRowClick,
    duplicateRowById,
    handleDuplicateRowClick,
    handleArchiveRowClick,
    restoreRowById,
    handleRestoreRowClick,
    confirmArchive,
    handleConfirmArchiveClick,
    handleCloseArchiveDialog,
    handleArchiveDialogOpenChange,
    handleArchiveDialogCloseAutoFocus,
    handleCloseEditor,
    handleClosePreview,
    handleSaveTemplate,
    handlePreviewUnsavedDraft,
  };
}

export interface EmailTemplateEditorControllerDeps {
  template: EmailTemplate | null;
  formData: EmailTemplateFormData;
  setFormData: React.Dispatch<React.SetStateAction<EmailTemplateFormData>>;
  setErrors: React.Dispatch<React.SetStateAction<EmailTemplateFormErrors>>;
  activeTab: EmailTemplateLocale;
  setActiveTab: React.Dispatch<React.SetStateAction<EmailTemplateLocale>>;
  activeField: EmailTemplateActiveField;
  setActiveField: React.Dispatch<React.SetStateAction<EmailTemplateActiveField>>;
  selection: { start: number; end: number };
  setSelection: (next: { start: number; end: number }) => void;
  setAnnouncement: React.Dispatch<React.SetStateAction<string>>;
  setIsSubmitting: React.Dispatch<React.SetStateAction<boolean>>;
  onClose: () => void;
  onSave: (
    formData: EmailTemplateFormData,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string; field?: EmailTemplateErrorKey }>;
  onPreviewUnsaved?: (draft: EmailTemplateFormData) => void;
  t: TranslationFunction;
}

function omitEditorError(
  prev: EmailTemplateFormErrors,
  key: EmailTemplateErrorKey,
): EmailTemplateFormErrors {
  const entries = Object.entries(prev).filter(([k, v]) => k !== key && k !== 'form' && v !== '');
  return Object.fromEntries(entries);
}

function readEditableFieldValue(
  form: EmailTemplateFormData,
  field: EmailTemplateActiveField,
): string {
  switch (field) {
    case 'subjectEn':
      return form.subjectEn;
    case 'subjectDe':
      return form.subjectDe;
    case 'bodyEn':
      return form.bodyEn;
    case 'bodyDe':
      return form.bodyDe;
  }
}

function writeEditableFieldValue(
  form: EmailTemplateFormData,
  field: EmailTemplateActiveField,
  value: string,
): EmailTemplateFormData {
  switch (field) {
    case 'subjectEn':
      return { ...form, subjectEn: value };
    case 'subjectDe':
      return { ...form, subjectDe: value };
    case 'bodyEn':
      return { ...form, bodyEn: value };
    case 'bodyDe':
      return { ...form, bodyDe: value };
  }
}

/**
 * Pure controller factory for `EmailTemplateEditorModal`.
 */
export function createEmailTemplateEditorController(deps: EmailTemplateEditorControllerDeps) {
  const isCreateMode = deps.template === null;

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextName = e.target.value;
    deps.setFormData((prev) => {
      const prevAutoSlug = deriveEmailTemplateSlug(prev.name);
      const shouldAutoDerive = isCreateMode && (prev.slug === '' || prev.slug === prevAutoSlug);
      return {
        ...prev,
        name: nextName,
        slug: shouldAutoDerive ? deriveEmailTemplateSlug(nextName) : prev.slug,
      };
    });
    deps.setErrors((prev) => omitEditorError(prev, 'name'));
  };

  const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, slug: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'slug'));
  };

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    deps.setFormData((prev) => ({ ...prev, description: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'description'));
  };

  const handleCategoryRadioChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextCategory = e.target.value === 'marketing' ? 'marketing' : 'transactional';
    deps.setFormData((prev) => ({ ...prev, category: nextCategory }));
  };

  const handleIncludeHtmlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    deps.setFormData((prev) => ({ ...prev, includeHtmlPart: checked }));
  };

  const handleTabClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nextTab: EmailTemplateLocale = e.currentTarget.dataset.locale === 'de' ? 'de' : 'en';
    deps.setActiveTab(nextTab);
    deps.setActiveField(nextTab === 'de' ? 'bodyDe' : 'bodyEn');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      let nextTab: EmailTemplateLocale;
      if (e.key === 'Home') {
        nextTab = 'en';
      } else if (e.key === 'End') {
        nextTab = 'de';
      } else {
        nextTab = deps.activeTab === 'en' ? 'de' : 'en';
      }
      deps.setActiveTab(nextTab);
      deps.setActiveField(nextTab === 'de' ? 'bodyDe' : 'bodyEn');
      if (typeof document !== 'undefined') {
        document.getElementById(`email-editor-tab-${nextTab}`)?.focus();
      }
    }
  };

  const updateSelectionFromTarget = (
    field: EmailTemplateActiveField,
    el: HTMLInputElement | HTMLTextAreaElement,
  ) => {
    deps.setActiveField(field);
    deps.setSelection({
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    });
  };

  const handleSubjectEnChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    updateSelectionFromTarget('subjectEn', e.target);
    deps.setFormData((prev) => ({ ...prev, subjectEn: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'subjectEn'));
  };

  const handleSubjectDeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    updateSelectionFromTarget('subjectDe', e.target);
    deps.setFormData((prev) => ({ ...prev, subjectDe: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'subjectDe'));
  };

  const handleBodyEnChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    updateSelectionFromTarget('bodyEn', e.target);
    deps.setFormData((prev) => ({ ...prev, bodyEn: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'bodyEn'));
  };

  const handleBodyDeChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    updateSelectionFromTarget('bodyDe', e.target);
    deps.setFormData((prev) => ({ ...prev, bodyDe: value }));
    deps.setErrors((prev) => omitEditorError(prev, 'bodyDe'));
  };

  const handleFieldFocusOrSelect = (
    e:
      | React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
      | React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const field = e.currentTarget.dataset.field as EmailTemplateActiveField | undefined;
    if (field) {
      updateSelectionFromTarget(field, e.currentTarget);
    }
  };

  const resolveTargetField = (): EmailTemplateActiveField => {
    if (deps.activeTab === 'en') {
      return deps.activeField === 'subjectEn' ? 'subjectEn' : 'bodyEn';
    }
    return deps.activeField === 'subjectDe' ? 'subjectDe' : 'bodyDe';
  };

  const handleInsertTokenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const token = e.currentTarget.dataset.token;
    if (!token) return;
    const targetField = resolveTargetField();
    const { start, end } = deps.selection;

    deps.setFormData((prev) => {
      const currentText = readEditableFieldValue(prev, targetField);
      const { newText, newCursorPos } = insertEmailMergeToken(currentText, token, start, end);
      deps.setSelection({ start: newCursorPos, end: newCursorPos });
      return writeEditableFieldValue(prev, targetField, newText);
    });
    deps.setErrors((prev) => omitEditorError(prev, targetField));
    deps.setAnnouncement(deps.t('editor.tokenInsertedAnnouncement', { token: `{{${token}}}` }));
  };

  const handleInsertSnippetClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const kind = e.currentTarget.dataset.snippet as EmailMarkdownSnippetKind | undefined;
    if (!kind) return;
    const targetBody: 'bodyEn' | 'bodyDe' = deps.activeTab === 'de' ? 'bodyDe' : 'bodyEn';
    const isBodyFocused = deps.activeField === targetBody;
    const bodyText = readEditableFieldValue(deps.formData, targetBody);
    const { start, end } = isBodyFocused
      ? deps.selection
      : { start: bodyText.length, end: bodyText.length };

    deps.setFormData((prev) => {
      const currentText = readEditableFieldValue(prev, targetBody);
      const { newText, newCursorPos } = insertEmailMarkdownSnippet(currentText, kind, start, end);
      deps.setSelection({ start: newCursorPos, end: newCursorPos });
      return writeEditableFieldValue(prev, targetBody, newText);
    });
    deps.setActiveField(targetBody);
    deps.setErrors((prev) => omitEditorError(prev, targetBody));
    deps.setAnnouncement(deps.t('editor.snippetInsertedAnnouncement', { snippet: kind }));
  };

  const handlePreviewClick = () => {
    deps.onPreviewUnsaved?.(deps.formData);
  };

  const submitForm = async () => {
    const validationErrors = validateEmailTemplateForm(deps.formData, deps.t);
    if (Object.keys(validationErrors).length > 0) {
      deps.setErrors(validationErrors);
      const hasEnError = Boolean(validationErrors.subjectEn ?? validationErrors.bodyEn);
      const hasDeError = Boolean(validationErrors.subjectDe ?? validationErrors.bodyDe);
      if (deps.activeTab === 'en' && !hasEnError && hasDeError) {
        deps.setActiveTab('de');
      } else if (deps.activeTab === 'de' && !hasDeError && hasEnError) {
        deps.setActiveTab('en');
      }
      return;
    }

    deps.setErrors({});
    deps.setIsSubmitting(true);
    try {
      const res = await deps.onSave(deps.formData, deps.template?.id);
      if (!res.ok) {
        const errField = res.field ?? 'form';
        deps.setErrors({ [errField]: res.error ?? deps.t('errors.INTERNAL_ERROR') });
      }
    } finally {
      deps.setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitForm();
  };

  return {
    handleNameChange,
    handleSlugChange,
    handleDescriptionChange,
    handleCategoryRadioChange,
    handleIncludeHtmlChange,
    handleTabClick,
    handleTabKeyDown,
    handleSubjectEnChange,
    handleSubjectDeChange,
    handleBodyEnChange,
    handleBodyDeChange,
    handleFieldFocusOrSelect,
    handleInsertTokenClick,
    handleInsertSnippetClick,
    handlePreviewClick,
    submitForm,
    handleSubmit,
  };
}

export function createEmailDialogHandlers(onClose: () => void, triggerTestId?: string | null) {
  const onOpenChange = (open: boolean) => {
    if (!open) {
      onClose();
    }
  };

  const onCloseAutoFocus = (e: Event) => {
    restoreTemplateFocusByTestId(e, triggerTestId);
  };

  return {
    onOpenChange,
    onCloseAutoFocus,
  };
}

export interface EmailTemplatePreviewControllerDeps {
  previewLocale: EmailTemplateLocale;
  setPreviewLocale: React.Dispatch<React.SetStateAction<EmailTemplateLocale>>;
  setIncludeHtmlOverride: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Pure controller factory for `EmailTemplatePreviewModal`.
 */
export function createEmailTemplatePreviewController(deps: EmailTemplatePreviewControllerDeps) {
  const handleSelectLocaleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nextLocale: EmailTemplateLocale = e.currentTarget.dataset.locale === 'de' ? 'de' : 'en';
    deps.setPreviewLocale(nextLocale);
  };

  const handleLocaleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      let nextLocale: EmailTemplateLocale;
      if (e.key === 'Home') {
        nextLocale = 'en';
      } else if (e.key === 'End') {
        nextLocale = 'de';
      } else {
        nextLocale = deps.previewLocale === 'en' ? 'de' : 'en';
      }
      deps.setPreviewLocale(nextLocale);
      if (typeof document !== 'undefined') {
        document.getElementById(`email-preview-tab-${nextLocale}`)?.focus();
      }
    }
  };

  const handleToggleHtmlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    deps.setIncludeHtmlOverride(e.target.checked);
  };

  return {
    handleSelectLocaleClick,
    handleLocaleTabKeyDown,
    handleToggleHtmlChange,
  };
}

/**
 * Resolves live EN/DE preview via `previewEmailTemplateAction` for either a saved
 * template ID or an unsaved draft, returning `null` on failure so local fallback stays active.
 */
export async function fetchEmailTemplatePreview(params: {
  template: EmailTemplate;
  includeHtmlPart: boolean;
  previewAction: (
    input: PreviewEmailTemplateInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplatePreviewResult>>;
}): Promise<EmailTemplatePreviewResult | null> {
  const { template, includeHtmlPart, previewAction } = params;
  const isSavedTemplate = template.id !== 'unsaved-draft-preview';
  const payload: PreviewEmailTemplateInput = isSavedTemplate
    ? {
        templateId: template.id,
        includeHtmlPart,
      }
    : {
        category: template.category,
        subjectEn: template.subjectEn,
        subjectDe: template.subjectDe,
        bodyEn: template.bodyEn,
        bodyDe: template.bodyDe,
        includeHtmlPart,
      };

  try {
    const res = await previewAction(payload);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}
