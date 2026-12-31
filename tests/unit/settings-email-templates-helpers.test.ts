import { describe, it, expect, vi } from 'vitest';
import type * as React from 'react';
import type { EmailTemplate } from '@/server/db/schema/automations';
import { ALLOWLISTED_MERGE_TOKENS } from '@/lib/contracts/merge-tokens';
import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';
import {
  EMAIL_TOKEN_GROUPS,
  DEFAULT_EMAIL_PREVIEW_DATA,
  deriveEmailTemplateSlug,
  isValidSlugFormat,
  extractUnknownMergeTokens,
  extractUnknownTokensFromForm,
  filterEmailTemplates,
  getTemplateLocaleReadiness,
  insertEmailMarkdownSnippet,
  insertEmailMergeToken,
  initialEmailTemplateFormData,
  buildCreateEmailTemplatePayload,
  buildUpdateEmailTemplatePayload,
  validateEmailTemplateForm,
  mapEmailTemplateErrorCodeToKey,
  restoreTemplateFocusByTestId,
  createEmailDialogHandlers,
  createEmailTemplatesListController,
  createEmailTemplateEditorController,
  createEmailTemplatePreviewController,
  fetchEmailTemplatePreview,
  type EmailTemplateFormData,
} from '@/components/settings/email-templates-helpers';

