import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QuestionnaireFormSchema } from '@/lib/questionnaires/schema';
import {
  resolveViewerAnswers,
  projectQuestionnaireAnswers,
  getReminderCooldownState,
  getViewerActionVisibility,
  formatFileByteSize,
  getQuestionnaireStatusBadgeClass,
  createQuestionnaireViewerController,
  type QuestionnaireOwnerView,
  type QuestionnaireFileSummary,
  type QuestionnaireResponseSummary,
} from '@/components/questionnaires/questionnaire-viewer-helpers';

const SAMPLE_SCHEMA: QuestionnaireFormSchema = {
  version: 1,
  fields: [
    {
      id: 'sec_basics',
      type: 'section',
      title_en: 'Event Overview',
      title_de: 'Überblick über das Event',
      description_en: 'Core details for the shoot day.',
      description_de: 'Wichtige Eckdaten für den Shooting-Tag.',
    },
    {
      id: 'couple_names',
      type: 'short_text',
      label_en: 'Couple Names',
      label_de: 'Namen des Paares',
      required: true,
      maxLength: 200,
    },
    {
      id: 'special_notes',
      type: 'long_text',
      label_en: 'Logistics & Accessibility Notes',
      label_de: 'Hinweise zu Ablauf & Barrierefreiheit',
      required: false,
      maxLength: 2000,
    },
    {
      id: 'ceremony_style',
      type: 'single_choice',
      label_en: 'Ceremony Style',
      label_de: 'Art der Trauung',
      required: true,
      allowOther: true,
      options: [
        { value: 'outdoor', label_en: 'Outdoor Garden', label_de: 'Freie Trauung im Garten' },
        { value: 'civil', label_en: 'Civil Registry', label_de: 'Standesamt' },
      ],
    },
    {
      id: 'coverage_parts',
      type: 'multi_choice',
      label_en: 'Coverage Priorities',
      label_de: 'Schwerpunkte der Begleitung',
      required: false,
      allowOther: true,
      options: [
        { value: 'prep', label_en: 'Getting Ready', label_de: 'Vorbereitungen' },
        { value: 'reception', label_en: 'Evening Reception', label_de: 'Abendfeier' },
      ],
    },
    {
      id: 'rehearsal_date',
      type: 'date',
      label_en: 'Rehearsal Date',
      label_de: 'Datum der Probe',
      required: false,
    },
    {
      id: 'sunset_time',
      type: 'time',
      label_en: 'Golden Hour Portrait Time',
      label_de: 'Uhrzeit für Sunset-Portraits',
      required: false,
    },
    {
      id: 'day_timeline',
      type: 'repeatable_group',
      presetKind: 'timeline',
      label_en: 'Run of Show',
      label_de: 'Tagesablauf',
      required: true,
      minItems: 1,
      maxItems: 30,
      subFields: [
        {
          id: 'time',
          type: 'time',
          label_en: 'Start time',
          label_de: 'Uhrzeit',
          required: true,
        },
        {
          id: 'title',
          type: 'short_text',
          label_en: 'Milestone',
          label_de: 'Programmpunkt',
          required: true,
          maxLength: 200,
        },
        {
          id: 'priority',
          type: 'single_choice',
          label_en: 'Priority',
          label_de: 'Priorität',
          required: false,
          allowOther: false,
          options: [
            { value: 'must', label_en: 'Must-have', label_de: 'Unbedingt' },
            { value: 'optional', label_en: 'Optional', label_de: 'Optional' },
          ],
        },
      ],
    },
    {
      id: 'floorplan_files',
      type: 'file_upload',
      label_en: 'Venue Floorplans',
      label_de: 'Raumpläne',
      required: false,
      allowedMimeTypes: ['application/pdf', 'image/jpeg'],
      maxFiles: 3,
      maxFileSizeMb: 10,
    },
  ],
};

