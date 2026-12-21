import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockRouterRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: mockRouterRefresh,
  }),
  usePathname: () => '/en/projects/01920000-0000-7000-8000-000000000071',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/server/questionnaires/actions', () => ({
  getQuestionnaireShareLinkAction: vi.fn(),
  sendQuestionnaireReminderAction: vi.fn(),
  revokeQuestionnaireTokenAction: vi.fn(),
  reopenQuestionnaireAction: vi.fn(),
  previewQuestionnaireTimelineSyncAction: vi.fn(),
  syncQuestionnaireToShootTimelineAction: vi.fn(),
}));

vi.mock('@/server/timeline/actions', () => ({
  addNoteAction: vi.fn(),
  deleteNoteAction: vi.fn(),
  listTimelineAction: vi.fn(),
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

let currentLocale: 'en' | 'de' = 'en';

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => {
    return (key: string, values?: Record<string, unknown>) => {
      const messages = currentLocale === 'de' ? deMessages : enMessages;
      const fullPath = namespace ? `${namespace}.${key}` : key;
      const raw = getNestedValue(messages, fullPath);
      if (typeof raw !== 'string') {
        throw new Error(`Missing translation key: "${fullPath}" for locale "${currentLocale}"`);
      }
      let text = raw;
      if (values) {
        for (const [vKey, vVal] of Object.entries(values)) {
          text = text.replaceAll(`{${vKey}}`, String(vVal));
        }
      }
      return text;
    };
  },
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="dialog-root">{children}</div> : null,
  DialogContent: ({
    children,
    closeAriaLabel,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & { closeAriaLabel?: string }) => (
    <div data-close-aria-label={closeAriaLabel} {...props}>
      {children}
    </div>
  ),
  DialogHeader: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  DialogTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2 {...props}>{children}</h2>
  ),
  DialogDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p {...props}>{children}</p>
  ),
  DialogFooter: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

import { QuestionnairesSection } from '@/components/projects/questionnaires-section';
import { SyncTimelineModal } from '@/components/projects/sync-timeline-modal';
import { ProjectDetailView } from '@/components/projects/project-detail-view';
import { ClientTimeline } from '@/components/clients/client-timeline';
import {
  reconcileProjectTimelineItems,
  type QuestionnairesSectionController,
  type SyncTimelineModalController,
} from '@/components/projects/project-detail-questionnaires-helpers';
import type { ProjectDetailData, ProjectDetailQuestionnaire } from '@/server/projects/service';
import type { Shoot } from '@/server/db/schema/projects';
import type { PreviewQuestionnaireTimelineSyncResult } from '@/server/questionnaires/timeline-sync';
import type { ResolvedTimelineItem } from '@/server/timeline/repo';

const PROJECT_ID = '01920000-0000-7000-8000-000000000071';
const CLIENT_ID = '01920000-0000-7000-8000-000000000081';

const SHOOT_1: Shoot = {
  id: '01920000-0000-7000-8000-000000000101',
  projectId: PROJECT_ID,
  title: 'Wedding Day Shoot',
  startsAt: new Date('2027-06-19T08:00:00Z'),
  endsAt: new Date('2027-06-19T20:00:00Z'),
  timezone: 'Europe/Berlin',
  notes: null,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  updatedAt: new Date('2027-01-01T00:00:00Z'),
};

const Q_SENT: ProjectDetailQuestionnaire = {
  id: '01920000-0000-7000-8000-000000000401',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  title: 'Engagement Style Questionnaire',
  status: 'sent',
  locale: 'en',
  dueAt: new Date('2027-06-01T00:00:00Z'),
  validUntil: new Date('2027-07-01T00:00:00Z'),
  sentAt: new Date('2027-05-01T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  submittedAt: null,
  reopenedAt: null,
  timelineSyncedAt: null,
  hasTimelineGroup: false,
  fileCount: 0,
  tokenRevokedAt: null,
  createdAt: new Date('2027-04-30T10:00:00Z'),
  updatedAt: new Date('2027-05-01T10:00:00Z'),
};

const Q_COMPLETED: ProjectDetailQuestionnaire = {
  id: '01920000-0000-7000-8000-000000000402',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  title: 'Wedding Day Run-of-Show',
  status: 'completed',
  locale: 'de',
  dueAt: new Date('2027-06-10T00:00:00Z'),
  validUntil: new Date('2027-07-15T00:00:00Z'),
  sentAt: new Date('2027-05-02T10:00:00Z'),
  remindedAt: new Date('2027-05-04T10:00:00Z'),
  reminderCount: 1,
  submittedAt: new Date('2027-05-05T14:20:00Z'),
  reopenedAt: null,
  timelineSyncedAt: new Date('2027-05-06T09:00:00Z'),
  hasTimelineGroup: true,
  fileCount: 2,
  tokenRevokedAt: null,
  createdAt: new Date('2027-05-01T10:00:00Z'),
  updatedAt: new Date('2027-05-06T09:00:00Z'),
};

const SAMPLE_PREVIEW: PreviewQuestionnaireTimelineSyncResult = {
  questionnaireId: Q_COMPLETED.id,
  shootId: SHOOT_1.id,
  shootTitle: SHOOT_1.title,
  shootTimezone: 'Europe/Berlin',
  shootDate: '2027-06-19',
  mode: 'replace_all',
  existingCount: 2,
  existingCountToReplace: 2,
  itemsToInsert: [
    {
      fieldId: 'day_timeline',
      rowIndex: 0,
      time: '14:30',
      startsAt: new Date('2027-06-19T12:30:00Z'),
      title: 'Outdoor Ceremony',
      description: 'String quartet starts 15m prior',
      locationId: '01920000-0000-7000-8000-000000000201',
      locationName: 'Rose Garden',
      matchedLocationName: 'Rose Garden',
      order: 1,
    },
  ],
  skippedRows: [
    {
      fieldId: 'day_timeline',
      rowIndex: 1,
      reason: 'INVALID_TIME',
      rawTitle: 'Evening Sparklers',
      rawTime: '25:99',
    },
  ],
};

const MOCK_PROJECT_DETAIL: ProjectDetailData = {
  project: {
    id: PROJECT_ID,
    clientId: CLIENT_ID,
    leadId: null,
    stageId: 'stage-1',
    title: 'Emma & Liam Wedding',
    projectTypeKey: 'wedding',
    primaryShootStartsAt: new Date('2027-06-19T08:00:00Z'),
    primaryShootTimezone: 'Europe/Berlin',
    priceMinor: 300000,
    currency: 'EUR',
    notes: null,
    createdAt: new Date('2027-01-01T00:00:00Z'),
    updatedAt: new Date('2027-01-01T00:00:00Z'),
    lastActivityAt: new Date('2027-01-01T00:00:00Z'),
  },
  client: {
    id: CLIENT_ID,
    displayName: 'Emma Watson',
    email: 'emma@example.com',
    phone: null,
  },
  stages: [
    {
      id: 'stage-1',
      key: 'inquiry',
      name: 'Inquiry',
      category: 'inquiry',
      position: 1,
      color: 'blue',
      isSystem: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
  currentStage: {
    id: 'stage-1',
    key: 'inquiry',
    name: 'Inquiry',
    category: 'inquiry',
    position: 1,
    color: 'blue',
    isSystem: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  shoots: [SHOOT_1],
  locations: [],
  timelineItems: [],
  participants: [],
  tasks: [],
  clientContacts: [],
  proposals: [],
  contracts: [],
  questionnaires: [Q_SENT, Q_COMPLETED],
};

describe('TASK-0085: Project Detail Questionnaires & Client Timeline UI', () => {
  beforeEach(() => {
    currentLocale = 'en';
    vi.clearAllMocks();
  });

  it('AC-1 & AC-6: renders QuestionnairesSection and ProjectDetailView questionnaires tab in EN and DE with strict i18n keys', () => {
    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;

      const html = renderToStaticMarkup(
        <QuestionnairesSection
          projectId={PROJECT_ID}
          initialQuestionnaires={[Q_SENT, Q_COMPLETED]}
          shoots={[SHOOT_1]}
          locale={loc}
          studioTimezone="Europe/Berlin"
        />,
      );

      expect(html).toContain('data-testid="project-questionnaires-section"');
      expect(html).toContain(`href="/${loc}/projects/${PROJECT_ID}/questionnaires/new"`);
      expect(html).toContain(`href="/${loc}/projects/${PROJECT_ID}/questionnaires/${Q_SENT.id}"`);
      expect(html).toContain(`data-testid="questionnaire-copy-link-btn-${Q_SENT.id}"`);
      expect(html).toContain(`data-testid="questionnaire-send-reminder-btn-${Q_SENT.id}"`);
      expect(html).toContain(`data-testid="questionnaire-revoke-link-btn-${Q_SENT.id}"`);
      expect(html).toContain(`data-testid="questionnaire-reopen-btn-${Q_COMPLETED.id}"`);
      expect(html).toContain(`href="/api/questionnaires/${Q_COMPLETED.id}/export?format=pdf"`);
      expect(html).toContain(`href="/api/questionnaires/${Q_COMPLETED.id}/export?format=md"`);
      expect(html).toContain(`href="/api/questionnaires/${Q_COMPLETED.id}/export?format=json"`);
      expect(html).toContain(`data-testid="questionnaire-sync-timeline-btn-${Q_COMPLETED.id}"`);

      // Empty state also renders cleanly
      const emptyHtml = renderToStaticMarkup(
        <QuestionnairesSection
          projectId={PROJECT_ID}
          initialQuestionnaires={[]}
          shoots={[SHOOT_1]}
          locale={loc}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(emptyHtml).toContain('data-testid="questionnaires-empty-state"');

      // ProjectDetailView includes the questionnaires tab & section in Overview
      const detailHtml = renderToStaticMarkup(
        <ProjectDetailView initialData={MOCK_PROJECT_DETAIL} locale={loc} />,
      );
      expect(detailHtml).toContain('data-testid="tab-questionnaires"');
      expect(detailHtml).toContain('data-testid="project-questionnaires-section"');
    }
  });

  it('AC-2 & AC-6: renders SyncTimelineModal open state in EN and DE showing shoot.timezone, replace_all warning, matched location, and skipped rows', () => {
    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;

      const html = renderToStaticMarkup(
        <SyncTimelineModal
          questionnaire={Q_COMPLETED}
          shoots={[SHOOT_1]}
          locale={loc}
          isOpen={true}
          onClose={vi.fn()}
          onTimelineSynced={vi.fn()}
          initialPreviewOverride={SAMPLE_PREVIEW}
        />,
      );

      expect(html).toContain('data-testid="sync-timeline-modal"');
      expect(html).toContain('Europe/Berlin');
      expect(html).toContain('Outdoor Ceremony');
      expect(html).toContain('Rose Garden');
      expect(html).toContain('data-testid="sync-replace-warning"');
      expect(html).toContain('data-testid="sync-preview-skipped"');
      expect(html).toContain('Evening Sparklers');
      expect(html).toContain('25:99');

      // No shoots state
      const noShootsHtml = renderToStaticMarkup(
        <SyncTimelineModal
          questionnaire={Q_COMPLETED}
          shoots={[]}
          locale={loc}
          isOpen={true}
          onClose={vi.fn()}
          onTimelineSynced={vi.fn()}
        />,
      );
      expect(noShootsHtml).toContain('data-testid="sync-no-shoots-notice"');

      // Loading, preview error, apply error, empty preview, unmatched location, applying states
      const baseModalCtrl: SyncTimelineModalController = {
        selectedShootId: SHOOT_1.id,
        mode: 'append',
        preview: null,
        isLoadingPreview: true,
        previewError: null,
        isApplying: false,
        applyError: null,
        handleOpenChange: vi.fn(),
        handleClose: vi.fn(),
        handleCloseAutoFocus: vi.fn(),
        handleShootChange: vi.fn(),
        handleModeAppend: vi.fn(),
        handleModeReplaceAll: vi.fn(),
        handleConfirmClick: vi.fn(),
      };
      const loadingHtml = renderToStaticMarkup(
        <SyncTimelineModal
          questionnaire={Q_COMPLETED}
          shoots={[SHOOT_1]}
          locale={loc}
          isOpen={true}
          onClose={vi.fn()}
          onTimelineSynced={vi.fn()}
          controllerOverride={baseModalCtrl}
        />,
      );
      expect(loadingHtml).toContain('data-testid="sync-preview-loading"');

      const firstPreviewItem = SAMPLE_PREVIEW.itemsToInsert[0];
      if (!firstPreviewItem) {
        throw new Error('Expected sample preview item');
      }
      const errorAndEmptyHtml = renderToStaticMarkup(
        <SyncTimelineModal
          questionnaire={Q_COMPLETED}
          shoots={[SHOOT_1]}
          locale={loc}
          isOpen={true}
          onClose={vi.fn()}
          onTimelineSynced={vi.fn()}
          controllerOverride={{
            ...baseModalCtrl,
            isLoadingPreview: false,
            isApplying: true,
            previewError: 'Preview failed',
            applyError: 'Apply failed',
            preview: {
              ...SAMPLE_PREVIEW,
              mode: 'append',
              itemsToInsert: [
                {
                  ...firstPreviewItem,
                  matchedLocationName: null,
                  locationName: 'Unmatched Barn',
                  description: null,
                },
              ],
              skippedRows: [],
            },
          }}
        />,
      );
      expect(errorAndEmptyHtml).toContain('data-testid="sync-preview-error"');
      expect(errorAndEmptyHtml).toContain('Preview failed');
      expect(errorAndEmptyHtml).toContain('data-testid="sync-apply-error"');
      expect(errorAndEmptyHtml).toContain('Apply failed');
      expect(errorAndEmptyHtml).toContain('Unmatched Barn');
      // I1-U01: radio input and card text are wrapped inside the >= 44px <label>
      expect(errorAndEmptyHtml).toContain('for="sync-mode-append-radio"');
      expect(errorAndEmptyHtml).toContain('min-h-[44px]');

      const emptyPreviewHtml = renderToStaticMarkup(
        <SyncTimelineModal
          questionnaire={Q_COMPLETED}
          shoots={[SHOOT_1]}
          locale={loc}
          isOpen={true}
          onClose={vi.fn()}
          onTimelineSynced={vi.fn()}
          controllerOverride={{
            ...baseModalCtrl,
            isLoadingPreview: false,
            previewError: 'Preview error only',
            preview: { ...SAMPLE_PREVIEW, itemsToInsert: [], skippedRows: [] },
          }}
        />,
      );
      expect(emptyPreviewHtml).toContain('data-testid="sync-preview-empty"');
      expect(emptyPreviewHtml).toContain('data-testid="sync-preview-error"');
    }
  });

  it('AC-1 & AC-3: renders QuestionnairesSection interactive states (copied, reminding, reopening, banners, revoke dialog)', () => {
    const qDraft: ProjectDetailQuestionnaire = {
      ...Q_SENT,
      id: '01920000-0000-7000-8000-000000000403',
      status: 'draft',
      sentAt: null,
      dueAt: null,
      validUntil: null,
    };
    const qRevoked: ProjectDetailQuestionnaire = {
      ...Q_SENT,
      id: '01920000-0000-7000-8000-000000000404',
      status: 'in_progress',
      tokenRevokedAt: new Date('2027-05-03T10:00:00Z'),
      reopenedAt: new Date('2027-05-04T10:00:00Z'),
    };
    const overrideCtrl: QuestionnairesSectionController = {
      questionnaires: [qDraft, Q_SENT, qRevoked, Q_COMPLETED],
      copiedId: Q_SENT.id,
      busyReminderId: Q_SENT.id,
      busyReopenId: Q_COMPLETED.id,
      revokingQuestionnaire: Q_SENT,
      isRevoking: true,
      revokeError: 'Revoke failed',
      syncingQuestionnaire: null,
      actionSuccess: 'Reminder queued',
      actionError: 'Rate limited',
      revokeTriggerRef: { current: null },
      syncTriggerRef: { current: null },
      viewController: {
        handleCopyClick: () => vi.fn(),
        handleRemindClick: () => vi.fn(),
        handleReopenClick: () => vi.fn(),
        handleRevokeClick: () => vi.fn(),
        handleOpenSyncClick: () => vi.fn(),
      },
      handleCloseRevoke: vi.fn(),
      handleRevokeOpenChange: vi.fn(),
      handleRevokeCloseAutoFocus: vi.fn(),
      handleConfirmRevoke: vi.fn(),
      handleConfirmRevokeClick: vi.fn(),
      handleCloseSync: vi.fn(),
      handleTimelineSynced: vi.fn(),
    };

    const html = renderToStaticMarkup(
      <QuestionnairesSection
        projectId={PROJECT_ID}
        initialQuestionnaires={[qDraft, Q_SENT, qRevoked, Q_COMPLETED]}
        shoots={[SHOOT_1]}
        locale="en"
        controllerOverride={overrideCtrl}
      />,
    );

    expect(html).toContain('data-testid="questionnaire-action-success"');
    expect(html).toContain('data-testid="questionnaire-action-error"');
    expect(html).toContain('data-testid="questionnaire-link-copied-feedback"');
    expect(html).toContain('data-testid="questionnaire-link-revoked-badge-' + qRevoked.id + '"');
    expect(html).toContain('data-testid="questionnaire-reopened-at-' + qRevoked.id + '"');
    expect(html).toContain('data-testid="revoke-questionnaire-dialog"');
    expect(html).toContain('data-testid="revoke-questionnaire-dialog-error"');

    // I1-U02: German revokeDialog title uses gender-inclusive Kund:innen phrasing
    currentLocale = 'de';
    const deHtml = renderToStaticMarkup(
      <QuestionnairesSection
        projectId={PROJECT_ID}
        initialQuestionnaires={[qDraft, Q_SENT, qRevoked, Q_COMPLETED]}
        shoots={[SHOOT_1]}
        locale="de"
        controllerOverride={overrideCtrl}
      />,
    );
    expect(deHtml).toContain('Zugangslink für Kund:innen widerrufen');
  });

  it('AC-2 (I1-V01): reconciles ProjectDetailView timelineItems when initialData.timelineItems updates with real server UUIDs', () => {
    const initialBeforeSync = MOCK_PROJECT_DETAIL.timelineItems;
    const optimisticSynced = [
      {
        id: `pending-sync-${SHOOT_1.id}-0-1`,
        shootId: SHOOT_1.id,
        locationId: null,
        startsAt: new Date('2027-06-19T12:30:00Z'),
        endsAt: null,
        title: 'Outdoor Ceremony',
        description: null,
        order: 1,
        shootTitle: SHOOT_1.title,
        locationName: null,
        createdAt: new Date('2027-06-19T12:00:00Z'),
        updatedAt: new Date('2027-06-19T12:00:00Z'),
      },
    ];

    // Before router.refresh() returns new server props, optimistic items are preserved
    expect(
      reconcileProjectTimelineItems({
        prevInitial: initialBeforeSync,
        nextInitial: initialBeforeSync,
        current: optimisticSynced,
      }),
    ).toBe(optimisticSynced);

    // Once router.refresh() delivers real DB UUIDs, pending-sync-... items are replaced
    const firstOptimistic = optimisticSynced[0];
    if (!firstOptimistic) {
      throw new Error('Expected optimistic synced item');
    }
    const realServerUuid = '01920000-0000-7000-8000-000000000777';
    const refreshedServerItems = [
      {
        ...firstOptimistic,
        id: realServerUuid,
      },
    ];
    const reconciled = reconcileProjectTimelineItems({
      prevInitial: initialBeforeSync,
      nextInitial: refreshedServerItems,
      current: optimisticSynced,
    });
    expect(reconciled).toBe(refreshedServerItems);
    expect(reconciled[0]?.id).toBe(realServerUuid);

    const viewHtml = renderToStaticMarkup(
      <ProjectDetailView
        initialData={{ ...MOCK_PROJECT_DETAIL, timelineItems: reconciled }}
        locale="en"
      />,
    );
    expect(viewHtml).toContain(`data-testid="timeline-item-${realServerUuid}"`);
    expect(viewHtml).not.toContain('pending-sync-');
  });

  it('AC-4 & AC-6: ClientTimeline renders non-blank localized labels and aria-hidden icons for questionnaire.sent, questionnaire.submitted, and questionnaire.reopened in EN and DE', () => {
    const baseDate = new Date('2027-05-05T12:00:00Z');
    const items: ResolvedTimelineItem[] = [
      {
        id: '01920000-0000-7000-8000-000000000901',
        clientId: CLIENT_ID,
        type: 'questionnaire.sent',
        occurredAt: baseDate,
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'questionnaire',
        subjectId: Q_SENT.id,
        data: { questionnaire_id: Q_SENT.id },
        createdAt: baseDate,
      },
      {
        id: '01920000-0000-7000-8000-000000000902',
        clientId: CLIENT_ID,
        type: 'questionnaire.submitted',
        occurredAt: baseDate,
        actorType: 'token',
        actorId: null,
        subjectType: 'questionnaire',
        subjectId: Q_COMPLETED.id,
        data: { questionnaire_id: Q_COMPLETED.id },
        createdAt: baseDate,
      },
      {
        id: '01920000-0000-7000-8000-000000000903',
        clientId: CLIENT_ID,
        type: 'questionnaire.reopened',
        occurredAt: baseDate,
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'questionnaire',
        subjectId: Q_COMPLETED.id,
        data: { questionnaire_id: Q_COMPLETED.id },
        createdAt: baseDate,
      },
    ];

    currentLocale = 'en';
    const enHtml = renderToStaticMarkup(
      <ClientTimeline
        clientId={CLIENT_ID}
        locale="en"
        studioTimezone="Europe/Berlin"
        initialItems={items}
      />,
    );
    expect(enHtml).toContain('Questionnaire sent');
    expect(enHtml).toContain('Questionnaire submitted');
    expect(enHtml).toContain('Questionnaire reopened');
    expect(enHtml).toContain('aria-hidden="true"');

    currentLocale = 'de';
    const deHtml = renderToStaticMarkup(
      <ClientTimeline
        clientId={CLIENT_ID}
        locale="de"
        studioTimezone="Europe/Berlin"
        initialItems={items}
      />,
    );
    expect(deHtml).toContain('Fragebogen gesendet');
    expect(deHtml).toContain('Fragebogen eingereicht');
    expect(deHtml).toContain('Fragebogen wieder geöffnet');
    expect(deHtml).toContain('aria-hidden="true"');
  });
});
