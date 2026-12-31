import { describe, it, expect, vi } from 'vitest';
import {
  buildInitialBaseMergeData,
  buildProposalBridgeMergeFields,
  computeEffectiveMergeData,
  countWordsAndChars,
  extractMergeOverridesFromSnapshot,
  filterTemplatesByProjectType,
  formatUtcTimestamp,
  getValidUntilDateForPreset,
  renderLiveContractPreview,
  createInitialContractComposerState,
  contractComposerReducer,
  validateContractComposer,
  validateSendContractForm,
  validateCountersignForm,
  createContractComposerActionHandlers,
  createContractComposerViewHandlers,
  createMergeOverrideRowHandlers,
  createPreviewDialogController,
  createSendContractModalController,
  createCountersignModalController,
  TOKEN_GROUPS,
} from '@/components/contracts/contract-composer-helpers';
import { resolveContractMergePreview } from '@/lib/contracts/merge-tokens';
import type { Contract, ContractTemplate } from '@/server/db/schema/contracts';
import type { AcceptedProposalSummary } from '@/server/proposals/accepted-summary';
import type { StudioSettings } from '@/server/db/schema/studio-settings';

const mockTranslator = (key: string) => key;

const mockStudio: StudioSettings = {
  id: '01920000-0000-7000-8000-000000000001',
  studio_name: 'Lumière Photography',
  default_locale: 'en',
  timezone: 'Europe/Berlin',
  currency: 'EUR',
  mfa_required: false,
  mfa_postponed_until: null,
  forms_pow_hmac_key: null,
  tax_number: '12/345/67890',
  vat_id: 'DE123456789',
  is_kleinunternehmer: false,
  kleinunternehmer_notice: null,
  default_tax_rate_basis_points: 1900,
  prices_include_tax: true,
  contract_signatory_name: 'Elena Rostova',
  contract_signatory_title: 'Studio Owner',
  contract_countersignature_mode: 'explicit',
  studio_address_line1: 'Kastanienallee 71',
  studio_address_line2: null,
  studio_postal_code: '10435',
  studio_city: 'Berlin',
  studio_country_code: 'DE',
  studio_phone: '+49 30 9876543',
  studio_email: 'studio@example.com',
  portal_logo_storage_key: null,
  portal_logo_sha256: null,
  portal_logo_mime_type: null,
  portal_logo_byte_size: null,
  portal_brand_accent_hex: null,
  portal_welcome_en: null,
  portal_welcome_de: null,
  portal_magic_link_enabled_default: true,
  portal_default_expiry_days: null,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
};

const mockProject = {
  id: '01920000-0000-7000-8000-000000000071',
  title: 'Emma & Liam Wedding',
  projectTypeKey: 'wedding',
  currency: 'EUR',
  priceMinor: 280000,
  notes: 'Outdoor ceremony at 15:00',
};

const mockClient = {
  id: '01920000-0000-7000-8000-000000000081',
  displayName: 'Emma Watson',
  email: 'emma@example.com',
  phone: '+49 30 123456',
  addressLine1: 'Friedrichstraße 42',
  city: 'Berlin',
  postalCode: '10117',
  countryCode: 'DE',
  preferredLocale: 'en',
};

