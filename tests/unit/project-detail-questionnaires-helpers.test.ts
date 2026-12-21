import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
  }),
}));
vi.mock('@/server/questionnaires/actions', () => ({
  getQuestionnaireShareLinkAction: vi.fn(),
  sendQuestionnaireReminderAction: vi.fn(),
  revokeQuestionnaireTokenAction: vi.fn(),
  reopenQuestionnaireAction: vi.fn(),
  previewQuestionnaireTimelineSyncAction: vi.fn(),
  syncQuestionnaireToShootTimelineAction: vi.fn(),
}));

import type { ProjectDetailQuestionnaire } from '@/server/projects/service';
import type { Shoot } from '@/server/db/schema/projects';
import type { PreviewQuestionnaireTimelineSyncResult } from '@/server/questionnaires/timeline-sync';
import {
  getQuestionnaireShareLinkAction,
  sendQuestionnaireReminderAction,
  revokeQuestionnaireTokenAction,
  reopenQuestionnaireAction,
  syncQuestionnaireToShootTimelineAction,
} from '@/server/questionnaires/actions';
import {
  isQuestionnaireExpired,
  getEffectiveQuestionnaireStatus,
  getQuestionnaireStatusBadgeClasses,
  formatQuestionnaireDate,
  formatQuestionnaireDateTime,
  getQuestionnaireActionVisibility,
  resolveQuestionnaireShareUrl,
  copyQuestionnaireTextToClipboard,
  executeCopyQuestionnaireLink,
  executeSendQuestionnaireReminder,
  executeRevokeQuestionnaireToken,
  executeReopenQuestionnaire,
  formatPreviewTimeInShootTimezone,
  buildSyncedTimelineItemsFromPreview,
  useQuestionnairesSectionController,
  useSyncTimelineModalController,
  loadTimelineSyncPreview,
  resolveSelectedShootId,
  createSyncSuccessForwarder,
  runSyncPreviewEffect,
} from '@/components/projects/project-detail-questionnaires-helpers';