const SAMPLE_FILES: QuestionnaireFileSummary[] = [
  {
    id: '01920000-0000-7000-8000-000000000901',
    fieldId: 'floorplan_files',
    originalFilename: 'garden-floorplan.pdf',
    mimeType: 'application/pdf',
    byteSize: 245760,
    exifStripped: false,
    createdAt: new Date('2026-05-01T10:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000902',
    fieldId: 'floorplan_files',
    originalFilename: 'seating-chart.jpg',
    mimeType: 'image/jpeg',
    byteSize: 1572864,
    exifStripped: true,
    createdAt: new Date('2026-05-01T10:05:00Z'),
  },
];

function makeBaseQuestionnaire(
  overrides: Partial<QuestionnaireOwnerView> = {},
): QuestionnaireOwnerView {
  return {
    id: '01920000-0000-7000-8000-000000000801',
    projectId: '01920000-0000-7000-8000-000000000101',
    clientId: '01920000-0000-7000-8000-000000000201',
    templateId: '01920000-0000-7000-8000-000000000401',
    templateVersion: 1,
    title: 'Emma & Liam Wedding — Day-Of Timeline',
    description: 'Please fill out your schedule.',
    locale: 'en',
    status: 'completed',
    schemaSnapshot: SAMPLE_SCHEMA,
    schemaSha256: 'a'.repeat(64),
    dueAt: new Date('2026-06-15T12:00:00Z'),
    validUntil: new Date('2026-07-01T23:59:59Z'),
    tokenRevokedAt: null,
    hasActiveToken: true,
    sentAt: new Date('2026-05-01T09:00:00Z'),
    remindedAt: null,
    startedAt: new Date('2026-05-02T11:00:00Z'),
    submittedAt: new Date('2026-05-03T14:30:00Z'),
    reopenedAt: null,
    timelineSyncedAt: null,
    reminderCount: 0,
    internalNotes: 'Studio note: bring 35mm prime',
    createdAt: new Date('2026-05-01T08:00:00Z'),
    updatedAt: new Date('2026-05-03T14:30:00Z'),
    ...overrides,
  };
}

describe('questionnaire-viewer-helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('AC-3: projects all 9 field types with localized EN and DE labels and secure download links', () => {
    const answers: Record<string, unknown> = {
      couple_names: 'Emma & Liam',
      special_notes: 'Aunt Clara uses a wheelchair.',
      ceremony_style: { selected: '__other__', otherText: 'Lakeside Pavilion' },
      coverage_parts: { selected: ['prep', 'reception'], otherText: 'Sparkler exit' },
      rehearsal_date: '2026-06-14',
      sunset_time: '19:45',
      day_timeline: [
        { time: '14:00', title: 'Ceremony Begins', priority: 'must' },
        { time: '17:30', title: 'Cocktail Hour', priority: 'optional' },
      ],
      floorplan_files: [
        '01920000-0000-7000-8000-000000000901',
        '01920000-0000-7000-8000-000000000902',
      ],
    };

    const projectedEn = projectQuestionnaireAnswers(
      SAMPLE_SCHEMA,
      answers,
      SAMPLE_FILES,
      '01920000-0000-7000-8000-000000000801',
      'en',
    );

    expect(projectedEn).toHaveLength(1);
    const section = projectedEn[0];
    expect(section?.title).toBe('Event Overview');
    expect(section?.description).toBe('Core details for the shoot day.');
    expect(section?.items).toHaveLength(8);

    const byId = new Map(section?.items.map((item) => [item.id, item]));
    expect(byId.get('couple_names')?.displayValue).toBe('Emma & Liam');
    expect(byId.get('special_notes')?.displayValue).toBe('Aunt Clara uses a wheelchair.');
    expect(byId.get('ceremony_style')?.displayValue).toBe('Lakeside Pavilion');
    expect(byId.get('coverage_parts')?.choiceLabels).toEqual([
      'Getting Ready',
      'Evening Reception',
      'Sparkler exit',
    ]);
    expect(byId.get('rehearsal_date')?.displayValue).toContain('2026');
    expect(byId.get('sunset_time')?.displayValue).toBe('19:45');

    const timelineItem = byId.get('day_timeline');
    expect(timelineItem?.type).toBe('repeatable_group');
    expect(timelineItem?.tableColumns.map((c) => c.label)).toEqual([
      'Start time',
      'Milestone',
      'Priority',
    ]);
    expect(timelineItem?.tableRows).toEqual([
      ['14:00', 'Ceremony Begins', 'Must-have'],
      ['17:30', 'Cocktail Hour', 'Optional'],
    ]);

    const fileItem = byId.get('floorplan_files');
    expect(fileItem?.type).toBe('file_upload');
    expect(fileItem?.files).toHaveLength(2);
    expect(fileItem?.files[0]).toMatchObject({
      id: '01920000-0000-7000-8000-000000000901',
      originalFilename: 'garden-floorplan.pdf',
      downloadUrl:
        '/api/questionnaires/01920000-0000-7000-8000-000000000801/files/01920000-0000-7000-8000-000000000901',
      exifStripped: false,
    });
    expect(fileItem?.files[1]?.exifStripped).toBe(true);

    const projectedDe = projectQuestionnaireAnswers(
      SAMPLE_SCHEMA,
      answers,
      SAMPLE_FILES,
      '01920000-0000-7000-8000-000000000801',
      'de',
    );
    expect(projectedDe[0]?.title).toBe('Überblick über das Event');
    const deTimeline = projectedDe[0]?.items.find((i) => i.id === 'day_timeline');
    expect(deTimeline?.tableColumns.map((c) => c.label)).toEqual([
      'Uhrzeit',
      'Programmpunkt',
      'Priorität',
    ]);
    expect(deTimeline?.tableRows[0]?.[2]).toBe('Unbedingt');
  });

  it('AC-3: handles leading fields without sections, single_choice option labels, and ignores prototype pollution keys', () => {
    const schemaNoSection: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'style',
          type: 'single_choice',
          label_en: 'Style',
          label_de: 'Stil',
          required: false,
          allowOther: false,
          options: [{ value: 'candid', label_en: 'Candid', label_de: 'Dokumentarisch' }],
        },
        {
          id: 'extra_notes',
          type: 'short_text',
          label_en: 'Extra',
          label_de: 'Extras',
          required: false,
          maxLength: 100,
        },
      ],
    };

    const pollutedAnswers = JSON.parse(
      '{"style":{"selected":"candid"},"__proto__":{"polluted":"yes"},"constructor":"bad"}',
    ) as Record<string, unknown>;

    const sections = projectQuestionnaireAnswers(
      schemaNoSection,
      pollutedAnswers,
      [],
      '01920000-0000-7000-8000-000000000801',
      'en',
    );
    expect(sections).toHaveLength(1);
    expect(sections[0]?.items[0]?.displayValue).toBe('Candid');
    expect(sections[0]?.items[1]?.displayValue).toBeNull();
  });

  it('AC-3 & AC-4: resolves submitted vs draft answers cleanly when completed or reopened', () => {
    const resp: QuestionnaireResponseSummary = {
      id: 'resp-1',
      draftAnswers: { couple_names: 'Emma & Liam (Edited)' },
      draftRevision: 3,
      draftSavedAt: new Date('2026-05-04T10:00:00Z'),
      submittedAnswers: { couple_names: 'Emma & Liam' },
      submissionCount: 1,
    };

    const completed = resolveViewerAnswers('completed', resp);
    expect(completed.source).toBe('submitted');
    expect(completed.hasPreviousSubmission).toBe(true);
    expect(completed.answers).toEqual({ couple_names: 'Emma & Liam' });

    const reopened = resolveViewerAnswers('in_progress', resp);
    expect(reopened.source).toBe('draft');
    expect(reopened.hasPreviousSubmission).toBe(true);
    expect(reopened.answers).toEqual({ couple_names: 'Emma & Liam (Edited)' });

    const empty = resolveViewerAnswers('sent', null);
    expect(empty.source).toBe('empty');
    expect(empty.hasPreviousSubmission).toBe(false);
    expect(empty.answers).toEqual({});

    const reopenedNoNewDraft = resolveViewerAnswers('in_progress', {
      ...resp,
      draftAnswers: {},
    });
    expect(reopenedNoNewDraft.source).toBe('submitted');
    expect(reopenedNoNewDraft.answers).toEqual({ couple_names: 'Emma & Liam' });
  });

  it('AC-4: enforces 24h reminder cooldown and computes status-based action visibility', () => {
    const now = new Date('2026-05-10T12:00:00Z');

    expect(getReminderCooldownState(null, now)).toMatchObject({
      allowed: true,
      remainingMs: 0,
      remainingHours: 0,
    });

    const recentReminder = new Date('2026-05-10T06:00:00Z'); // 6h ago -> 18h remaining
    const blocked = getReminderCooldownState(recentReminder, now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remainingHours).toBe(18);

    const oldReminder = new Date('2026-05-09T11:59:59Z'); // > 24h ago
    expect(getReminderCooldownState(oldReminder, now).allowed).toBe(true);

    const activeSent = getViewerActionVisibility(
      makeBaseQuestionnaire({
        status: 'sent',
        hasActiveToken: true,
        validUntil: new Date('2026-06-01T00:00:00Z'),
      }),
      now,
    );
    expect(activeSent).toMatchObject({
      isExpired: false,
      canCopyLink: true,
      canSendReminder: true,
      canRevokeLink: true,
      canReopen: false,
      canArchive: true,
      canExport: true,
    });

    const completed = getViewerActionVisibility(
      makeBaseQuestionnaire({ status: 'completed' }),
      now,
    );
    expect(completed).toMatchObject({
      canCopyLink: false,
      canSendReminder: false,
      canRevokeLink: false,
      canReopen: true,
      canArchive: true,
      canExport: true,
    });

    const archived = getViewerActionVisibility(
      makeBaseQuestionnaire({ status: 'archived', hasActiveToken: false }),
      now,
    );
    expect(archived).toMatchObject({
      canCopyLink: false,
      canSendReminder: false,
      canRevokeLink: false,
      canReopen: false,
      canArchive: false,
      canExport: true,
    });

    const expired = getViewerActionVisibility(
      makeBaseQuestionnaire({
        status: 'sent',
        validUntil: new Date('2026-05-09T00:00:00Z'),
      }),
      now,
    );
    expect(expired.isExpired).toBe(true);
    expect(expired.canCopyLink).toBe(false);
    expect(expired.canSendReminder).toBe(false);
  });

  it('AC-3 & AC-4: formats file sizes, status badges, and executes viewer controller actions', async () => {
    expect(formatFileByteSize(512)).toBe('512 B');
    expect(formatFileByteSize(245760)).toBe('240.0 KB');
    expect(formatFileByteSize(1572864)).toBe('1.5 MB');
    expect(getQuestionnaireStatusBadgeClass('completed')).toContain('emerald');
    expect(getQuestionnaireStatusBadgeClass('archived')).toContain('neutral');

    let qState = makeBaseQuestionnaire({ status: 'completed' });
    const setQuestionnaire = vi.fn((updater: React.SetStateAction<QuestionnaireOwnerView>) => {
      qState = typeof updater === 'function' ? updater(qState) : updater;
    });
    const setShareUrl = vi.fn();
    const setCopiedLink = vi.fn();
    const setActionError = vi.fn();
    const setActionSuccess = vi.fn();
    const setBusyAction = vi.fn();
    const setReopenOpen = vi.fn();
    const setRevokeOpen = vi.fn();
    const setArchiveOpen = vi.fn();
    const router = { refresh: vi.fn(), push: vi.fn() };
    const focusSpy = vi.fn();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { querySelector: () => ({ focus: focusSpy }) },
    });

    const controller = createQuestionnaireViewerController({
      questionnaire: qState,
      setQuestionnaire,
      setShareUrl,
      setCopiedLink,
      setActionError,
      setActionSuccess,
      setBusyAction,
      setReopenDialogOpen: setReopenOpen,
      setRevokeDialogOpen: setRevokeOpen,
      setArchiveDialogOpen: setArchiveOpen,
      copyShareLinkAction: vi.fn().mockResolvedValue({
        success: true,
        data: { questionnaireId: qState.id, token: 'tok', tokenUrl: '/q/tok' },
      }),
      sendReminderAction: vi.fn().mockResolvedValue({
        success: true,
        data: {
          questionnaireId: qState.id,
          remindedAt: new Date('2026-05-10T12:00:00Z'),
          reminderCount: 1,
        },
      }),
      revokeTokenAction: vi.fn().mockResolvedValue({
        success: true,
        data: { questionnaireId: qState.id, tokenRevokedAt: new Date('2026-05-10T12:00:00Z') },
      }),
      reopenAction: vi.fn().mockResolvedValue({
        success: true,
        data: { ...qState, status: 'in_progress', reopenedAt: new Date('2026-05-10T12:00:00Z') },
      }),
      archiveAction: vi.fn().mockResolvedValue({
        success: true,
        data: { ...qState, status: 'archived', tokenRevokedAt: new Date('2026-05-10T12:00:00Z') },
      }),
      router,
      t: (key) => key,
    });

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    controller.handleCopyLink();
    await flush();
    expect(setShareUrl).toHaveBeenCalledWith('/q/tok');
    expect(setActionSuccess).toHaveBeenCalledWith('actions.linkReady');

    controller.handleSendReminder();
    await flush();
    expect(qState.reminderCount).toBe(1);
    expect(router.refresh).toHaveBeenCalled();

    controller.handleConfirmReopen();
    await flush();
    expect(qState.status).toBe('in_progress');
    expect(setReopenOpen).toHaveBeenCalledWith(false);

    controller.handleConfirmRevoke();
    await flush();
    expect(qState.hasActiveToken).toBe(false);
    expect(setRevokeOpen).toHaveBeenCalledWith(false);

    controller.handleConfirmArchive();
    await flush();
    expect(qState.status).toBe('archived');
    expect(setArchiveOpen).toHaveBeenCalledWith(false);

    const preventDefault = vi.fn();
    controller.handleReopenCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalled();
    expect(focusSpy).toHaveBeenCalledTimes(1);

    controller.handleOpenReopenDialog();
    controller.handleReopenOpenChange(false);
    controller.handleCloseReopenDialog();
    controller.handleOpenRevokeDialog();
    controller.handleRevokeOpenChange(false);
    controller.handleCloseRevokeDialog();
    controller.handleRevokeCloseAutoFocus({ preventDefault } as unknown as Event);
    controller.handleOpenArchiveDialog();
    controller.handleArchiveOpenChange(false);
    controller.handleCloseArchiveDialog();
    controller.handleArchiveCloseAutoFocus({ preventDefault } as unknown as Event);
    expect(focusSpy).toHaveBeenCalledTimes(3);
  });

  it('AC-3 & AC-4: handles viewer controller error responses, edge formatting, and array/string fallbacks', async () => {
    expect(formatFileByteSize(0)).toBe('0 B');

    const emptyResp = resolveViewerAnswers('sent', {
      id: 'r-empty',
      draftAnswers: {},
      draftRevision: 0,
      draftSavedAt: null,
      submittedAnswers: null,
      submissionCount: 0,
    });
    expect(emptyResp.source).toBe('empty');

    const edgeSchema: QuestionnaireFormSchema = {
      version: 1,
      fields: [
        {
          id: 'legacy_single',
          type: 'single_choice',
          label_en: 'Legacy Single',
          label_de: 'Einzelauswahl',
          required: false,
          allowOther: true,
          options: [{ value: 'a', label_en: 'Opt A', label_de: 'Option A' }],
        },
        {
          id: 'legacy_multi',
          type: 'multi_choice',
          label_en: 'Legacy Multi',
          label_de: 'Mehrfachauswahl',
          required: false,
          allowOther: false,
          options: [{ value: 'x', label_en: 'Opt X', label_de: 'Option X' }],
        },
        {
          id: 'bad_date',
          type: 'date',
          label_en: 'Bad Date',
          label_de: 'Datum',
          required: false,
        },
      ],
    };

    const projected = projectQuestionnaireAnswers(
      edgeSchema,
      { legacy_single: 'a', legacy_multi: ['x'], bad_date: 'not-a-date' },
      [],
      '01920000-0000-7000-8000-000000000801',
      'en',
    );
    expect(projected[0]?.items[0]?.displayValue).toBe('Opt A');
    expect(projected[0]?.items[1]?.choiceLabels).toEqual(['Opt X']);
    expect(projected[0]?.items[2]?.displayValue).toBe('not-a-date');

    const setActionError = vi.fn();
    const failController = createQuestionnaireViewerController({
      questionnaire: makeBaseQuestionnaire({ status: 'sent' }),
      setQuestionnaire: vi.fn(),
      setShareUrl: vi.fn(),
      setCopiedLink: vi.fn(),
      setActionError,
      setActionSuccess: vi.fn(),
      setBusyAction: vi.fn(),
      setReopenDialogOpen: vi.fn(),
      setRevokeDialogOpen: vi.fn(),
      setArchiveDialogOpen: vi.fn(),
      copyShareLinkAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'EXPIRED', error: 'Expired' }),
      sendReminderAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'RATE_LIMITED', error: 'Rate limited' }),
      revokeTokenAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'INVALID_TRANSITION', error: 'Invalid' }),
      reopenAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'INTERNAL_ERROR', error: '' }),
      archiveAction: vi
        .fn()
        .mockResolvedValue({ success: false, code: 'FORBIDDEN', error: 'Denied' }),
      router: { refresh: vi.fn(), push: vi.fn() },
      t: (key) => key,
    });

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    failController.handleCopyLink();
    await flush();
    expect(setActionError).toHaveBeenCalledWith('errors.linkExpired');
    failController.handleSendReminder();
    await flush();
    expect(setActionError).toHaveBeenCalledWith('errors.reminderRateLimited');
    failController.handleConfirmRevoke();
    await flush();
    expect(setActionError).toHaveBeenCalledWith('errors.invalidTransition');
    failController.handleConfirmReopen();
    await flush();
    expect(setActionError).toHaveBeenCalledWith('errors.generic');
    failController.handleConfirmArchive();
    await flush();
    expect(setActionError).toHaveBeenCalledWith('Denied');
  });
});