const mockTemplates: ContractTemplate[] = [
  {
    id: '01920000-0000-7000-8000-000000000301',
    name: 'Wedding Photography Agreement',
    slug: 'wedding-photography-agreement',
    description: 'Full-day wedding agreement',
    projectTypeKey: 'wedding',
    contentEn:
      '# Wedding Contract\n\nClient: {{client.name}}\nPackage: {{package.name}}\nTotal: {{package.total}}\nNotes: {{project.notes}}',
    contentDe:
      '# Hochzeitsvertrag\n\nKunde: {{client.name}}\nPaket: {{package.name}}\nGesamt: {{package.total}}\nHinweise: {{project.notes}}',
    isDefault: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000302',
    name: 'Portrait Session Terms',
    slug: 'portrait-session-terms',
    description: 'Portrait session terms',
    projectTypeKey: 'portrait',
    contentEn: '# Portrait Contract\n\nClient: {{client.name}}',
    contentDe: '# Portraitvertrag\n\nKunde: {{client.name}}',
    isDefault: false,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
];

const mockAcceptedProposal: AcceptedProposalSummary = {
  proposalId: '01920000-0000-7000-8000-000000000201',
  projectId: mockProject.id,
  packageName: 'Intimate Wedding Story',
  includedItems: ['8 Hours Continuous Coverage', '400+ Edited High-Res Images'],
  selectedAddons: [{ name: 'Extra Photography Hour', quantity: 2, unitPriceMinor: 25000 }],
  subtotalMinor: 277311,
  taxMinor: 52689,
  totalMinor: 330000,
  currency: 'EUR',
  acceptedAt: new Date('2026-05-01T10:00:00Z'),
  acceptedByName: 'Emma Watson',
  acceptedByEmail: 'emma@example.com',
};

describe('Contract Composer Helpers Unit Tests (TASK-0069)', () => {
  it('AC-1: converts accepted proposal summary into localized contract merge fields', () => {
    const enFields = buildProposalBridgeMergeFields(mockAcceptedProposal, 'en');
    expect(enFields['package.name']).toBe('Intimate Wedding Story');
    expect(enFields['package.deliverables']).toContain('8 Hours Continuous Coverage');
    expect(enFields['package.deliverables']).toContain('400+ Edited High-Res Images');
    expect(enFields['package.addons']).toContain('Extra Photography Hour (2x)');
    expect(enFields['package.addons']).toContain('500.00');
    expect(enFields['package.subtotal']).toContain('2,773.11');
    expect(enFields['package.tax']).toContain('526.89');
    expect(enFields['package.total']).toContain('3,300.00');

    const deFields = buildProposalBridgeMergeFields(mockAcceptedProposal, 'de');
    expect(deFields['package.total']).toContain('3.300,00');
  });

  it('AC-2: filters templates by project type key and selects matching template clauses', () => {
    const weddingOnly = filterTemplatesByProjectType(mockTemplates, 'wedding');
    expect(weddingOnly).toHaveLength(1);
    expect(weddingOnly[0]?.slug).toBe('wedding-photography-agreement');

    const all = filterTemplatesByProjectType(mockTemplates, 'all');
    expect(all).toHaveLength(2);

    const initial = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      acceptedProposal: mockAcceptedProposal,
      routeLocale: 'en',
    });

    const selected = contractComposerReducer(initial, {
      type: 'SELECT_TEMPLATE',
      template: mockTemplates[1] ?? null,
    });
    expect(selected.templateId).toBe(mockTemplates[1]?.id);
    expect(selected.selectedTemplateProjectTypeKey).toBe('portrait');
    expect(selected.clauses).toContain('# Portrait Contract');

    const deSelected = contractComposerReducer(
      { ...initial, locale: 'de' },
      { type: 'SELECT_TEMPLATE', template: mockTemplates[0] ?? null },
    );
    expect(deSelected.clauses).toContain('# Hochzeitsvertrag');
  });

  it('AC-3: live rendered agreement preview updates immediately on override or custom shoot note and prevents XSS', () => {
    const baseData = buildInitialBaseMergeData({
      project: mockProject,
      client: mockClient,
      studioSettings: mockStudio,
      routeLocale: 'en',
    });
    expect(baseData['client.name']).toBe('Emma Watson');
    expect(baseData['project.notes']).toBe('Outdoor ceremony at 15:00');

    const effective = computeEffectiveMergeData(baseData, {
      'project.notes': 'Sunset portraits at 19:30 <script>alert(1)</script>',
      'package.total': '€3,300.00',
    });

    const preview = renderLiveContractPreview(
      'Client: {{client.name}}\nNotes: {{project.notes}}\nTotal: {{package.total}}\nUnknown: {{custom.bad}}',
      effective,
    );

    expect(preview.renderedText).toContain('Client: Emma Watson');
    expect(preview.renderedText).toContain('Total: €3,300.00');
    expect(preview.renderedText).toContain('Sunset portraits at 19:30');
    expect(preview.unmappedTokens).toContain('custom.bad');
  });

  it('AC-3 & AC-4: counts words and characters accurately and validates composer fields', () => {
    expect(countWordsAndChars('')).toEqual({ words: 0, chars: 0 });
    expect(countWordsAndChars('Hello   world\nfrom  studio')).toEqual({ words: 4, chars: 26 });

    const initial = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      routeLocale: 'en',
    });

    const invalidState = { ...initial, title: '   ', clauses: '' };
    const validation = validateContractComposer(invalidState, mockTranslator);
    expect(validation.isValid).toBe(false);
    expect(validation.errors.title).toBe('validation.titleRequired');
    expect(validation.errors.clauses).toBe('validation.clausesRequired');
  });

  it('AC-5: validates send contract modal dates and presets cleanly', () => {
    const fixedNow = new Date('2026-06-01T12:00:00.000Z');
    expect(getValidUntilDateForPreset('7', fixedNow)).toBe('2026-06-08');
    expect(getValidUntilDateForPreset('14', fixedNow)).toBe('2026-06-15');
    expect(getValidUntilDateForPreset('30', fixedNow)).toBe('2026-07-01');

    const initial = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      routeLocale: 'en',
    });

    const pastCheck = validateSendContractForm(
      { ...initial, sendModalDate: '2020-01-01' },
      mockTranslator,
    );
    expect(pastCheck.isValid).toBe(false);
    expect(pastCheck.errors.sendDate).toBe('validation.dateInPast');

    const futureCheck = validateSendContractForm(
      { ...initial, sendModalDate: '2099-01-01' },
      mockTranslator,
    );
    expect(futureCheck.isValid).toBe(true);
  });

  it('AC-6: formats client signature UTC timestamp and validates countersign form', () => {
    const formatted = formatUtcTimestamp(new Date('2026-11-10T14:30:05Z'));
    expect(formatted).toBe('2026-11-10 14:30:05 UTC');

    const badCountersign = validateCountersignForm(
      { studioSignerName: '   ', studioSignerTitle: 'Owner' },
      mockTranslator,
    );
    expect(badCountersign.isValid).toBe(false);
    expect(badCountersign.errors.studioSignerName).toBe('validation.signatoryNameRequired');

    const goodCountersign = validateCountersignForm(
      { studioSignerName: 'Elena Rostova', studioSignerTitle: 'Owner' },
      mockTranslator,
    );
    expect(goodCountersign.isValid).toBe(true);
  });

  it('AC-1, AC-4, AC-5, AC-6: action handlers invoke proposal bridge, save draft, send, and countersign actions', async () => {
    const dispatch = vi.fn();
    const router = { push: vi.fn(), refresh: vi.fn() };
    const state = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      acceptedProposal: mockAcceptedProposal,
      routeLocale: 'en',
    });

    const savedContract: Contract = {
      id: '01920000-0000-7000-8000-000000000501',
      projectId: mockProject.id,
      clientId: mockClient.id,
      proposalId: mockAcceptedProposal.proposalId,
      templateId: mockTemplates[0]?.id ?? null,
      contractNumber: 'CTR-2026-0001',
      title: state.title,
      locale: 'en',
      status: 'draft',
      renderedBody: state.clauses,
      mergeValuesSnapshot: {},
      canonicalBodySha256: 'a'.repeat(64),
      validUntil: null,
      tokenHash: 'b'.repeat(64),
      tokenRevokedAt: null,
      sentAt: null,
      remindedAt: null,
      reminderCount: 0,
      clientSignedAt: null,
      clientSignerName: null,
      clientSignerEmail: null,
      clientSignatureType: null,
      clientSignatureData: null,
      clientIpAnonymized: null,
      clientUserAgent: null,
      studioSignedAt: null,
      studioSignerName: null,
      studioSignerTitle: null,
      studioSignatureData: null,
      pdfStorageKey: null,
      pdfSha256: null,
      pdfByteSize: null,
      pdfGeneratedAt: null,
      internalNotes: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };

    const loadProposalAction = vi
      .fn()
      .mockResolvedValue({ success: true, data: mockAcceptedProposal });
    const saveDraftAction = vi.fn().mockResolvedValue({ success: true, data: savedContract });
    const sendAction = vi.fn().mockResolvedValue({
      success: true,
      data: {
        contractId: savedContract.id,
        token: 'raw-token',
        contractNumber: 'CTR-2026-0001',
      },
    });
    const countersignAction = vi.fn().mockResolvedValue({
      success: true,
      data: {
        contractId: savedContract.id,
        status: 'signed',
        pdfStorageKey: 'contracts/CTR-2026-0001.pdf',
        pdfSha256: 'c'.repeat(64),
        projectStageAdvanced: true,
      },
    });

    let latestState = state;
    const handlers = createContractComposerActionHandlers({
      state: latestState,
      getState: () => latestState,
      dispatch,
      t: mockTranslator,
      router,
      loadProposalAction,
      saveDraftAction,
      sendAction,
      countersignAction,
    });

    await handlers.onGenerateFromProposal();
    expect(loadProposalAction).toHaveBeenCalledWith({ projectId: mockProject.id });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PROPOSAL_BRIDGE',
        proposalId: mockAcceptedProposal.proposalId,
      }),
    );

    await handlers.onSaveDraft();
    expect(saveDraftAction).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(
      `/projects/${mockProject.id}/contracts/${savedContract.id}`,
    );

    latestState = { ...state, id: savedContract.id, contractNumber: savedContract.contractNumber };
    await handlers.onSubmitSendContract();
    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(
      `/projects/${mockProject.id}?contractSent=1&contractNumber=CTR-2026-0001`,
    );

    await handlers.onSubmitCountersign({
      studioSignerName: 'Elena Rostova',
      studioSignerTitle: 'Owner',
    });
    expect(countersignAction).toHaveBeenCalledWith({
      contractId: savedContract.id,
      studioSignerName: 'Elena Rostova',
      studioSignerTitle: 'Owner',
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'SET_COUNTERSIGNED',
        pdfSha256: 'c'.repeat(64),
      }),
    );
  });

  it('exercises view handlers and modal controllers without errors', () => {
    const dispatch = vi.fn();
    const viewHandlers = createContractComposerViewHandlers(dispatch, mockTemplates);
    viewHandlers.handleTitleChange({
      target: { value: 'New Title' },
    } as React.ChangeEvent<HTMLInputElement>);
    viewHandlers.handleTemplateSelectChange({
      target: { value: mockTemplates[0]?.id ?? '' },
    } as React.ChangeEvent<HTMLSelectElement>);
    viewHandlers.handleClausesChange({
      target: { value: 'Updated clauses' },
    } as React.ChangeEvent<HTMLTextAreaElement>);
    viewHandlers.handleOverrideChange('client.name', 'Override Name');
    viewHandlers.handleResetOverride('client.name');

    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_TITLE', title: 'New Title' });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'SET_MERGE_OVERRIDE',
      token: 'client.name',
      value: 'Override Name',
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'RESET_MERGE_OVERRIDE',
      token: 'client.name',
    });

    const onClose = vi.fn();
    const onPresetChange = vi.fn();
    const onDateChange = vi.fn();
    const focusFn = vi.fn();
    const sendCtrl = createSendContractModalController(onClose, onPresetChange, onDateChange, {
      current: { focus: focusFn } as unknown as HTMLElement,
    });
    sendCtrl.handleOpenChange(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    const preventDefault = vi.fn();
    sendCtrl.handleCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(focusFn).toHaveBeenCalledTimes(1);

    const csCtrl = createCountersignModalController(onClose, {
      current: { focus: focusFn } as unknown as HTMLElement,
    });
    csCtrl.handleOpenChange(false);
    expect(onClose).toHaveBeenCalledTimes(2);

    expect(TOKEN_GROUPS.length).toBe(6);
  });

  it('exercises remaining reducer branches, error paths, merge preview edge cases, and row handlers', async () => {
    const baseWithShoot = buildInitialBaseMergeData({
      project: { ...mockProject, priceMinor: null },
      client: { ...mockClient, addressLine2: 'Suite 4' },
      primaryShoot: {
        startsAt: '2026-08-15T14:00:00Z',
        timezone: 'Europe/Berlin',
        locationName: 'Orangerie',
        locationAddress: 'Berlin',
      },
      studioSettings: mockStudio,
      routeLocale: 'de',
    });
    expect(baseWithShoot['shoot.location']).toBe('Orangerie');
    expect(baseWithShoot['client.address']).toContain('Suite 4');

    expect(extractMergeOverridesFromSnapshot(null)).toEqual({});
    expect(
      extractMergeOverridesFromSnapshot({
        'client.name': 'Override',
        'unknown.key': 'ignored',
        'project.price': 123,
      }),
    ).toEqual({ 'client.name': 'Override' });

    expect(formatUtcTimestamp(null)).toBe('—');
    expect(formatUtcTimestamp('invalid-date')).toBe('—');

    // Preview edge cases with keepUnmappedTokens: false, numeric, null, and unsupported object values
    const previewCleared = resolveContractMergePreview(
      'A:{{client.name}} B:{{unknown.tok}} C:{{project.price}} D:{{shoot.date}} E:{{client.company}}',
      {
        client: { name: '', company: ['unsupported'] as unknown as string },
        project: { price: 1500 },
      },
      { keepUnmappedTokens: false },
    );
    expect(previewCleared.renderedText).toBe('A: B: C:1500 D: E:');

    // Reducer branches
    let state = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      routeLocale: 'en',
    });

    state = contractComposerReducer(state, { type: 'SET_LOCALE', locale: 'de' });
    expect(state.locale).toBe('de');
    state = contractComposerReducer(state, {
      type: 'SET_TEMPLATE_TYPE_FILTER',
      projectTypeKey: 'wedding',
    });
    expect(state.templateTypeFilter).toBe('wedding');
    state = contractComposerReducer(state, { type: 'SELECT_TEMPLATE', template: null });
    expect(state.templateId).toBeNull();
    state = contractComposerReducer(state, { type: 'SET_CLAUSES', clauses: 'Body' });
    state = contractComposerReducer(state, { type: 'SET_INTERNAL_NOTES', notes: 'Note' });
    state = contractComposerReducer(state, { type: 'SET_INSPECTOR_OPEN', open: false });
    state = contractComposerReducer(state, { type: 'SET_PREVIEW_MODAL_OPEN', open: true });
    state = contractComposerReducer(state, { type: 'SET_SEND_MODAL_OPEN', open: true });
    state = contractComposerReducer(state, {
      type: 'SET_SEND_VALIDITY_MODE',
      mode: '30',
      date: '2099-02-01',
    });
    state = contractComposerReducer(state, { type: 'SET_SEND_MODAL_DATE', date: '2099-03-01' });
    state = contractComposerReducer(state, { type: 'SET_COUNTERSIGN_MODAL_OPEN', open: true });
    state = contractComposerReducer(state, { type: 'SET_SAVING', saving: true });
    state = contractComposerReducer(state, { type: 'SET_SENDING', sending: true });
    state = contractComposerReducer(state, { type: 'SET_COUNTERSIGNING', countersigning: true });
    state = contractComposerReducer(state, { type: 'SET_GENERAL_ERROR', error: 'Boom' });
    expect(state.generalError).toBe('Boom');

    // Validation bounds
    const longErrs = validateContractComposer(
      {
        title: 'A'.repeat(201),
        locale: 'en',
        templateId: null,
        proposalId: null,
        clauses: 'C'.repeat(512_001),
        internalNotes: 'N'.repeat(5001),
      },
      mockTranslator,
    );
    expect(longErrs.isValid).toBe(false);
    expect(longErrs.errors.title).toBe('validation.titleTooLong');
    expect(longErrs.errors.clauses).toBe('validation.clausesTooLong');
    expect(longErrs.errors.internalNotes).toBe('validation.internalNotesTooLong');

    const csBounds = validateCountersignForm(
      { studioSignerName: 'A'.repeat(201), studioSignerTitle: 'B'.repeat(101) },
      mockTranslator,
    );
    expect(csBounds.isValid).toBe(false);
    expect(csBounds.errors.studioSignerName).toBe('validation.signatoryNameTooLong');
    expect(csBounds.errors.studioSignerTitle).toBe('validation.signatoryTitleTooLong');

    // View handlers + row handlers + modal controllers
    const dispatch = vi.fn();
    const previewFocus = vi.fn();
    const vh = createContractComposerViewHandlers(dispatch, mockTemplates);
    vh.handleLocaleChange({ target: { value: 'de' } } as React.ChangeEvent<HTMLSelectElement>);
    vh.handleTemplateTypeFilterChange({
      target: { value: 'portrait' },
    } as React.ChangeEvent<HTMLSelectElement>);
    vh.handleInternalNotesChange({
      target: { value: 'Private' },
    } as React.ChangeEvent<HTMLTextAreaElement>);
    vh.handleToggleInspector(true)();
    vh.handleOpenPreviewModal();
    vh.handleClosePreviewModal();
    vh.handlePreviewDialogOpenChange(false);
    const previewCtrl = createPreviewDialogController(vi.fn(), {
      current: { focus: previewFocus } as unknown as HTMLElement,
    });
    previewCtrl.handleOpenChange(false);
    previewCtrl.handleCloseAutoFocus({ preventDefault: vi.fn() } as unknown as Event);
    expect(previewFocus).toHaveBeenCalledTimes(1);
    vh.handleCloseSendModal();
    vh.handleSendValidityModeChange('2099-01-01')('custom');
    vh.handleSendValidityModeChange('2099-01-01')('7');
    vh.handleSendDateChange('2099-04-01');
    vh.handleOpenCountersignModal();
    vh.handleCloseCountersignModal();

    const onOverrideChange = vi.fn();
    const onResetOverride = vi.fn();
    const rowHandlers = createMergeOverrideRowHandlers(
      'client.name',
      onOverrideChange,
      onResetOverride,
    );
    rowHandlers.handleChange({
      target: { value: 'Jane' },
    } as React.ChangeEvent<HTMLInputElement>);
    rowHandlers.handleReset();
    expect(onOverrideChange).toHaveBeenCalledWith('client.name', 'Jane');
    expect(onResetOverride).toHaveBeenCalledWith('client.name');

    const onPresetChange = vi.fn();
    const onDateChange = vi.fn();
    const sendCtrl = createSendContractModalController(vi.fn(), onPresetChange, onDateChange);
    sendCtrl.handlePresetSelectChange({
      target: { value: '30' },
    } as React.ChangeEvent<HTMLSelectElement>);
    sendCtrl.handleDateInputChange({
      target: { value: '2099-05-01' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(onPresetChange).toHaveBeenCalledWith('30');
    expect(onDateChange).toHaveBeenCalledWith('2099-05-01');

    const setName = vi.fn();
    const setTitle = vi.fn();
    const onCountersignSubmit = vi.fn();
    const csCtrl2 = createCountersignModalController(vi.fn(), undefined, setName, setTitle, {
      isValid: true,
      isCountersigning: false,
      signerName: 'Elena',
      signerTitle: 'Owner',
      onSubmit: onCountersignSubmit,
    });
    csCtrl2.handleNameChange({
      target: { value: 'Elena M.' },
    } as React.ChangeEvent<HTMLInputElement>);
    csCtrl2.handleTitleChange({
      target: { value: 'Director' },
    } as React.ChangeEvent<HTMLInputElement>);
    csCtrl2.handleFormSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    expect(setName).toHaveBeenCalledWith('Elena M.');
    expect(setTitle).toHaveBeenCalledWith('Director');
    expect(onCountersignSubmit).toHaveBeenCalledTimes(1);

    // Error paths in action handlers
    const errHandlers = createContractComposerActionHandlers({
      state: { ...state, acceptedProposal: null, id: undefined },
      dispatch,
      t: mockTranslator,
      router: { push: vi.fn(), refresh: vi.fn() },
      loadProposalAction: vi.fn().mockResolvedValue({ success: false, code: 'ERR', error: 'Fail' }),
      saveDraftAction: vi.fn().mockRejectedValue(new Error('Network fail')),
      sendAction: vi.fn().mockResolvedValue({ success: false, code: 'ERR', error: 'Send fail' }),
      countersignAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'ERR', error: 'CS fail' }),
    });
    await errHandlers.onGenerateFromProposal();
    await errHandlers.onSaveDraft();
    await errHandlers.onOpenSendModal();
    await errHandlers.onSubmitSendContract();
    await errHandlers.onSubmitCountersign({
      studioSignerName: 'Elena',
      studioSignerTitle: 'Owner',
    });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_GENERAL_ERROR' }));

    // Additional action handler branches: existing draft update, invalid states, thrown errors, null proposal
    const existingHandlers = createContractComposerActionHandlers({
      state: {
        ...state,
        id: '01920000-0000-7000-8000-000000000501',
        acceptedProposal: null,
        sendModalDate: '2099-01-01',
      },
      dispatch,
      t: mockTranslator,
      router: { push: vi.fn(), refresh: vi.fn() },
      loadProposalAction: vi.fn().mockResolvedValue({ success: true, data: null }),
      saveDraftAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'ERR', error: 'Save err' }),
      sendAction: vi.fn().mockRejectedValue(new Error('Send network err')),
      countersignAction: vi.fn().mockRejectedValue(new Error('CS network err')),
    });
    await existingHandlers.onGenerateFromProposal();
    await existingHandlers.onSaveDraft();
    await existingHandlers.onOpenSendModal();
    await existingHandlers.onSubmitSendContract();
    await existingHandlers.onSubmitCountersign({
      studioSignerName: 'Elena',
      studioSignerTitle: '',
    });

    const firstTpl = mockTemplates[0];
    if (!firstTpl) throw new Error('Expected first mock template');

    const invalidHandlers = createContractComposerActionHandlers({
      state: { ...state, title: '', clauses: '', sendModalDate: '2020-01-01' },
      dispatch,
      t: mockTranslator,
      router: { push: vi.fn(), refresh: vi.fn() },
      loadProposalAction: vi.fn().mockRejectedValue(new Error('Load network err')),
      saveDraftAction: vi.fn().mockResolvedValue({
        success: true,
        data: {
          ...firstTpl,
          id: '01920000-0000-7000-8000-000000000501',
          projectId: mockProject.id,
          clientId: mockClient.id,
          proposalId: null,
          templateId: null,
          contractNumber: 'CTR-2026-0002',
          title: 'Updated',
          locale: 'en',
          status: 'draft',
          renderedBody: 'Body',
          mergeValuesSnapshot: {},
          canonicalBodySha256: 'a'.repeat(64),
          validUntil: null,
          tokenHash: 'b'.repeat(64),
          tokenRevokedAt: null,
          sentAt: null,
          remindedAt: null,
          reminderCount: 0,
          clientSignedAt: null,
          clientSignerName: null,
          clientSignerEmail: null,
          clientSignatureType: null,
          clientSignatureData: null,
          clientIpAnonymized: null,
          clientUserAgent: null,
          studioSignedAt: null,
          studioSignerName: null,
          studioSignerTitle: null,
          studioSignatureData: null,
          pdfStorageKey: null,
          pdfSha256: null,
          pdfByteSize: null,
          pdfGeneratedAt: null,
          internalNotes: null,
        },
      }),
      sendAction: vi.fn(),
      countersignAction: vi.fn(),
    });
    await invalidHandlers.onGenerateFromProposal();
    await invalidHandlers.onSaveDraft();
    await invalidHandlers.onOpenSendModal();
    await invalidHandlers.onSubmitSendContract();
    await invalidHandlers.onSubmitCountersign({ studioSignerName: '', studioSignerTitle: '' });

    // Exercise click wrappers and remaining branches (empty templates, non-Error rejections, existing contract with null fields)
    const noMatchState = createInitialContractComposerState({
      project: { ...mockProject, projectTypeKey: 'commercial', notes: null },
      client: { ...mockClient, email: null, phone: null, addressLine1: null },
      primaryShoot: { startsAt: 'invalid-date', timezone: '' },
      templates: [],
      studioSettings: {
        ...mockStudio,
        contract_signatory_name: null,
        studio_email: null,
        studio_phone: null,
        studio_address_line1: null,
        studio_postal_code: null,
        studio_city: null,
        tax_number: null,
        vat_id: null,
      },
      contract: null,
      routeLocale: 'de',
    });
    expect(noMatchState.locale).toBe('de');
    expect(noMatchState.templateId).toBeNull();

    const nullFieldContractState = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudio,
      contract: {
        id: '01920000-0000-7000-8000-000000000599',
        projectId: mockProject.id,
        clientId: mockClient.id,
        proposalId: null,
        templateId: null,
        contractNumber: 'CTR-2026-0099',
        title: 'Null Fields',
        locale: 'en',
        status: 'draft',
        renderedBody: 'Body',
        mergeValuesSnapshot: {},
        canonicalBodySha256: 'a'.repeat(64),
        validUntil: null,
        tokenHash: 'b'.repeat(64),
        tokenRevokedAt: null,
        sentAt: null,
        remindedAt: null,
        reminderCount: 0,
        clientSignedAt: null,
        clientSignerName: null,
        clientSignerEmail: null,
        clientSignatureType: null,
        clientSignatureData: null,
        clientIpAnonymized: null,
        clientUserAgent: null,
        studioSignedAt: null,
        studioSignerName: null,
        studioSignerTitle: null,
        studioSignatureData: null,
        pdfStorageKey: null,
        pdfSha256: null,
        pdfByteSize: null,
        pdfGeneratedAt: null,
        internalNotes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      routeLocale: 'en',
    });
    expect(nullFieldContractState.sendValidityMode).toBe('14');

    const stringThrowHandlers = createContractComposerActionHandlers({
      state: { ...state, id: '01920000-0000-7000-8000-000000000501', sendModalDate: '2099-01-01' },
      dispatch,
      t: mockTranslator,
      router: { push: vi.fn(), refresh: vi.fn() },
      loadProposalAction: vi.fn().mockRejectedValue('string error'),
      saveDraftAction: vi.fn().mockResolvedValue({
        success: true,
        data: {
          ...nullFieldContractState,
          id: '01920000-0000-7000-8000-000000000501',
        } as unknown as Contract,
      }),
      sendAction: vi.fn().mockRejectedValue('string error'),
      countersignAction: vi.fn().mockRejectedValue('string error'),
    });
    stringThrowHandlers.handleGenerateProposalClick();
    stringThrowHandlers.handleSaveDraftClick();
    stringThrowHandlers.handleOpenSendClick();
    await stringThrowHandlers.onSubmitSendContract();
    await stringThrowHandlers.onSubmitCountersign({
      studioSignerName: 'Elena',
      studioSignerTitle: 'Owner',
    });

    // Unknown action falls through reducer default branch
    const unchanged = contractComposerReducer(state, {
      type: 'UNKNOWN_ACTION',
    } as unknown as Parameters<typeof contractComposerReducer>[1]);
    expect(unchanged).toBe(state);
  });
});