const BASE_Q: ProjectDetailQuestionnaire = {
  id: '01920000-0000-7000-8000-000000000401',
  projectId: '01920000-0000-7000-8000-000000000071',
  clientId: '01920000-0000-7000-8000-000000000081',
  title: 'Wedding Day Timeline',
  status: 'sent',
  locale: 'en',
  dueAt: new Date('2027-06-15T00:00:00Z'),
  validUntil: new Date('2027-07-01T00:00:00Z'),
  sentAt: new Date('2027-05-01T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  submittedAt: null,
  reopenedAt: null,
  timelineSyncedAt: null,
  hasTimelineGroup: true,
  fileCount: 2,
  tokenRevokedAt: null,
  createdAt: new Date('2027-04-30T10:00:00Z'),
  updatedAt: new Date('2027-05-01T10:00:00Z'),
};

const SHOOT_1: Shoot = {
  id: '01920000-0000-7000-8000-000000000101',
  projectId: BASE_Q.projectId,
  title: 'Main Wedding Day',
  startsAt: new Date('2027-06-19T08:00:00Z'),
  endsAt: new Date('2027-06-19T20:00:00Z'),
  timezone: 'Europe/Berlin',
  notes: null,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  updatedAt: new Date('2027-01-01T00:00:00Z'),
};

const SAMPLE_PREVIEW: PreviewQuestionnaireTimelineSyncResult = {
  questionnaireId: BASE_Q.id,
  shootId: SHOOT_1.id,
  shootTitle: SHOOT_1.title,
  shootTimezone: 'Europe/Berlin',
  shootDate: '2027-06-19',
  mode: 'append',
  existingCount: 1,
  existingCountToReplace: 0,
  skippedRows: [],
  itemsToInsert: [
    {
      fieldId: 'day_timeline',
      rowIndex: 0,
      time: '14:30',
      startsAt: new Date('2027-06-19T12:30:00.000Z'),
      title: 'First Look',
      description: 'Near rose garden',
      locationId: 'loc-1',
      locationName: 'Rose Garden',
      matchedLocationName: 'Rose Garden',
      order: 2,
    },
  ],
};

describe('TASK-0085: project-detail-questionnaires-helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('AC-1: maps questionnaire statuses and date expiration to effective status & badge classes', () => {
    const now = new Date('2027-06-01T12:00:00Z');
    expect(isQuestionnaireExpired(BASE_Q, now)).toBe(false);
    expect(getEffectiveQuestionnaireStatus(BASE_Q, now)).toBe('sent');
    expect(isQuestionnaireExpired({ ...BASE_Q, status: 'expired' }, now)).toBe(true);

    const dateExpiredSent: ProjectDetailQuestionnaire = {
      ...BASE_Q,
      validUntil: new Date('2027-05-20T00:00:00Z'),
    };
    expect(isQuestionnaireExpired(dateExpiredSent, now)).toBe(true);
    expect(getEffectiveQuestionnaireStatus(dateExpiredSent, now)).toBe('expired');

    const completedPastValidUntil: ProjectDetailQuestionnaire = {
      ...BASE_Q,
      status: 'completed',
      validUntil: new Date('2027-05-20T00:00:00Z'),
    };
    expect(isQuestionnaireExpired(completedPastValidUntil, now)).toBe(false);
    expect(getEffectiveQuestionnaireStatus(completedPastValidUntil, now)).toBe('completed');

    expect(getQuestionnaireStatusBadgeClasses('draft')).toContain('bg-secondary');
    expect(getQuestionnaireStatusBadgeClasses('sent')).toContain('text-blue-700');
    expect(getQuestionnaireStatusBadgeClasses('in_progress')).toContain('text-amber-800');
    expect(getQuestionnaireStatusBadgeClasses('completed')).toContain('text-emerald-700');
    expect(getQuestionnaireStatusBadgeClasses('expired')).toContain('text-red-700');
    expect(getQuestionnaireStatusBadgeClasses('archived')).toContain('text-muted-foreground');
  });

  it('AC-1 & AC-2: computes action visibility flags across all lifecycle statuses', () => {
    const now = new Date('2027-06-01T12:00:00Z');

    const draftVis = getQuestionnaireActionVisibility({ ...BASE_Q, status: 'draft' }, now);
    expect(draftVis).toEqual({
      isExpired: false,
      isLinkRevoked: false,
      canCopyLink: false,
      canRemind: false,
      canRevoke: false,
      canReopen: false,
      canExport: false,
      canSyncTimeline: false,
    });

    const activeSentVis = getQuestionnaireActionVisibility(BASE_Q, now);
    expect(activeSentVis.canCopyLink).toBe(true);
    expect(activeSentVis.canRemind).toBe(true);
    expect(activeSentVis.canRevoke).toBe(true);
    expect(activeSentVis.canReopen).toBe(false);
    expect(activeSentVis.canExport).toBe(true);
    expect(activeSentVis.canSyncTimeline).toBe(false);

    const revokedVis = getQuestionnaireActionVisibility(
      { ...BASE_Q, tokenRevokedAt: new Date('2027-05-05T10:00:00Z') },
      now,
    );
    expect(revokedVis.isLinkRevoked).toBe(true);
    expect(revokedVis.canCopyLink).toBe(false);
    expect(revokedVis.canRemind).toBe(false);
    expect(revokedVis.canRevoke).toBe(false);

    const completedWithTimelineVis = getQuestionnaireActionVisibility(
      { ...BASE_Q, status: 'completed', hasTimelineGroup: true },
      now,
    );
    expect(completedWithTimelineVis.canReopen).toBe(true);
    expect(completedWithTimelineVis.canSyncTimeline).toBe(true);
    expect(completedWithTimelineVis.canExport).toBe(true);
    expect(completedWithTimelineVis.canCopyLink).toBe(false);

    const completedWithoutTimelineVis = getQuestionnaireActionVisibility(
      { ...BASE_Q, status: 'completed', hasTimelineGroup: false },
      now,
    );
    expect(completedWithoutTimelineVis.canReopen).toBe(true);
    expect(completedWithoutTimelineVis.canSyncTimeline).toBe(false);
  });

  it('AC-1: formats dates and datetimes safely in target locale and timezone', () => {
    expect(formatQuestionnaireDate(null, 'en')).toBe('');
    expect(formatQuestionnaireDate('not-a-date', 'en')).toBe('');
    expect(formatQuestionnaireDate(new Date('2027-06-15T00:00:00Z'), 'en')).toContain('2027');
    expect(formatQuestionnaireDateTime(null, 'de', 'Europe/Berlin')).toBe('');
    expect(formatQuestionnaireDateTime('2027-06-15T12:30:00Z', 'de', 'Europe/Berlin')).toContain(
      '2027',
    );
    expect(formatPreviewTimeInShootTimezone('invalid', 'Europe/Berlin', 'en')).toBe('');
  });

  it('AC-3: resolves and copies share links, handling clipboard availability and action errors', async () => {
    expect(resolveQuestionnaireShareUrl(null, 'https://studio.example.com')).toBe('');
    expect(resolveQuestionnaireShareUrl('/q/abc', 'https://studio.example.com/')).toBe(
      'https://studio.example.com/q/abc',
    );
    expect(resolveQuestionnaireShareUrl('https://studio.example.com/q/abc')).toBe(
      'https://studio.example.com/q/abc',
    );

    expect(await copyQuestionnaireTextToClipboard('https://studio.example.com/q/abc')).toBe(false);

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyQuestionnaireTextToClipboard('https://studio.example.com/q/abc')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://studio.example.com/q/abc');

    writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
    expect(await copyQuestionnaireTextToClipboard('https://studio.example.com/q/abc')).toBe(false);

    vi.stubGlobal('navigator', {});
    expect(await copyQuestionnaireTextToClipboard('https://studio.example.com/q/abc')).toBe(false);

    const okCopy = await executeCopyQuestionnaireLink(
      BASE_Q.id,
      'https://studio.example.com',
      () =>
        Promise.resolve({
          success: true,
          data: { questionnaireId: BASE_Q.id, token: 'tok', tokenUrl: '/q/tok' },
        }),
      'Copy failed',
    );
    expect(okCopy).toEqual({ success: true, url: 'https://studio.example.com/q/tok' });

    const failCopy = await executeCopyQuestionnaireLink(
      BASE_Q.id,
      'https://studio.example.com',
      () => Promise.resolve({ success: false, code: 'EXPIRED', error: 'Expired' }),
      'Copy failed',
    );
    expect(failCopy).toEqual({ success: false, error: 'Expired' });

    const failFallback = await executeCopyQuestionnaireLink(
      BASE_Q.id,
      'https://studio.example.com',
      () => Promise.resolve({ success: false }),
      'Copy failed',
    );
    expect(failFallback).toEqual({ success: false, error: 'Copy failed' });
  });

  it('AC-3: executes reminder (with 24h cooldown mapping), revoke, and reopen state transitions', async () => {
    const rateLimited = await executeSendQuestionnaireReminder(
      BASE_Q.id,
      [BASE_Q],
      () => Promise.resolve({ success: false, code: 'RATE_LIMITED', error: 'Cooldown' }),
      { rateLimited: '24h cooldown active', fallbackError: 'Reminder failed' },
    );
    expect(rateLimited).toEqual({ success: false, error: '24h cooldown active' });

    const genericFail = await executeSendQuestionnaireReminder(
      BASE_Q.id,
      [BASE_Q],
      () => Promise.resolve({ success: false, code: 'INTERNAL' }),
      { rateLimited: '24h cooldown active', fallbackError: 'Reminder failed' },
    );
    expect(genericFail).toEqual({ success: false, error: 'Reminder failed' });

    const remindedAt = new Date('2027-06-01T12:00:00Z');
    const okRemind = await executeSendQuestionnaireReminder(
      BASE_Q.id,
      [BASE_Q],
      () =>
        Promise.resolve({
          success: true,
          data: { questionnaireId: BASE_Q.id, remindedAt, reminderCount: 1 },
        }),
      { rateLimited: '24h cooldown active', fallbackError: 'Reminder failed' },
    );
    expect(okRemind.success).toBe(true);
    expect(okRemind.updated?.[0]?.reminderCount).toBe(1);
    expect(okRemind.updated?.[0]?.remindedAt).toEqual(remindedAt);

    const revokedAt = new Date('2027-06-01T13:00:00Z');
    const okRevoke = await executeRevokeQuestionnaireToken(
      BASE_Q.id,
      [BASE_Q],
      () =>
        Promise.resolve({
          success: true,
          data: { questionnaireId: BASE_Q.id, tokenRevokedAt: revokedAt },
        }),
      'Revoke failed',
    );
    expect(okRevoke.success).toBe(true);
    expect(okRevoke.updated?.[0]?.tokenRevokedAt).toEqual(revokedAt);

    const failRevoke = await executeRevokeQuestionnaireToken(
      BASE_Q.id,
      [BASE_Q],
      () => Promise.resolve({ success: false }),
      'Revoke failed',
    );
    expect(failRevoke).toEqual({ success: false, error: 'Revoke failed' });

    const completedQ: ProjectDetailQuestionnaire = { ...BASE_Q, status: 'completed' };
    const reopenedAt = new Date('2027-06-01T14:00:00Z');
    const okReopen = await executeReopenQuestionnaire(
      completedQ.id,
      [completedQ],
      () =>
        Promise.resolve({
          success: true,
          data: { status: 'in_progress', reopenedAt },
        }),
      'Reopen failed',
    );
    expect(okReopen.success).toBe(true);
    expect(okReopen.updated?.[0]?.status).toBe('in_progress');
    expect(okReopen.updated?.[0]?.reopenedAt).toEqual(reopenedAt);

    const failReopen = await executeReopenQuestionnaire(
      completedQ.id,
      [completedQ],
      () => Promise.resolve({ success: false }),
      'Reopen failed',
    );
    expect(failReopen).toEqual({ success: false, error: 'Reopen failed' });
  });

  it('AC-2: formats preview times in shoot.timezone and builds ProjectDetailTimelineItem entries from preview', () => {
    const formattedEn = formatPreviewTimeInShootTimezone(
      new Date('2027-06-19T12:30:00.000Z'),
      'Europe/Berlin',
      'en',
    );
    expect(formattedEn).toContain('02:30');
    const formattedDe = formatPreviewTimeInShootTimezone(
      new Date('2027-06-19T12:30:00.000Z'),
      'Europe/Berlin',
      'de',
    );
    expect(formattedDe).toContain('14:30');

    const syncedItems = buildSyncedTimelineItemsFromPreview(SAMPLE_PREVIEW, 'Main Wedding Day');
    expect(syncedItems).toHaveLength(1);
    expect(syncedItems[0]).toMatchObject({
      shootId: SHOOT_1.id,
      shootTitle: 'Main Wedding Day',
      locationId: 'loc-1',
      locationName: 'Rose Garden',
      title: 'First Look',
      description: 'Near rose garden',
      order: 2,
    });
  });

  it('AC-2 & AC-3: exercises useQuestionnairesSectionController and useSyncTimelineModalController handlers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { location: { origin: 'https://studio.example.com' } });
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

    const onTimelineSynced = vi.fn();
    const onRefresh = vi.fn();
    let sectionCtrl: ReturnType<typeof useQuestionnairesSectionController> | undefined;

    function SectionHost() {
      sectionCtrl = useQuestionnairesSectionController({
        initialQuestionnaires: [BASE_Q],
        messages: {
          copyError: 'Copy err',
          linkCopiedSuccess: 'Copied ok',
          reminderSent: 'Reminder ok',
          reminderRateLimited: 'Cooldown',
          reminderError: 'Reminder err',
          revokeSuccess: 'Revoked ok',
          revokeError: 'Revoke err',
          reopenSuccess: 'Reopened ok',
          reopenError: 'Reopen err',
        },
        onTimelineSynced,
        onRefresh,
      });
      return null;
    }

    renderToStaticMarkup(React.createElement(SectionHost));
    if (!sectionCtrl) throw new Error('Section controller missing');

    // Copy link success & failure
    vi.mocked(getQuestionnaireShareLinkAction).mockResolvedValueOnce({
      success: true,
      data: { questionnaireId: BASE_Q.id, token: 'tok', tokenUrl: '/q/tok' },
    });
    sectionCtrl.viewController.handleCopyClick(BASE_Q)();
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(3000);

    vi.mocked(getQuestionnaireShareLinkAction).mockResolvedValueOnce({
      success: false,
      code: 'NOT_FOUND',
      error: 'Missing',
    });
    sectionCtrl.viewController.handleCopyClick(BASE_Q)();
    await Promise.resolve();

    // Reminder success & failure
    vi.mocked(sendQuestionnaireReminderAction).mockResolvedValueOnce({
      success: true,
      data: { questionnaireId: BASE_Q.id, remindedAt: new Date(), reminderCount: 1 },
    });
    sectionCtrl.viewController.handleRemindClick(BASE_Q)();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onRefresh).toHaveBeenCalled();

    vi.mocked(sendQuestionnaireReminderAction).mockResolvedValueOnce({
      success: false,
      code: 'RATE_LIMITED',
      error: 'Rate limited',
    });
    sectionCtrl.viewController.handleRemindClick(BASE_Q)();
    await Promise.resolve();

    // Reopen success & failure
    vi.mocked(reopenQuestionnaireAction).mockResolvedValueOnce({
      success: true,
      data: { ...BASE_Q, status: 'in_progress', reopenedAt: new Date() } as never,
    });
    sectionCtrl.viewController.handleReopenClick(BASE_Q)();
    await Promise.resolve();

    vi.mocked(reopenQuestionnaireAction).mockResolvedValueOnce({
      success: false,
      code: 'INVALID_TRANSITION',
      error: 'Cannot reopen',
    });
    sectionCtrl.viewController.handleReopenClick(BASE_Q)();
    await Promise.resolve();

    // Revoke dialog & focus restoration
    const focusFn = vi.fn();
    const fakeBtn = { focus: focusFn } as unknown as HTMLButtonElement;
    sectionCtrl.viewController.handleRevokeClick(BASE_Q)({
      currentTarget: fakeBtn,
    } as React.MouseEvent<HTMLButtonElement>);
    sectionCtrl.handleRevokeOpenChange(false);
    sectionCtrl.handleRevokeOpenChange(true);
    sectionCtrl.handleRevokeCloseAutoFocus({ preventDefault: vi.fn() });
    expect(focusFn).toHaveBeenCalled();
    await sectionCtrl.handleConfirmRevoke();
    sectionCtrl.handleConfirmRevokeClick();

    vi.mocked(revokeQuestionnaireTokenAction).mockResolvedValueOnce({
      success: true,
      data: { questionnaireId: BASE_Q.id, tokenRevokedAt: new Date() },
    });
    await executeRevokeQuestionnaireToken(
      BASE_Q.id,
      [BASE_Q],
      revokeQuestionnaireTokenAction,
      'Revoke err',
    );

    // Sync modal open/close/success
    sectionCtrl.viewController.handleOpenSyncClick(BASE_Q)({
      currentTarget: fakeBtn,
    } as React.MouseEvent<HTMLButtonElement>);
    sectionCtrl.handleCloseSync();
    sectionCtrl.handleTimelineSynced(
      {
        questionnaireId: BASE_Q.id,
        shootId: SHOOT_1.id,
        mode: 'append',
        syncedItems: [],
        timelineSyncedAt: new Date(),
      },
      'Synced',
    );
    expect(onTimelineSynced).toHaveBeenCalled();

    // Sync modal controller
    let modalCtrl: ReturnType<typeof useSyncTimelineModalController> | undefined;
    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const modalFocus = vi.fn();
    const triggerRef = { current: { focus: modalFocus } as unknown as HTMLButtonElement };

    function ModalHost() {
      modalCtrl = useSyncTimelineModalController({
        questionnaire: BASE_Q,
        shoots: [SHOOT_1],
        isOpen: true,
        initialPreviewOverride: SAMPLE_PREVIEW,
        previewErrorFallback: 'Preview err',
        applyErrorFallback: 'Apply err',
        onClose,
        onSuccess,
        triggerRef,
      });
      return null;
    }

    renderToStaticMarkup(React.createElement(ModalHost));
    if (!modalCtrl) throw new Error('Modal controller missing');

    modalCtrl.handleOpenChange(false);
    expect(onClose).toHaveBeenCalled();
    modalCtrl.handleCloseAutoFocus({ preventDefault: vi.fn() });
    expect(modalFocus).toHaveBeenCalled();
    modalCtrl.handleShootChange({
      target: { value: SHOOT_1.id },
    } as React.ChangeEvent<HTMLSelectElement>);
    modalCtrl.handleModeAppend();
    modalCtrl.handleModeReplaceAll();
    modalCtrl.handleClose();
    expect(onClose).toHaveBeenCalledTimes(2);

    vi.mocked(syncQuestionnaireToShootTimelineAction).mockResolvedValueOnce({
      success: true,
      data: {
        questionnaireId: BASE_Q.id,
        shootId: SHOOT_1.id,
        mode: 'append',
        insertedCount: 1,
        replacedCount: 0,
        skippedCount: 0,
        timelineSyncedAt: new Date('2027-06-01T12:00:00Z'),
      },
    });
    modalCtrl.handleConfirmClick();
    await Promise.resolve();
    await Promise.resolve();
    expect(onSuccess).toHaveBeenCalled();

    vi.mocked(syncQuestionnaireToShootTimelineAction).mockResolvedValueOnce({
      success: false,
      code: 'FORBIDDEN',
      error: 'Forbidden',
    });
    modalCtrl.handleConfirmClick();
    await Promise.resolve();
    await Promise.resolve();

    vi.mocked(syncQuestionnaireToShootTimelineAction).mockRejectedValueOnce(new Error('Network'));
    modalCtrl.handleConfirmClick();
    await Promise.resolve();
    await Promise.resolve();

    // Test loadTimelineSyncPreview including stale async race guard
    const currentSeq = 1;
    const setPreview = vi.fn();
    const setPreviewError = vi.fn();
    const setIsLoadingPreview = vi.fn();

    await loadTimelineSyncPreview({
      questionnaireId: BASE_Q.id,
      shootId: SHOOT_1.id,
      mode: 'append',
      seq: 1,
      getCurrentSeq: () => currentSeq,
      previewAction: () => Promise.resolve({ success: true, data: SAMPLE_PREVIEW }),
      previewErrorFallback: 'Preview err',
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreview).toHaveBeenCalledWith(SAMPLE_PREVIEW);

    // Stale sequence should ignore resolution & rejection
    setPreview.mockClear();
    setPreviewError.mockClear();
    await loadTimelineSyncPreview({
      questionnaireId: BASE_Q.id,
      shootId: SHOOT_1.id,
      mode: 'append',
      seq: 1,
      getCurrentSeq: () => 2,
      previewAction: () => Promise.resolve({ success: true, data: SAMPLE_PREVIEW }),
      previewErrorFallback: 'Preview err',
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreview).not.toHaveBeenCalled();

    await loadTimelineSyncPreview({
      questionnaireId: BASE_Q.id,
      shootId: SHOOT_1.id,
      mode: 'append',
      seq: 2,
      getCurrentSeq: () => 2,
      previewAction: () =>
        Promise.resolve({ success: false, code: 'FORBIDDEN', error: 'Forbidden' }),
      previewErrorFallback: 'Preview err',
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreviewError).toHaveBeenCalledWith('Forbidden');

    await loadTimelineSyncPreview({
      questionnaireId: BASE_Q.id,
      shootId: SHOOT_1.id,
      mode: 'append',
      seq: 2,
      getCurrentSeq: () => 2,
      previewAction: () => Promise.reject(new Error('Network')),
      previewErrorFallback: 'Preview err',
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreviewError).toHaveBeenCalledWith('Preview err');

    // Also test stale rejection
    setPreviewError.mockClear();
    await loadTimelineSyncPreview({
      questionnaireId: BASE_Q.id,
      shootId: SHOOT_1.id,
      mode: 'append',
      seq: 1,
      getCurrentSeq: () => 2,
      previewAction: () => Promise.reject(new Error('Stale fail')),
      previewErrorFallback: 'Preview err',
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreviewError).toHaveBeenCalledTimes(1);
    expect(setPreviewError).toHaveBeenCalledWith(null);

    // Test revoke failure & success inside sectionCtrl
    vi.mocked(revokeQuestionnaireTokenAction).mockResolvedValueOnce({
      success: false,
      code: 'FORBIDDEN',
      error: 'Revoke denied',
    });
    await sectionCtrl.handleConfirmRevoke();
    vi.mocked(revokeQuestionnaireTokenAction).mockResolvedValueOnce({
      success: true,
      data: { questionnaireId: BASE_Q.id, tokenRevokedAt: new Date() },
    });
    await sectionCtrl.handleConfirmRevoke();
    expect(currentSeq).toBe(1);

    // Test resolveSelectedShootId, createSyncSuccessForwarder, runSyncPreviewEffect
    expect(resolveSelectedShootId(SHOOT_1.id, [SHOOT_1])).toBe(SHOOT_1.id);
    expect(resolveSelectedShootId('missing', [SHOOT_1])).toBe(SHOOT_1.id);
    expect(resolveSelectedShootId('', [])).toBe('');

    const forwarded = vi.fn();
    const forwarder = createSyncSuccessForwarder(forwarded, (c) => `Synced ${String(c)}`);
    forwarder(
      {
        questionnaireId: BASE_Q.id,
        shootId: SHOOT_1.id,
        mode: 'append',
        syncedItems: [],
        timelineSyncedAt: new Date(),
      },
      {
        questionnaireId: BASE_Q.id,
        shootId: SHOOT_1.id,
        mode: 'append',
        insertedCount: 3,
        replacedCount: 0,
        skippedCount: 0,
        timelineSyncedAt: new Date(),
      },
    );
    expect(forwarded).toHaveBeenCalledWith(expect.anything(), 'Synced 3');

    const seqRef = { current: 0 };
    runSyncPreviewEffect({
      isOpen: true,
      questionnaire: BASE_Q,
      selectedShootId: SHOOT_1.id,
      mode: 'append',
      initialPreviewOverride: SAMPLE_PREVIEW,
      previewErrorFallback: 'Err',
      requestSeqRef: seqRef,
      previewAction: () => Promise.resolve({ success: true, data: SAMPLE_PREVIEW }),
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreview).toHaveBeenCalledWith(SAMPLE_PREVIEW);

    runSyncPreviewEffect({
      isOpen: false,
      questionnaire: BASE_Q,
      selectedShootId: SHOOT_1.id,
      mode: 'append',
      initialPreviewOverride: null,
      previewErrorFallback: 'Err',
      requestSeqRef: seqRef,
      previewAction: () => Promise.resolve({ success: true, data: SAMPLE_PREVIEW }),
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    expect(setPreview).toHaveBeenCalledWith(null);

    runSyncPreviewEffect({
      isOpen: true,
      questionnaire: BASE_Q,
      selectedShootId: SHOOT_1.id,
      mode: 'append',
      initialPreviewOverride: null,
      previewErrorFallback: 'Err',
      requestSeqRef: seqRef,
      previewAction: () => Promise.resolve({ success: true, data: SAMPLE_PREVIEW }),
      setPreview,
      setPreviewError,
      setIsLoadingPreview,
    });
    await Promise.resolve();
    expect(seqRef.current).toBe(1);
  });
});