function mustAt<T>(items: readonly T[], idx: number): T {
  const item = items.at(idx);
  if (item === undefined) {
    throw new Error(`Missing fixture at index ${String(idx)}`);
  }
  return item;
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

function makeTranslator(locale: 'en' | 'de' = 'en') {
  const messages = locale === 'de' ? deMessages : enMessages;
  return (key: string, values?: Record<string, string | number | Date>): string => {
    const raw = getNestedValue(messages, `settings.emails.templates.${key}`);
    if (typeof raw !== 'string') {
      throw new Error(`Missing translation key: settings.emails.templates.${key}`);
    }
    let out = raw;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  };
}

const sampleTemplates: EmailTemplate[] = [
  {
    id: '01920000-0000-7000-8000-000000000601',
    slug: 'booking-confirmation',
    name: 'Booking Confirmation',
    category: 'transactional',
    description: 'Confirms a newly booked session.',
    subjectEn: 'Booking confirmed: {{project.title}}',
    subjectDe: 'Buchung bestätigt: {{project.title}}',
    bodyEn: 'Hello {{client.name}}, confirmed!',
    bodyDe: 'Hallo {{client.name}}, bestätigt!',
    includeHtmlPart: true,
    version: 2,
    isSystem: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000606',
    slug: 'seasonal-mini-sessions',
    name: 'Seasonal Mini Sessions',
    category: 'marketing',
    description: 'Opt-in mini session promo.',
    subjectEn: 'Mini sessions open',
    subjectDe: 'Mini-Shootings offen',
    bodyEn: 'Hello {{client.name}}',
    bodyDe: 'Hallo {{client.name}}',
    includeHtmlPart: false,
    version: 1,
    isSystem: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000699',
    slug: 'legacy-promo',
    name: 'Legacy Spring Promo',
    category: 'marketing',
    description: null,
    subjectEn: 'Spring special',
    subjectDe: '',
    bodyEn: 'Body EN',
    bodyDe: '   ',
    includeHtmlPart: true,
    version: 3,
    isSystem: false,
    isActive: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
];

describe('TASK-0102: email-templates-helpers unit tests', () => {
  it('AC-1: filters templates purely in memory by search query, category, and active/archived status', () => {
    expect(filterEmailTemplates(sampleTemplates, { status: 'all' })).toHaveLength(3);
    expect(filterEmailTemplates(sampleTemplates, { status: 'active' })).toHaveLength(2);
    expect(filterEmailTemplates(sampleTemplates, { status: 'archived' })).toHaveLength(1);
    expect(
      filterEmailTemplates(sampleTemplates, { category: 'marketing', status: 'all' }),
    ).toHaveLength(2);
    expect(
      filterEmailTemplates(sampleTemplates, { category: 'transactional', status: 'all' }),
    ).toHaveLength(1);
    expect(
      filterEmailTemplates(sampleTemplates, { searchQuery: 'seasonal', status: 'all' }).map(
        (t) => t.slug,
      ),
    ).toEqual(['seasonal-mini-sessions']);
    expect(
      filterEmailTemplates(sampleTemplates, { searchQuery: 'BOOKING', status: 'all' }).map(
        (t) => t.slug,
      ),
    ).toEqual(['booking-confirmation']);
  });

  it('AC-1: computes EN/DE readiness badges accurately', () => {
    expect(getTemplateLocaleReadiness(mustAt(sampleTemplates, 0))).toEqual({
      enReady: true,
      deReady: true,
    });
    expect(getTemplateLocaleReadiness(mustAt(sampleTemplates, 2))).toEqual({
      enReady: true,
      deReady: false,
    });
  });

  it('AC-2: exposes all allowlisted merge tokens grouped by namespace and inserts tokens/Markdown cleanly', () => {
    const groupedTokens = EMAIL_TOKEN_GROUPS.flatMap((g) => g.tokens);
    expect(new Set(groupedTokens)).toEqual(new Set(ALLOWLISTED_MERGE_TOKENS));
    expect(DEFAULT_EMAIL_PREVIEW_DATA.client?.name).toBe('Emma & Liam');

    const tokenRes = insertEmailMergeToken('Hello !', 'client.name', 6, 6);
    expect(tokenRes.newText).toBe('Hello {{client.name}}!');
    expect(tokenRes.newCursorPos).toBe(6 + '{{client.name}}'.length);

    expect(insertEmailMarkdownSnippet('Hello ', 'bold', 6, 6).newText).toBe('Hello **bold**');
    expect(insertEmailMarkdownSnippet('Hello world', 'bold', 6, 11).newText).toBe(
      'Hello **world**',
    );
    expect(insertEmailMarkdownSnippet('Hello ', 'italic', 6, 6).newText).toBe('Hello *italic*');
    expect(insertEmailMarkdownSnippet('Hello world', 'italic', 6, 11).newText).toBe(
      'Hello *world*',
    );
    expect(insertEmailMarkdownSnippet('Line 1', 'list', 6, 6).newText).toBe('Line 1\n- list item');
    expect(insertEmailMarkdownSnippet('', 'list', 0, 0).newText).toBe('- list item');
    expect(insertEmailMarkdownSnippet('Visit ', 'link', 6, 6).newText).toBe(
      'Visit [link](https://example.com)',
    );
  });

  it('AC-3: extractUnknownMergeTokens detects unmapped and prototype-pollution tokens linearly without crashing', () => {
    expect(
      extractUnknownMergeTokens('Hi {{ client.name }}, {{shoot.date}} and {{project.stage}}!'),
    ).toEqual([]);
    expect(
      extractUnknownMergeTokens(
        'Bad {{foo.bar}} and {{__proto__}} and {{ constructor }} and {{client.prototype}} and {{foo.bar}}',
      ),
    ).toEqual(['foo.bar', '__proto__', 'constructor', 'client.prototype']);

    const formTokens = extractUnknownTokensFromForm({
      subjectEn: 'Hi {{bad.subj}}',
      subjectDe: 'Hallo {{client.name}}',
      bodyEn: 'Body {{__proto__}}',
      bodyDe: 'Text {{unknown.de}}',
    });
    expect(formTokens).toEqual(['bad.subj', '__proto__', 'unknown.de']);

    const malicious = '{{'.repeat(5000) + 'unclosed';
    expect(extractUnknownMergeTokens(malicious)).toEqual([]);
    expect(extractUnknownMergeTokens('')).toEqual([]);
    expect(extractUnknownMergeTokens('{{   }}')).toEqual([]);
  });

  it('AC-2, AC-6: validates template form and builds create/update payloads cleanly', () => {
    const tEn = makeTranslator('en');
    const tDe = makeTranslator('de');

    expect(deriveEmailTemplateSlug('Spring Mini Sessions (2026)!')).toBe(
      'spring-mini-sessions-2026',
    );

    const emptyForm = initialEmailTemplateFormData(null);
    const errorsEn = validateEmailTemplateForm(emptyForm, tEn);
    expect(errorsEn.name).toBeTruthy();
    expect(errorsEn.slug).toBeTruthy();
    expect(errorsEn.subjectEn).toBeTruthy();
    expect(errorsEn.subjectDe).toBeTruthy();
    expect(errorsEn.bodyEn).toBeTruthy();
    expect(errorsEn.bodyDe).toBeTruthy();

    const errorsDe = validateEmailTemplateForm({ ...emptyForm, slug: 'Invalid--Slug' }, tDe);
    expect(errorsDe.slug).toContain('Kleinbuchstaben');

    const tpl0 = mustAt(sampleTemplates, 0);
    const validForm = {
      ...initialEmailTemplateFormData(tpl0),
      name: 'Updated Booking',
      slug: 'updated-booking',
    };
    expect(validateEmailTemplateForm(validForm, tEn)).toEqual({});
    expect(buildCreateEmailTemplatePayload(validForm)).toMatchObject({
      name: 'Updated Booking',
      slug: 'updated-booking',
      category: 'transactional',
      includeHtmlPart: true,
    });
    expect(buildUpdateEmailTemplatePayload('tpl-1', validForm)).toMatchObject({
      id: 'tpl-1',
      name: 'Updated Booking',
    });

    expect(mapEmailTemplateErrorCodeToKey('SLUG_TAKEN')).toBe('errors.SLUG_TAKEN');
    expect(mapEmailTemplateErrorCodeToKey('UNKNOWN')).toBe('errors.INTERNAL_ERROR');
  });

  it('AC-1, AC-2, AC-4, AC-5: controllers manage search, filtering, duplication, archiving, editor, and preview state cleanly', async () => {
    const t = makeTranslator('en');
    const tpl0 = mustAt(sampleTemplates, 0);
    let templatesState = [...sampleTemplates];
    const setTemplates = vi.fn<React.Dispatch<React.SetStateAction<EmailTemplate[]>>>((updater) => {
      templatesState = typeof updater === 'function' ? updater(templatesState) : updater;
    });
    const setSearchQuery = vi.fn();
    const setCategoryFilter = vi.fn();
    const setStatusFilter = vi.fn();
    const setEditingTemplate = vi.fn();
    const setIsEditorOpen = vi.fn();
    const setPreviewTemplate = vi.fn();
    const setTemplateToArchive = vi.fn();
    const setIsArchiving = vi.fn();
    const setActionError = vi.fn();
    const setActionStatus = vi.fn();
    const setEditorTriggerTestId = vi.fn();
    const setPreviewTriggerTestId = vi.fn();
    const setArchiveTriggerTestId = vi.fn();
    const router = { refresh: vi.fn() };

    const duplicateAction = vi.fn(() =>
      Promise.resolve({
        success: true as const,
        data: { ...tpl0, id: 'dup-1', slug: 'booking-confirmation-copy' },
      }),
    );
    const archiveAction = vi.fn(() =>
      Promise.resolve({
        success: true as const,
        data: { id: tpl0.id, isActive: false },
      }),
    );
    const createAction = vi.fn(() =>
      Promise.resolve({
        success: true as const,
        data: { ...tpl0, id: 'new-1', slug: 'custom-tpl' },
      }),
    );
    const updateAction = vi.fn(() =>
      Promise.resolve({
        success: true as const,
        data: { ...tpl0, version: 3 },
      }),
    );

    const listCtrl = createEmailTemplatesListController({
      templates: sampleTemplates,
      setTemplates,
      setSearchQuery,
      setCategoryFilter,
      setStatusFilter,
      setEditingTemplate,
      setIsEditorOpen,
      setPreviewTemplate,
      templateToArchive: tpl0,
      setTemplateToArchive,
      setIsArchiving,
      setActionError,
      setActionStatus,
      setEditorTriggerTestId,
      setPreviewTriggerTestId,
      archiveTriggerTestId: 'archive-email-template-booking-confirmation',
      setArchiveTriggerTestId,
      createAction,
      updateAction,
      duplicateAction,
      archiveAction,
      router,
      t,
    });

    listCtrl.handleSearchChange({
      target: { value: 'booking' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(setSearchQuery).toHaveBeenCalledWith('booking');

    listCtrl.handleCategoryChipClick({
      currentTarget: { dataset: { category: 'marketing' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setCategoryFilter).toHaveBeenCalledWith('marketing');

    listCtrl.handleStatusChipClick({
      currentTarget: { dataset: { status: 'archived' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setStatusFilter).toHaveBeenCalledWith('archived');

    await listCtrl.duplicateRowById(tpl0.id);
    expect(duplicateAction).toHaveBeenCalledWith({ id: tpl0.id });
    expect(router.refresh).toHaveBeenCalled();

    await listCtrl.confirmArchive();
    expect(archiveAction).toHaveBeenCalledWith({ id: tpl0.id });
    expect(setTemplateToArchive).toHaveBeenCalledWith(null);

    let formState = initialEmailTemplateFormData(null);
    const setFormData = vi.fn<React.Dispatch<React.SetStateAction<EmailTemplateFormData>>>(
      (updater) => {
        formState = typeof updater === 'function' ? updater(formState) : updater;
      },
    );
    const setErrors = vi.fn();
    const setActiveTab = vi.fn();
    const setAnnouncement = vi.fn();
    const setIsSubmitting = vi.fn();
    const onClose = vi.fn();
    const onSave = vi.fn(() => Promise.resolve({ ok: true }));
    const onPreviewUnsaved = vi.fn();
    let selState = { start: 0, end: 0 };

    const editorCtrl = createEmailTemplateEditorController({
      template: null,
      formData: formState,
      setFormData,
      setErrors,
      activeTab: 'en',
      setActiveTab,
      activeField: 'bodyEn',
      setActiveField: vi.fn(),
      selection: selState,
      setSelection: (next) => {
        selState = next;
      },
      setAnnouncement,
      setIsSubmitting,
      onClose,
      onSave,
      onPreviewUnsaved,
      t,
    });

    editorCtrl.handleInsertTokenClick({
      currentTarget: { dataset: { token: 'client.name' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(formState.bodyEn).toBe('{{client.name}}');

    editorCtrl.handleInsertSnippetClick({
      currentTarget: { dataset: { snippet: 'bold' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(formState.bodyEn).toContain('**bold**');

    const setPreviewLocale = vi.fn();
    const setIncludeHtmlOverride = vi.fn();
    const previewCtrl = createEmailTemplatePreviewController({
      previewLocale: 'en',
      setPreviewLocale,
      setIncludeHtmlOverride,
    });
    previewCtrl.handleSelectLocaleClick({
      currentTarget: { dataset: { locale: 'de' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setPreviewLocale).toHaveBeenCalledWith('de');
    previewCtrl.handleToggleHtmlChange({
      target: { checked: false },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(setIncludeHtmlOverride).toHaveBeenCalledWith(false);
  });

  it('AC-1..AC-6: exercises validation boundary caps, list error/restore/save branches, editor tab/keyboard/submit branches, dialog focus restoration, and preview fetcher', async () => {
    const t = makeTranslator('en');
    const tpl0 = mustAt(sampleTemplates, 0);
    const tpl2 = mustAt(sampleTemplates, 2);

    expect(isValidSlugFormat('valid-slug-1')).toBe(true);
    expect(isValidSlugFormat('-leading')).toBe(false);
    expect(isValidSlugFormat('double--hyphen')).toBe(false);

    const longForm = {
      name: 'a'.repeat(151),
      slug: 'a'.repeat(101),
      category: 'transactional' as const,
      description: 'a'.repeat(501),
      subjectEn: 'a'.repeat(201),
      subjectDe: 'a'.repeat(201),
      bodyEn: 'a'.repeat(20001),
      bodyDe: 'a'.repeat(20001),
      includeHtmlPart: true,
      isActive: true,
    };
    const longErrors = validateEmailTemplateForm(longForm, t);
    expect(longErrors.name).toBeTruthy();
    expect(longErrors.slug).toBeTruthy();
    expect(longErrors.description).toBeTruthy();
    expect(longErrors.subjectEn).toBeTruthy();
    expect(longErrors.subjectDe).toBeTruthy();
    expect(longErrors.bodyEn).toBeTruthy();
    expect(longErrors.bodyDe).toBeTruthy();

    expect(mapEmailTemplateErrorCodeToKey(undefined)).toBe('errors.INTERNAL_ERROR');
    expect(mapEmailTemplateErrorCodeToKey('FORBIDDEN')).toBe('errors.FORBIDDEN');

    const preventDefault = vi.fn();
    restoreTemplateFocusByTestId({ preventDefault } as unknown as Event, null);
    expect(preventDefault).not.toHaveBeenCalled();

    const onClose = vi.fn();
    const dialogHandlers = createEmailDialogHandlers(onClose, 'trigger-id');
    dialogHandlers.onOpenChange(true);
    expect(onClose).not.toHaveBeenCalled();
    dialogHandlers.onOpenChange(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    dialogHandlers.onCloseAutoFocus({ preventDefault } as unknown as Event);

    let templatesState = [...sampleTemplates];
    const setTemplates = vi.fn<React.Dispatch<React.SetStateAction<EmailTemplate[]>>>((updater) => {
      templatesState = typeof updater === 'function' ? updater(templatesState) : updater;
    });
    const setEditingTemplate = vi.fn();
    const setIsEditorOpen = vi.fn();
    const setPreviewTemplate = vi.fn();
    const setTemplateToArchive = vi.fn();
    const setIsArchiving = vi.fn();
    const setActionError = vi.fn();
    const setActionStatus = vi.fn();
    const router = { refresh: vi.fn() };

    const createAction = vi.fn();
    const updateAction = vi.fn();
    const duplicateAction = vi.fn();
    const archiveAction = vi.fn();

    const listCtrl = createEmailTemplatesListController({
      templates: sampleTemplates,
      setTemplates,
      setSearchQuery: vi.fn(),
      setCategoryFilter: vi.fn(),
      setStatusFilter: vi.fn(),
      setEditingTemplate,
      setIsEditorOpen,
      setPreviewTemplate,
      templateToArchive: tpl0,
      setTemplateToArchive,
      setIsArchiving,
      setActionError,
      setActionStatus,
      setEditorTriggerTestId: vi.fn(),
      setPreviewTriggerTestId: vi.fn(),
      archiveTriggerTestId: 'archive-btn',
      setArchiveTriggerTestId: vi.fn(),
      createAction,
      updateAction,
      duplicateAction,
      archiveAction,
      router,
      t,
    });

    listCtrl.handleNewTemplateClick();
    expect(setEditingTemplate).toHaveBeenCalledWith(null);
    expect(setIsEditorOpen).toHaveBeenCalledWith(true);

    listCtrl.handleEditRowClick({
      currentTarget: { dataset: { id: tpl0.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setEditingTemplate).toHaveBeenCalledWith(tpl0);

    listCtrl.handlePreviewRowClick({
      currentTarget: { dataset: { id: tpl0.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setPreviewTemplate).toHaveBeenCalledWith(tpl0);

    listCtrl.handleArchiveRowClick({
      currentTarget: { dataset: { id: tpl0.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setTemplateToArchive).toHaveBeenCalledWith(tpl0);

    listCtrl.handleCloseArchiveDialog();
    listCtrl.handleArchiveDialogOpenChange(false);
    listCtrl.handleArchiveDialogOpenChange(true);
    listCtrl.handleArchiveDialogCloseAutoFocus({ preventDefault } as unknown as Event);
    listCtrl.handleCloseEditor();
    listCtrl.handleClosePreview();

    listCtrl.handleEditRowClick({
      currentTarget: { dataset: { id: 'missing' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    listCtrl.handlePreviewRowClick({
      currentTarget: { dataset: { id: 'missing' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    listCtrl.handleArchiveRowClick({
      currentTarget: { dataset: { id: 'missing' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);

    // Trigger non-async wrappers as well
    duplicateAction.mockResolvedValueOnce({ success: true, data: tpl0 });
    listCtrl.handleDuplicateRowClick({
      currentTarget: { dataset: { id: tpl0.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    updateAction.mockResolvedValueOnce({ success: true, data: { ...tpl2, isActive: true } });
    listCtrl.handleRestoreRowClick({
      currentTarget: { dataset: { id: tpl2.id } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    archiveAction.mockResolvedValueOnce({
      success: true,
      data: { id: tpl0.id, isActive: false },
    });
    listCtrl.handleConfirmArchiveClick();

    updateAction.mockResolvedValueOnce({ success: true, data: { ...tpl2, isActive: true } });
    await listCtrl.restoreRowById(tpl2.id);
    expect(setActionStatus).toHaveBeenCalled();

    updateAction.mockResolvedValueOnce({ success: false, code: 'NOT_FOUND', error: 'missing' });
    await listCtrl.restoreRowById(tpl2.id);
    expect(setActionError).toHaveBeenCalled();

    updateAction.mockRejectedValueOnce(new Error('network'));
    await listCtrl.restoreRowById(tpl2.id);

    duplicateAction.mockResolvedValueOnce({ success: false, code: 'FORBIDDEN', error: 'nope' });
    await listCtrl.duplicateRowById(tpl0.id);
    duplicateAction.mockRejectedValueOnce(new Error('network'));
    await listCtrl.duplicateRowById(tpl0.id);

    archiveAction.mockResolvedValueOnce({ success: false, code: 'FORBIDDEN', error: 'nope' });
    await listCtrl.confirmArchive();
    archiveAction.mockRejectedValueOnce(new Error('network'));
    await listCtrl.confirmArchive();

    const validDraft = initialEmailTemplateFormData(tpl0);
    createAction.mockResolvedValueOnce({ success: true, data: tpl0 });
    expect(await listCtrl.handleSaveTemplate(validDraft)).toEqual({ ok: true });

    createAction.mockResolvedValueOnce({ success: false, code: 'SLUG_TAKEN', error: 'dup' });
    expect(await listCtrl.handleSaveTemplate(validDraft)).toMatchObject({
      ok: false,
      field: 'slug',
    });

    createAction.mockResolvedValueOnce({ success: false, code: 'FORBIDDEN', error: 'nope' });
    expect(await listCtrl.handleSaveTemplate(validDraft)).toMatchObject({
      ok: false,
      field: 'form',
    });

    createAction.mockRejectedValueOnce(new Error('boom'));
    expect(await listCtrl.handleSaveTemplate(validDraft)).toMatchObject({
      ok: false,
      field: 'form',
    });

    updateAction.mockResolvedValueOnce({ success: true, data: tpl0 });
    expect(await listCtrl.handleSaveTemplate(validDraft, tpl0.id)).toEqual({ ok: true });

    updateAction.mockResolvedValueOnce({ success: false, code: 'SLUG_TAKEN', error: 'dup' });
    expect(await listCtrl.handleSaveTemplate(validDraft, tpl0.id)).toMatchObject({
      ok: false,
      field: 'slug',
    });

    updateAction.mockResolvedValueOnce({ success: false, code: 'FORBIDDEN', error: 'nope' });
    expect(await listCtrl.handleSaveTemplate(validDraft, tpl0.id)).toMatchObject({
      ok: false,
      field: 'form',
    });

    await listCtrl.duplicateRowById('missing');
    await listCtrl.restoreRowById('missing');
    const emptyArchiveCtrl = createEmailTemplatesListController({
      templates: sampleTemplates,
      setTemplates,
      setSearchQuery: vi.fn(),
      setCategoryFilter: vi.fn(),
      setStatusFilter: vi.fn(),
      setEditingTemplate,
      setIsEditorOpen,
      setPreviewTemplate,
      templateToArchive: null,
      setTemplateToArchive,
      setIsArchiving,
      setActionError,
      setActionStatus,
      setEditorTriggerTestId: vi.fn(),
      setPreviewTriggerTestId: vi.fn(),
      archiveTriggerTestId: null,
      setArchiveTriggerTestId: vi.fn(),
      createAction,
      updateAction,
      duplicateAction,
      archiveAction,
      router,
      t,
    });
    await emptyArchiveCtrl.confirmArchive();

    listCtrl.handlePreviewUnsavedDraft({
      ...validDraft,
      name: '  ',
      slug: '  ',
      description: '  ',
    });

    let formState = initialEmailTemplateFormData(null);
    const setFormData = vi.fn<React.Dispatch<React.SetStateAction<EmailTemplateFormData>>>(
      (updater) => {
        formState = typeof updater === 'function' ? updater(formState) : updater;
      },
    );
    const setErrors = vi.fn();
    const setActiveTab = vi.fn();
    const setActiveField = vi.fn();
    const setIsSubmitting = vi.fn();
    const onSave = vi.fn<
      (
        formData: EmailTemplateFormData,
        existingId?: string,
      ) => Promise<{ ok: boolean; error?: string; field?: 'slug' | 'form' }>
    >(() => Promise.resolve({ ok: false, error: 'Slug taken', field: 'slug' }));
    const onPreviewUnsaved = vi.fn();
    let selState = { start: 0, end: 0 };

    const editorCtrl = createEmailTemplateEditorController({
      template: null,
      formData: formState,
      setFormData,
      setErrors,
      activeTab: 'en',
      setActiveTab,
      activeField: 'bodyEn',
      setActiveField,
      selection: selState,
      setSelection: (next) => {
        selState = next;
      },
      setAnnouncement: vi.fn(),
      setIsSubmitting,
      onClose: vi.fn(),
      onSave,
      onPreviewUnsaved,
      t,
    });

    editorCtrl.handleNameChange({
      target: { value: 'Welcome Note' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(formState.slug).toBe('welcome-note');

    editorCtrl.handleSlugChange({
      target: { value: 'custom-slug' },
    } as React.ChangeEvent<HTMLInputElement>);
    editorCtrl.handleNameChange({
      target: { value: 'Renamed Note' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(formState.slug).toBe('custom-slug');

    editorCtrl.handleDescriptionChange({
      target: { value: 'Desc' },
    } as React.ChangeEvent<HTMLInputElement>);
    editorCtrl.handleCategoryRadioChange({
      target: { value: 'marketing' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(formState.category).toBe('marketing');
    editorCtrl.handleCategoryRadioChange({
      target: { value: 'transactional' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(formState.category).toBe('transactional');
    editorCtrl.handleIncludeHtmlChange({
      target: { checked: false },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(formState.includeHtmlPart).toBe(false);

    editorCtrl.handleTabClick({
      currentTarget: { dataset: { locale: 'de' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    editorCtrl.handleTabClick({
      currentTarget: { dataset: { locale: 'en' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    expect(setActiveTab).toHaveBeenCalledWith('de');

    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter']) {
      editorCtrl.handleTabKeyDown({
        key,
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    }

    editorCtrl.handleSubjectEnChange({
      target: { value: 'Subj EN', selectionStart: 7, selectionEnd: 7 },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    editorCtrl.handleSubjectDeChange({
      target: { value: 'Subj DE', selectionStart: 7, selectionEnd: 7 },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    editorCtrl.handleBodyEnChange({
      target: { value: 'Body EN', selectionStart: 7, selectionEnd: 7 },
    } as unknown as React.ChangeEvent<HTMLTextAreaElement>);
    editorCtrl.handleBodyDeChange({
      target: { value: 'Body DE', selectionStart: 7, selectionEnd: 7 },
    } as unknown as React.ChangeEvent<HTMLTextAreaElement>);
    editorCtrl.handleFieldFocusOrSelect({
      currentTarget: {
        dataset: { field: 'subjectEn' },
        value: 'Subj EN',
        selectionStart: 0,
        selectionEnd: 0,
      },
    } as unknown as React.FocusEvent<HTMLInputElement>);
    editorCtrl.handleFieldFocusOrSelect({
      currentTarget: { dataset: {}, value: 'Subj EN', selectionStart: 0, selectionEnd: 0 },
    } as unknown as React.FocusEvent<HTMLInputElement>);
    editorCtrl.handleInsertTokenClick({
      currentTarget: { dataset: {} },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    editorCtrl.handleInsertSnippetClick({
      currentTarget: { dataset: {} },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    editorCtrl.handlePreviewClick();
    expect(onPreviewUnsaved).toHaveBeenCalled();

    const deTabEditorCtrl = createEmailTemplateEditorController({
      template: tpl0,
      formData: {
        ...formState,
        name: 'Valid',
        slug: 'valid',
        subjectEn: '',
        bodyEn: '',
        subjectDe: 'Subj DE',
        bodyDe: 'Body DE',
      },
      setFormData,
      setErrors,
      activeTab: 'de',
      setActiveTab,
      activeField: 'subjectDe',
      setActiveField,
      selection: selState,
      setSelection: (next) => {
        selState = next;
      },
      setAnnouncement: vi.fn(),
      setIsSubmitting,
      onClose: vi.fn(),
      onSave,
      t,
    });
    deTabEditorCtrl.handleInsertTokenClick({
      currentTarget: { dataset: { token: 'shoot.date' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    deTabEditorCtrl.handleInsertSnippetClick({
      currentTarget: { dataset: { snippet: 'italic' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    await deTabEditorCtrl.submitForm();
    expect(setActiveTab).toHaveBeenCalledWith('en');

    const deErrorCtrl = createEmailTemplateEditorController({
      template: null,
      formData: {
        ...formState,
        name: 'Valid',
        slug: 'valid',
        subjectEn: 'Subj',
        bodyEn: 'Body',
        subjectDe: '',
        bodyDe: '',
      },
      setFormData,
      setErrors,
      activeTab: 'en',
      setActiveTab,
      activeField: 'bodyEn',
      setActiveField,
      selection: selState,
      setSelection: (next) => {
        selState = next;
      },
      setAnnouncement: vi.fn(),
      setIsSubmitting,
      onClose: vi.fn(),
      onSave,
      t,
    });
    await deErrorCtrl.submitForm();
    expect(setActiveTab).toHaveBeenCalledWith('de');

    const validSubmitCtrl = createEmailTemplateEditorController({
      template: null,
      formData: {
        ...formState,
        name: 'Valid',
        slug: 'valid',
        subjectEn: 'Subj EN',
        subjectDe: 'Subj DE',
        bodyEn: 'Body EN',
        bodyDe: 'Body DE',
      },
      setFormData,
      setErrors,
      activeTab: 'de',
      setActiveTab,
      activeField: 'bodyDe',
      setActiveField,
      selection: selState,
      setSelection: (next) => {
        selState = next;
      },
      setAnnouncement: vi.fn(),
      setIsSubmitting,
      onClose: vi.fn(),
      onSave,
      t,
    });
    validSubmitCtrl.handleSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await validSubmitCtrl.submitForm();
    onSave.mockResolvedValueOnce({ ok: false });
    await validSubmitCtrl.submitForm();
    expect(onSave).toHaveBeenCalled();

    const setPreviewLocale = vi.fn();
    const previewCtrl = createEmailTemplatePreviewController({
      previewLocale: 'en',
      setPreviewLocale,
      setIncludeHtmlOverride: vi.fn(),
    });
    previewCtrl.handleSelectLocaleClick({
      currentTarget: { dataset: { locale: 'en' } },
    } as unknown as React.MouseEvent<HTMLButtonElement>);
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter']) {
      previewCtrl.handleLocaleTabKeyDown({
        key,
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    }
    expect(setPreviewLocale).toHaveBeenCalledWith('de');

    const previewAction = vi.fn();
    previewAction.mockResolvedValueOnce({
      success: true,
      data: {
        includeHtmlPart: true,
        category: 'transactional',
        en: { subject: 'S', text: 'T', html: '<p>T</p>', unmappedTokens: [] },
        de: { subject: 'S', text: 'T', html: '<p>T</p>', unmappedTokens: [] },
      },
    });
    const savedRes = await fetchEmailTemplatePreview({
      template: tpl0,
      includeHtmlPart: true,
      previewAction,
    });
    expect(savedRes?.en.subject).toBe('S');

    previewAction.mockResolvedValueOnce({ success: false, code: 'NOT_FOUND', error: 'missing' });
    const draftRes = await fetchEmailTemplatePreview({
      template: { ...tpl0, id: 'unsaved-draft-preview' },
      includeHtmlPart: false,
      previewAction,
    });
    expect(draftRes).toBeNull();

    previewAction.mockRejectedValueOnce(new Error('boom'));
    const errRes = await fetchEmailTemplatePreview({
      template: tpl0,
      includeHtmlPart: true,
      previewAction,
    });
    expect(errRes).toBeNull();
  });
});
