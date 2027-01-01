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

vi.mock('@/server/portal/actions', () => ({
  getOrCreatePortalLinkAction: vi.fn(),
  rotatePortalLinkAction: vi.fn(),
  revokePortalLinkAction: vi.fn(),
  updatePortalLinkSettingsAction: vi.fn(),
  sendPortalInviteAction: vi.fn(),
  sendOwnerPortalMessageAction: vi.fn(),
  markPortalMessagesReadByOwnerAction: vi.fn(),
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

function translateStrict(
  locale: 'en' | 'de',
  namespace: string | undefined,
  key: string,
  values?: Record<string, unknown>,
): string {
  const messages = locale === 'de' ? deMessages : enMessages;
  const fullPath = namespace ? `${namespace}.${key}` : key;
  const raw = getNestedValue(messages, fullPath);
  if (typeof raw !== 'string') {
    throw new Error(`Missing translation key: "${fullPath}" for locale "${locale}"`);
  }
  let text = raw;
  if (values) {
    const countVal = typeof values.count === 'number' ? values.count : undefined;
    if (countVal !== undefined && text.includes('{count, plural,')) {
      if (countVal === 0 && text.includes('=0 {')) {
        const m = /=0 \{([^}]*)\}/.exec(text);
        if (m?.[1]) return m[1].replaceAll('#', String(countVal));
      }
      if (countVal === 1 && text.includes('=1 {')) {
        const m = /=1 \{([^}]*)\}/.exec(text);
        if (m?.[1]) return m[1].replaceAll('#', String(countVal));
      }
      if (countVal === 1 && text.includes('one {')) {
        const m = /one \{([^}]*)\}/.exec(text);
        if (m?.[1]) return m[1].replaceAll('#', String(countVal));
      }
      const otherM = /other \{([^}]*)\}/.exec(text);
      if (otherM?.[1]) return otherM[1].replaceAll('#', String(countVal));
    }
    for (const [vKey, vVal] of Object.entries(values)) {
      text = text.replaceAll(`{${vKey}}`, String(vVal));
    }
  }
  return text;
}

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) =>
    translateStrict(currentLocale, namespace, key, values),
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

import { PortalLinkManagerCard } from '@/components/projects/portal-link-manager-card';
import { PortalMessagesPanel } from '@/components/projects/portal-messages-panel';
import { ProjectDetailView } from '@/components/projects/project-detail-view';
import { ClientTimeline } from '@/components/clients/client-timeline';
import {
  createPortalLinkManagerController,
  createPortalMessagesController,
} from '@/components/projects/portal-tab-helpers';
import type {
  ProjectDetailData,
  ProjectDetailPortalLink,
  ProjectDetailPortalMessage,
} from '@/server/projects/service';
import type { ResolvedTimelineItem } from '@/server/timeline/repo';

const PROJECT_ID = '01920000-0000-7000-8000-000000000071';
const CLIENT_ID = '01920000-0000-7000-8000-000000000081';

const ACTIVE_LINK: ProjectDetailPortalLink = {
  id: '01920000-0000-7000-8000-000000000901',
  projectId: PROJECT_ID,
  clientId: CLIENT_ID,
  isEnabled: true,
  magicLinkEnabled: true,
  status: 'active',
  expiresAt: new Date('2027-08-01T00:00:00Z'),
  revokedAt: null,
  lastAccessedAt: new Date('2027-05-10T09:15:00Z'),
  lastInvitedAt: new Date('2027-05-01T14:30:00Z'),
  portalUrl: '/portal/test-active-token-123',
  createdAt: new Date('2027-05-01T14:00:00Z'),
  updatedAt: new Date('2027-05-10T09:15:00Z'),
};

const REVOKED_LINK: ProjectDetailPortalLink = {
  ...ACTIVE_LINK,
  isEnabled: false,
  status: 'revoked',
  revokedAt: new Date('2027-05-12T11:00:00Z'),
  portalUrl: null,
};

const MESSAGES: ProjectDetailPortalMessage[] = [
  {
    id: '01920000-0000-7000-8000-000000000911',
    projectId: PROJECT_ID,
    clientId: CLIENT_ID,
    authorRole: 'client',
    contactId: 'contact-1',
    body: 'Hello! Can we schedule golden hour portraits? <script>alert(1)</script>',
    readByOwnerAt: null,
    readByClientAt: new Date('2027-05-10T10:00:00Z'),
    createdAt: new Date('2027-05-10T10:00:00Z'),
  },
  {
    id: '01920000-0000-7000-8000-000000000912',
    projectId: PROJECT_ID,
    clientId: CLIENT_ID,
    authorRole: 'owner',
    contactId: null,
    body: 'Yes! Sunset is at 20:15.',
    readByOwnerAt: new Date('2027-05-10T10:05:00Z'),
    readByClientAt: null,
    createdAt: new Date('2027-05-10T10:05:00Z'),
  },
];

const BASE_PROJECT_DETAIL: ProjectDetailData = {
  project: {
    id: PROJECT_ID,
    clientId: CLIENT_ID,
    leadId: null,
    title: 'Emma & Liam Wedding',
    projectTypeKey: 'wedding',
    stageId: '01920000-0000-7000-8000-000000000001',
    priceMinor: 250000,
    currency: 'EUR',
    notes: null,
    lastActivityAt: new Date('2027-05-10T10:05:00Z'),
    primaryShootStartsAt: new Date('2027-06-19T10:00:00Z'),
    primaryShootTimezone: 'Europe/Berlin',
    createdAt: new Date('2027-05-01T00:00:00Z'),
    updatedAt: new Date('2027-05-10T10:05:00Z'),
  },
  client: {
    id: CLIENT_ID,
    displayName: 'Emma Watson',
    email: 'emma@example.org',
    phone: '+49 30 000000',
  },
  stages: [
    {
      id: '01920000-0000-7000-8000-000000000001',
      key: 'inquiry',
      name: 'Inquiry',
      position: 1,
      color: '#6366f1',
      category: 'inquiry',
      isSystem: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
  currentStage: {
    id: '01920000-0000-7000-8000-000000000001',
    key: 'inquiry',
    name: 'Inquiry',
    position: 1,
    color: '#6366f1',
    category: 'inquiry',
    isSystem: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  shoots: [],
  locations: [],
  timelineItems: [],
  participants: [],
  tasks: [],
  clientContacts: [],
  proposals: [],
  contracts: [],
  questionnaires: [],
  portalLink: ACTIVE_LINK,
  portalMessages: MESSAGES,
  unreadPortalMessagesCount: 1,
};

describe('TASK-0112: Project Portal Tab & ClientTimeline E9 UI Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
  });

  it('AC-1: ProjectDetailView renders the Portal tab with accessible unread badge in EN and DE', () => {
    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(
      <ProjectDetailView initialData={BASE_PROJECT_DETAIL} locale="en" />,
    );
    expect(htmlEn).toContain('data-testid="tab-portal"');
    expect(htmlEn).toContain('Portal');
    expect(htmlEn).toContain('data-testid="tab-portal-unread-badge"');
    expect(htmlEn).toContain('unread message');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <ProjectDetailView initialData={BASE_PROJECT_DETAIL} locale="de" />,
    );
    expect(htmlDe).toContain('data-testid="tab-portal"');
    expect(htmlDe).toContain('Kundenportal');
    expect(htmlDe).toContain('data-testid="tab-portal-unread-badge"');
  });

  it('AC-1, AC-2: PortalLinkManagerCard renders uncreated, active, revoked states and open Rotate/Revoke dialogs in EN and DE', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;

      const uncreatedHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={null}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(uncreatedHtml).toContain('data-testid="portal-link-manager-card"');
      expect(uncreatedHtml).toContain('data-testid="portal-create-link-btn"');

      const activeHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={ACTIVE_LINK}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(activeHtml).toContain('data-testid="portal-link-url-input"');
      expect(activeHtml).toContain('/portal/test-active-token-123');
      expect(activeHtml).toContain('data-testid="portal-copy-link-btn"');
      expect(activeHtml).toContain('data-testid="portal-send-invite-btn"');
      expect(activeHtml).toContain('data-testid="portal-rotate-link-btn"');
      expect(activeHtml).toContain('data-testid="portal-revoke-link-btn"');
      expect(activeHtml).toContain('data-testid="portal-magic-link-checkbox"');
      expect(activeHtml).toContain('data-testid="portal-expiry-select"');

      const revokedHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={REVOKED_LINK}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(revokedHtml).not.toContain('/portal/test-active-token-123');
      expect(revokedHtml).not.toContain('data-testid="portal-link-url-input"');
      expect(revokedHtml).toContain('data-testid="portal-link-unavailable-notice"');

      const disabledHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={{
            ...ACTIVE_LINK,
            isEnabled: false,
            status: 'disabled',
            portalUrl: null,
            lastAccessedAt: null,
            lastInvitedAt: null,
            expiresAt: null,
          }}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(disabledHtml).toContain('data-testid="portal-link-unavailable-notice"');

      const expiredHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={{
            ...ACTIVE_LINK,
            status: 'expired',
            expiresAt: new Date('2020-01-01T00:00:00Z'),
            portalUrl: null,
          }}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(expiredHtml).toContain('data-testid="portal-link-unavailable-notice"');
      expect(expiredHtml).toContain('data-testid="portal-expiry-date-input"');

      const rotateOpenHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={ACTIVE_LINK}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialRotateDialogOpen={true}
        />,
      );
      expect(rotateOpenHtml).toContain('data-testid="portal-rotate-dialog"');
      expect(rotateOpenHtml).toContain('data-testid="portal-rotate-confirm-btn"');

      const revokeOpenHtml = renderToStaticMarkup(
        <PortalLinkManagerCard
          projectId={PROJECT_ID}
          initialLink={ACTIVE_LINK}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialRevokeDialogOpen={true}
        />,
      );
      expect(revokeOpenHtml).toContain('data-testid="portal-revoke-dialog"');
      expect(revokeOpenHtml).toContain('data-testid="portal-revoke-confirm-btn"');
    }
  });

  it('AC-3: PortalMessagesPanel renders plain-text messages safely (escapes <script>alert(1)</script>) and validates >4000 chars', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const html = renderToStaticMarkup(
        <PortalMessagesPanel
          projectId={PROJECT_ID}
          initialMessages={MESSAGES}
          locale={locale}
          studioTimezone="Europe/Berlin"
        />,
      );
      expect(html).toContain('data-testid="portal-messages-panel"');
      expect(html).toContain('data-testid="portal-messages-unread-badge"');
      expect(html).toContain('data-testid="portal-mark-read-btn"');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>alert(1)</script>');

      const overLimitHtml = renderToStaticMarkup(
        <PortalMessagesPanel
          projectId={PROJECT_ID}
          initialMessages={[]}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialDraftBody={'x'.repeat(4001)}
        />,
      );
      expect(overLimitHtml).toContain('data-testid="portal-message-error"');
      expect(overLimitHtml).toContain('aria-invalid="true"');
      expect(overLimitHtml).toContain('role="alert"');
    }
  });

  it('AC-4: ClientTimeline renders all 4 E9 portal events with aria-hidden icons and localized labels in EN and DE', () => {
    const e9Events: ResolvedTimelineItem[] = [
      {
        id: 'evt-portal-1',
        clientId: CLIENT_ID,
        type: 'portal.access_sent',
        occurredAt: new Date('2027-05-01T14:30:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'portal_link',
        subjectId: 'link-1',
        data: { portal_link_id: 'link-1' },
        createdAt: new Date('2027-05-01T14:30:00Z'),
      },
      {
        id: 'evt-portal-2',
        clientId: CLIENT_ID,
        type: 'portal.link_revoked',
        occurredAt: new Date('2027-05-02T14:30:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'portal_link',
        subjectId: 'link-1',
        data: { portal_link_id: 'link-1' },
        createdAt: new Date('2027-05-02T14:30:00Z'),
      },
      {
        id: 'evt-portal-3',
        clientId: CLIENT_ID,
        type: 'portal.message_received',
        occurredAt: new Date('2027-05-03T14:30:00Z'),
        actorType: 'client',
        actorId: 'contact-1',
        subjectType: 'portal_message',
        subjectId: 'msg-1',
        data: { portal_message_id: 'msg-1', project_id: PROJECT_ID },
        createdAt: new Date('2027-05-03T14:30:00Z'),
      },
      {
        id: 'evt-portal-4',
        clientId: CLIENT_ID,
        type: 'portal.message_sent',
        occurredAt: new Date('2027-05-04T14:30:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'portal_message',
        subjectId: 'msg-2',
        data: { portal_message_id: 'msg-2', project_id: PROJECT_ID },
        createdAt: new Date('2027-05-04T14:30:00Z'),
      },
    ];

    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const html = renderToStaticMarkup(
        <ClientTimeline
          clientId={CLIENT_ID}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialItems={e9Events}
        />,
      );

      expect(html).toContain('data-event-type="portal.access_sent"');
      expect(html).toContain('data-event-type="portal.link_revoked"');
      expect(html).toContain('data-event-type="portal.message_received"');
      expect(html).toContain('data-event-type="portal.message_sent"');

      const msg = (locale === 'de' ? deMessages : enMessages).clients.timeline.events;
      expect(html).toContain(msg.portal_access_sent);
      expect(html).toContain(msg.portal_link_revoked);
      expect(html).toContain(msg.portal_message_received);
      expect(html).toContain(msg.portal_message_sent);
    }
  });

  it('AC-2, AC-3: portal link and message controllers handle actions, errors, and state transitions', async () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      translateStrict('en', 'projects.portal', key, values);
    const setLink = vi.fn();
    const setStatusMessage = vi.fn();
    const setErrorMessage = vi.fn();
    const setBusyAction = vi.fn();
    const setIsRotateOpen = vi.fn();
    const setIsRevokeOpen = vi.fn();
    const setExpiryPreset = vi.fn();
    const setCustomExpiryDate = vi.fn();
    const refresh = vi.fn();
    const router = { refresh };

    const linkActions = {
      createLink: vi.fn().mockResolvedValue({ success: true, data: ACTIVE_LINK }),
      rotateLink: vi.fn().mockResolvedValue({ success: true, data: ACTIVE_LINK }),
      revokeLink: vi.fn().mockResolvedValue({ success: true, data: REVOKED_LINK }),
      updateSettings: vi.fn().mockResolvedValue({ success: true, data: ACTIVE_LINK }),
      sendInvite: vi.fn().mockResolvedValue({
        success: true,
        data: { portalLinkId: ACTIVE_LINK.id, invitedAt: new Date() },
      }),
    };

    const linkController = createPortalLinkManagerController({
      projectId: PROJECT_ID,
      link: ACTIVE_LINK,
      fullPortalUrl: 'https://studio.example.org/portal/test-active-token-123',
      expiryPreset: '30',
      customExpiryDate: '2027-08-01',
      setLink,
      setStatusMessage,
      setErrorMessage,
      setBusyAction,
      setIsRotateOpen,
      setIsRevokeOpen,
      setExpiryPreset,
      setCustomExpiryDate,
      actions: linkActions,
      router,
      t,
    });

    linkController.handleCreateLinkClick();
    await linkController.handleCreateLink();
    expect(setLink).toHaveBeenCalled();

    linkController.handleSendInviteClick();
    await linkController.handleSendInvite();
    expect(setStatusMessage).toHaveBeenCalled();

    linkController.handleCopyLinkClick();
    await linkController.handleCopyLink(null);
    expect(setErrorMessage).toHaveBeenCalledWith(t('linkManager.copyError'));

    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    await linkController.handleCopyLink('https://studio.example.org/portal/tok');
    expect(setStatusMessage).toHaveBeenCalledWith(t('linkManager.linkCopiedStatus'));
    vi.unstubAllGlobals();

    linkController.handleOpenRotate();
    expect(setIsRotateOpen).toHaveBeenCalledWith(true);

    linkController.handleOpenRevoke();
    expect(setIsRevokeOpen).toHaveBeenCalledWith(true);

    await linkController.handleConfirmRotate();
    expect(setIsRotateOpen).toHaveBeenCalledWith(false);
    await linkController.handleConfirmRevoke();
    expect(setIsRevokeOpen).toHaveBeenCalledWith(false);

    linkController.handleMagicLinkToggle({
      target: { checked: false },
    } as React.ChangeEvent<HTMLInputElement>);
    await linkController.applyMagicLinkToggle(false);
    expect(linkActions.updateSettings).toHaveBeenCalledWith(PROJECT_ID, {
      magicLinkEnabled: false,
    });

    linkController.handleExpiryPresetChange({
      target: { value: '7' },
    } as React.ChangeEvent<HTMLSelectElement>);
    linkController.handleExpiryPresetChange({
      target: { value: 'custom' },
    } as React.ChangeEvent<HTMLSelectElement>);
    linkController.handleCustomDateChange({
      target: { value: '2027-09-01' },
    } as React.ChangeEvent<HTMLInputElement>);
    linkController.handleApplyCustomExpiry();

    // Error & rejection branches
    linkActions.createLink.mockResolvedValueOnce({
      success: false,
      code: 'FORBIDDEN',
      error: 'Denied',
    });
    await linkController.handleCreateLink();
    linkActions.createLink.mockRejectedValueOnce(new Error('network'));
    await linkController.handleCreateLink();

    linkActions.sendInvite.mockResolvedValueOnce({
      success: false,
      code: 'INVALID_STATUS',
      error: 'Revoked',
    });
    await linkController.handleSendInvite();
    linkActions.sendInvite.mockRejectedValueOnce(new Error('network'));
    await linkController.handleSendInvite();

    linkActions.rotateLink.mockResolvedValueOnce({
      success: false,
      code: 'NOT_FOUND',
      error: 'Missing',
    });
    await linkController.handleConfirmRotate();
    linkActions.rotateLink.mockRejectedValueOnce(new Error('network'));
    await linkController.handleConfirmRotate();

    linkActions.revokeLink.mockResolvedValueOnce({
      success: false,
      code: 'NOT_FOUND',
      error: 'Missing',
    });
    await linkController.handleConfirmRevoke();
    linkActions.revokeLink.mockRejectedValueOnce(new Error('network'));
    await linkController.handleConfirmRevoke();

    linkActions.updateSettings.mockResolvedValueOnce({
      success: false,
      code: 'RATE_LIMITED',
      error: 'Slow down',
    });
    await linkController.applyMagicLinkToggle(true);
    linkActions.updateSettings.mockRejectedValueOnce(new Error('network'));
    await linkController.applyMagicLinkToggle(true);

    // Null link & invalid custom date guard branches
    const nullLinkController = createPortalLinkManagerController({
      projectId: PROJECT_ID,
      link: null,
      fullPortalUrl: null,
      expiryPreset: 'custom',
      customExpiryDate: 'invalid',
      setLink,
      setStatusMessage,
      setErrorMessage,
      setBusyAction,
      setIsRotateOpen,
      setIsRevokeOpen,
      setExpiryPreset,
      setCustomExpiryDate,
      actions: linkActions,
      router,
      t,
    });
    await nullLinkController.applyMagicLinkToggle(true);
    nullLinkController.handleApplyCustomExpiry();

    // Invalid custom date with non-null link
    const invalidCustomCtrl = createPortalLinkManagerController({
      projectId: PROJECT_ID,
      link: ACTIVE_LINK,
      fullPortalUrl: null,
      expiryPreset: 'custom',
      customExpiryDate: 'not-a-date',
      setLink,
      setStatusMessage,
      setErrorMessage,
      setBusyAction,
      setIsRotateOpen,
      setIsRevokeOpen,
      setExpiryPreset,
      setCustomExpiryDate,
      actions: linkActions,
      router,
      t,
    });
    invalidCustomCtrl.handleApplyCustomExpiry();
    expect(setErrorMessage).toHaveBeenCalledWith(t('errors.VALIDATION_FAILED'));

    const setMessages = vi.fn();
    const setDraftBody = vi.fn();
    const setMsgError = vi.fn();
    const setMsgStatus = vi.fn();
    const setIsSending = vi.fn();
    const setIsMarkingRead = vi.fn();
    const onUnreadCountChange = vi.fn();

    const msgActions = {
      sendMessage: vi.fn().mockResolvedValue({
        success: true,
        data: {
          ...MESSAGES[1],
          id: 'msg-new',
          body: 'Hello client!',
        },
      }),
      markRead: vi.fn().mockResolvedValue({ success: true, data: { updatedCount: 1 } }),
    };

    const msgController = createPortalMessagesController({
      projectId: PROJECT_ID,
      messages: MESSAGES,
      draftBody: 'Hello client!',
      setMessages,
      setDraftBody,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      setIsMarkingRead,
      onUnreadCountChange,
      actions: msgActions,
      router,
      t,
    });

    msgController.handleDraftChange({
      target: { value: 'Updated draft' },
    } as React.ChangeEvent<HTMLTextAreaElement>);
    expect(setDraftBody).toHaveBeenCalledWith('Updated draft');

    msgController.handleFormSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    await msgController.handleSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent);
    expect(setMessages).toHaveBeenCalled();
    expect(setDraftBody).toHaveBeenCalledWith('');

    msgController.handleMarkAsReadClick();
    await msgController.handleMarkAsRead();
    expect(onUnreadCountChange).toHaveBeenCalledWith(0);

    // Message error & validation branches
    msgActions.sendMessage.mockResolvedValueOnce({
      success: false,
      code: 'RATE_LIMITED',
      error: 'Wait',
    });
    await msgController.handleSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent);
    msgActions.sendMessage.mockRejectedValueOnce(new Error('network'));
    await msgController.handleSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent);

    msgActions.markRead.mockResolvedValueOnce({
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'Auth',
    });
    await msgController.handleMarkAsRead();
    msgActions.markRead.mockRejectedValueOnce(new Error('network'));
    await msgController.handleMarkAsRead();

    const emptyMsgCtrl = createPortalMessagesController({
      projectId: PROJECT_ID,
      messages: MESSAGES,
      draftBody: '   ',
      setMessages,
      setDraftBody,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      setIsMarkingRead,
      actions: msgActions,
      router,
      t,
    });
    await emptyMsgCtrl.handleSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    expect(setMsgError).toHaveBeenCalledWith(t('messages.validationEmpty'));

    const longMsgCtrl = createPortalMessagesController({
      projectId: PROJECT_ID,
      messages: MESSAGES,
      draftBody: 'a'.repeat(4001),
      setMessages,
      setDraftBody,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      setIsMarkingRead,
      actions: msgActions,
      router,
      t,
    });
    await longMsgCtrl.handleSubmit({ preventDefault: vi.fn() } as unknown as React.SyntheticEvent);
    expect(setMsgError).toHaveBeenCalledWith(t('messages.validationTooLong', { max: 4000 }));
  });
});
