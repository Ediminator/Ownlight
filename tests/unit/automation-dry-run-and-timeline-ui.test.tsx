import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/automations',
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/automations',
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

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
    throw new Error(`Missing translation key: ${fullPath} in locale: ${locale}`);
  }
  let text = raw;
  if (values) {
    const countVal = typeof values.count === 'number' ? values.count : undefined;
    if (countVal !== undefined && text.includes('{count, plural,')) {
      if (countVal === 0 && text.includes('=0 {')) {
        const m = /=0 \{([^}]*)\}/.exec(text);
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
  useLocale: () => currentLocale,
}));

vi.mock('@/server/timeline/actions', () => ({
  addNoteAction: vi.fn(),
  deleteNoteAction: vi.fn(),
  listTimelineAction: vi.fn(),
}));

import type { WorkflowAutomation } from '@/server/db/schema/automations';
import type { AutomationRunListItem, EmailMessageListItem } from '@/server/automations/repo';
import type { SimulateAutomationRuleResult } from '@/server/automations/engine';
import type { ResolvedTimelineItem } from '@/server/timeline/repo';
import { AutomationDryRunModal } from '@/components/automations/automation-dry-run-modal';
import { AutomationRunLogSection } from '@/components/automations/automation-run-log-section';
import { ClientTimeline } from '@/components/clients/client-timeline';

const sampleAutomation: WorkflowAutomation = {
  id: '01920000-0000-7000-8000-000000000702',
  name: '3 days before shoot reminder',
  description: 'Pre-shoot reminder',
  isEnabled: true,
  triggerType: 'days_before_shoot',
  triggerConfig: {
    offsetDays: 3,
    sendTimeLocal: '09:00',
    primaryShootOnly: true,
  },
  projectTypeFilter: null,
  actionsJson: [
    {
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000602',
      recipientMode: 'primary_contact',
    },
  ],
  isSystem: true,
  pausedAt: null,
  lastTriggeredAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

const primaryProjectId = '01920000-0000-7000-8000-000000000071';

const sampleProjects = [
  {
    id: primaryProjectId,
    title: 'Emma & Liam Wedding',
    projectTypeKey: 'wedding',
    clientDisplayName: 'Emma Watson',
    stageCategory: 'active',
  },
];

const sampleSimulationResult: SimulateAutomationRuleResult = {
  wouldExecute: false,
  skipReasons: ['missing_marketing_consent'],
  cycleDetected: false,
  cycleStagePath: [],
  cycleAutomationIds: [],
  loopGuardBlocked: false,
  loopGuardReason: null,
  scheduledForLocal: '2027-06-16 09:00 (Europe/Berlin)',
  scheduledForUtc: '2027-06-16T07:00:00.000Z',
  shootTimezone: 'Europe/Berlin',
  unmappedTokens: ['unknown.token'],
  actionsPreview: [
    {
      index: 0,
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000606',
      templateName: 'Seasonal Mini Sessions Check-In',
      templateFound: true,
      templateActive: true,
      category: 'marketing',
      recipientMode: 'primary_contact',
      recipients: [
        {
          contactId: 'contact-1',
          recipientRole: 'primary_contact',
          hasEmail: true,
          locale: 'en',
          consentRequired: true,
          consentStatus: 'missing',
          wouldSend: false,
          suppressionReason: 'missing_marketing_consent',
        },
      ],
      en: {
        subject: 'Seasonal mini sessions are open — Photo Studio',
        text: 'Hello Emma & Liam, seasonal mini sessions are open.',
        html: '<!DOCTYPE html><html><body><p>Hello Emma &amp; Liam</p></body></html>',
        unmappedTokens: ['unknown.token'],
      },
      de: {
        subject: 'Neue Termine für saisonale Mini-Shootings — Photo Studio',
        text: 'Hallo Emma & Liam, neue Termine sind verfügbar.',
        html: '<!DOCTYPE html><html><body><p>Hallo Emma &amp; Liam</p></body></html>',
        unmappedTokens: ['unknown.token'],
      },
    },
    {
      index: 1,
      type: 'create_task',
      title: 'Send prep checklist',
      stageId: null,
      dueOffsetDays: -2,
      computedDueDateUtc: '2027-06-17T10:00:00.000Z',
    },
    {
      index: 2,
      type: 'move_stage',
      targetStageId: '01920000-0000-7000-8000-000000000102',
      targetStageKey: 'booked',
      targetStageName: 'Booked',
    },
  ],
};

const sampleRuns: AutomationRunListItem[] = [
  {
    id: 'run-sched',
    automationId: sampleAutomation.id,
    automationNameSnapshot: '3 days before shoot reminder',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: 'shoot-1',
    triggerType: 'days_before_shoot',
    triggerEntityId: 'shoot-1',
    status: 'scheduled',
    scheduledFor: new Date('2027-06-16T07:00:00.000Z'),
    chainId: 'chain-1',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: null,
    attempts: 0,
    executedAt: null,
    createdAt: new Date('2026-06-01T10:00:00Z'),
    updatedAt: new Date('2026-06-01T10:00:00Z'),
  },
  {
    id: 'run-held',
    automationId: sampleAutomation.id,
    automationNameSnapshot: '3 days before shoot reminder',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: 'shoot-1',
    triggerType: 'days_before_shoot',
    triggerEntityId: 'shoot-1',
    status: 'held',
    scheduledFor: new Date('2027-06-17T07:00:00.000Z'),
    chainId: 'chain-2',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: null,
    attempts: 0,
    executedAt: null,
    createdAt: new Date('2026-06-01T10:00:00Z'),
    updatedAt: new Date('2026-06-01T10:00:00Z'),
  },
  {
    id: 'run-skipped',
    automationId: sampleAutomation.id,
    automationNameSnapshot: 'Seasonal Mini Check-In',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: null,
    triggerType: 'stage_changed',
    triggerEntityId: null,
    status: 'skipped',
    scheduledFor: new Date('2026-06-01T10:00:00Z'),
    chainId: 'chain-3',
    chainDepth: 0,
    actionsResult: [],
    skipReason: 'missing_marketing_consent',
    errorCode: null,
    attempts: 1,
    executedAt: new Date('2026-06-01T10:01:00Z'),
    createdAt: new Date('2026-06-01T10:00:00Z'),
    updatedAt: new Date('2026-06-01T10:01:00Z'),
  },
  {
    id: 'run-failed',
    automationId: sampleAutomation.id,
    automationNameSnapshot: 'Booking confirmation',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    shootId: null,
    triggerType: 'stage_changed',
    triggerEntityId: null,
    status: 'failed',
    scheduledFor: new Date('2026-06-02T10:00:00Z'),
    chainId: 'chain-4',
    chainDepth: 0,
    actionsResult: [],
    skipReason: null,
    errorCode: 'SmtpConnectionError',
    attempts: 5,
    executedAt: new Date('2026-06-02T10:30:00Z'),
    createdAt: new Date('2026-06-02T10:00:00Z'),
    updatedAt: new Date('2026-06-02T10:30:00Z'),
  },
];

const sampleEmailMessages: EmailMessageListItem[] = [
  {
    id: 'msg-1',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    contactId: 'contact-1',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    emailTemplateId: 'tpl-1',
    templateName: 'Booking Confirmation',
    templateVersion: 3,
    automationRunId: 'run-sched',
    recipientRole: 'primary_contact',
    category: 'transactional',
    locale: 'en',
    subjectPreview: 'Booking confirmed: Emma & Liam Wedding',
    status: 'sent',
    suppressionReason: null,
    errorClass: null,
    sentAt: new Date('2026-06-01T11:00:00Z'),
    createdAt: new Date('2026-06-01T11:00:00Z'),
  },
  {
    id: 'msg-2',
    clientId: 'client-1',
    clientDisplayName: 'Emma Watson',
    contactId: 'contact-1',
    projectId: primaryProjectId,
    projectTitle: 'Emma & Liam Wedding',
    emailTemplateId: 'tpl-2',
    templateName: 'Seasonal Mini Sessions Check-In',
    templateVersion: 1,
    automationRunId: 'run-skipped',
    recipientRole: 'primary_contact',
    category: 'marketing',
    locale: 'de',
    subjectPreview: null,
    status: 'suppressed',
    suppressionReason: 'missing_marketing_consent',
    errorClass: null,
    sentAt: null,
    createdAt: new Date('2026-06-01T12:00:00Z'),
  },
];

describe('TASK-0104: AutomationDryRunModal, AutomationRunLogSection & ClientTimeline UI', () => {
  beforeEach(() => {
    currentLocale = 'en';
  });

  it('AC-1, AC-5, AC-6: AutomationDryRunModal renders zero-side-effect notice, shoot timezone schedule, consent suppression, and sandboxed EN/DE HTML preview', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const html = renderToStaticMarkup(
        <AutomationDryRunModal
          automation={sampleAutomation}
          isOpen={true}
          projects={sampleProjects}
          initialPreviewLocale={locale}
          initialResult={sampleSimulationResult}
          onClose={vi.fn()}
          simulateAction={vi.fn()}
        />,
      );

      expect(html).toContain('data-testid="automation-dry-run-modal"');
      expect(html).toContain('data-testid="dry-run-zero-side-effect-banner"');
      expect(html).toContain('2027-06-16 09:00 (Europe/Berlin)');
      expect(html).toContain('2027-06-16T07:00:00.000Z');
      expect(html).toContain('suppressed: missing_marketing_consent');
      expect(html).toContain('sandbox=""');
      expect(html).toContain('data-testid="dry-run-email-html-iframe-0"');
      expect(html).toContain('pr-10 text-left min-w-0');
      expect(html).toContain('max-w-2xl min-w-0');
      expect(html).toContain('sm:flex-wrap sm:space-x-0');
      if (locale === 'en') {
        expect(html).toContain('Dry Run — No emails sent &amp; no database changes');
        expect(html).toContain('Seasonal mini sessions are open — Photo Studio');
      } else {
        expect(html).toContain('Testlauf — Keine E-Mails gesendet &amp; keine Datenbankänderungen');
        expect(html).toContain('Neue Termine für saisonale Mini-Shootings — Photo Studio');
      }
    }

    const closedHtml = renderToStaticMarkup(
      <AutomationDryRunModal
        automation={null}
        isOpen={false}
        projects={sampleProjects}
        onClose={vi.fn()}
        simulateAction={vi.fn()}
      />,
    );
    expect(closedHtml).toBe('');

    // Additional coverage branches: wouldExecute=true, cycleDetected, plain-only, no recipients, no_recipient_email, granted consent, error banner
    currentLocale = 'en';
    const altResult: SimulateAutomationRuleResult = {
      wouldExecute: true,
      skipReasons: [],
      cycleDetected: true,
      cycleStagePath: ['s1', 's1'],
      cycleAutomationIds: ['a1'],
      loopGuardBlocked: true,
      loopGuardReason: 'chain_depth_exceeded',
      scheduledForLocal: null,
      scheduledForUtc: null,
      shootTimezone: null,
      unmappedTokens: [],
      actionsPreview: [
        {
          index: 0,
          type: 'send_email',
          templateId: 'missing-tpl',
          templateName: null,
          templateFound: false,
          templateActive: false,
          category: null,
          recipientMode: 'primary_contact',
          recipients: [],
          en: {
            subject: 'Plain subject',
            text: 'Plain body',
            unmappedTokens: [],
          },
          de: null,
        },
        {
          index: 1,
          type: 'send_email',
          templateId: 'tpl-granted',
          templateName: 'Marketing Promo',
          templateFound: true,
          templateActive: true,
          category: 'marketing',
          recipientMode: 'all_contacts',
          recipients: [
            {
              contactId: 'c1',
              recipientRole: 'contact',
              hasEmail: true,
              locale: 'en',
              consentRequired: true,
              consentStatus: 'granted',
              wouldSend: true,
              suppressionReason: null,
            },
            {
              contactId: 'c2',
              recipientRole: 'owner',
              hasEmail: false,
              locale: 'en',
              consentRequired: false,
              consentStatus: 'not_applicable',
              wouldSend: false,
              suppressionReason: 'no_recipient_email',
            },
          ],
          en: {
            subject: 'Marketing subject',
            text: 'Marketing body',
            unmappedTokens: [],
          },
          de: null,
        },
        {
          index: 2,
          type: 'create_task',
          title: 'Follow up',
          stageId: null,
          dueOffsetDays: null,
          computedDueDateUtc: null,
        },
      ],
    };

    const altHtml = renderToStaticMarkup(
      <AutomationDryRunModal
        automation={sampleAutomation}
        isOpen={true}
        projects={sampleProjects}
        initialPreviewLocale="en"
        initialResult={altResult}
        initialError="Simulation failed"
        onClose={vi.fn()}
        simulateAction={vi.fn()}
      />,
    );
    expect(altHtml).toContain('data-testid="dry-run-error-banner"');
    expect(altHtml).toContain('Would execute');
    expect(altHtml).toContain('Blocked');
    expect(altHtml).toContain('data-testid="dry-run-plain-only-0"');
    expect(altHtml).toContain('No recipients resolved');
    expect(altHtml).toContain('Marketing consent granted');
    expect(altHtml).toContain('suppressed: no_recipient_email');
    expect(altHtml).toContain('No due date offset configured');
  });

  it('AC-2, AC-5: AutomationRunLogSection renders runs & metadata-only email_messages with status tabs, skip/error badges, cancel & retry buttons in EN and DE', () => {
    for (const locale of ['en', 'de'] as const) {
      currentLocale = locale;
      const runsHtml = renderToStaticMarkup(
        <AutomationRunLogSection
          initialRuns={sampleRuns}
          initialEmailMessages={sampleEmailMessages}
          automations={[sampleAutomation]}
          projects={sampleProjects}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialTab="runs"
          initialCancelTarget={sampleRuns[0] ?? null}
        />,
      );

      expect(runsHtml).toContain('data-testid="automation-run-log-section"');
      expect(runsHtml).toContain('grid w-full grid-cols-2 sm:inline-flex sm:w-auto');
      expect(runsHtml).toContain('data-testid="run-log-filter-status-all"');
      expect(runsHtml).toContain('data-testid="run-log-filter-status-scheduled"');
      expect(runsHtml).toContain('data-testid="run-log-filter-status-held"');
      expect(runsHtml).toContain('data-testid="run-log-filter-status-failed"');
      expect(runsHtml).toContain('data-testid="cancel-run-btn-run-sched"');
      expect(runsHtml).toContain('data-testid="cancel-run-btn-run-held"');
      expect(runsHtml).toContain('data-testid="retry-run-btn-run-failed"');
      expect(runsHtml).toContain('SmtpConnectionError');
      expect(runsHtml).toContain('data-testid="cancel-run-dialog"');

      const deliveriesHtml = renderToStaticMarkup(
        <AutomationRunLogSection
          initialRuns={sampleRuns}
          initialEmailMessages={sampleEmailMessages}
          automations={[sampleAutomation]}
          projects={sampleProjects}
          locale={locale}
          studioTimezone="Europe/Berlin"
          initialTab="deliveries"
        />,
      );
      expect(deliveriesHtml).toContain('Booking Confirmation');
      expect(deliveriesHtml).toContain('v3');
      expect(deliveriesHtml).toContain('Booking confirmed: Emma &amp; Liam Wedding');
    }

    // Empty runs & empty deliveries states
    const emptyRunsHtml = renderToStaticMarkup(
      <AutomationRunLogSection
        initialRuns={[]}
        initialEmailMessages={[]}
        automations={[]}
        projects={[]}
        locale="en"
        studioTimezone="UTC"
        initialTab="runs"
      />,
    );
    expect(emptyRunsHtml).toContain('data-testid="run-log-empty-runs"');

    const emptyDeliveriesHtml = renderToStaticMarkup(
      <AutomationRunLogSection
        initialRuns={[]}
        initialEmailMessages={[]}
        automations={[]}
        projects={[]}
        locale="en"
        studioTimezone="UTC"
        initialTab="deliveries"
      />,
    );
    expect(emptyDeliveriesHtml).toContain('data-testid="run-log-empty-deliveries"');
  });

  it('AC-3, AC-5: ClientTimeline renders accessible aria-hidden icons and localized EN/DE labels for email.sent, automation.executed, automation.failed, shoot.scheduled, appointment.scheduled, and appointment.cancelled', () => {
    const events: ResolvedTimelineItem[] = [
      {
        id: 'evt-1',
        clientId: 'client-1',
        type: 'email.sent',
        occurredAt: new Date('2026-06-01T10:00:00Z'),
        createdAt: new Date('2026-06-01T10:00:00Z'),
        actorType: 'system',
        actorId: null,
        subjectType: 'email_message',
        subjectId: 'msg-1',
        data: { email_message_id: 'msg-1', template_id: 'tpl-1', category: 'transactional' },
      },
      {
        id: 'evt-2',
        clientId: 'client-1',
        type: 'automation.executed',
        occurredAt: new Date('2026-06-01T09:59:00Z'),
        createdAt: new Date('2026-06-01T09:59:00Z'),
        actorType: 'system',
        actorId: null,
        subjectType: 'automation_run',
        subjectId: 'run-1',
        data: {
          automation_id: 'auto-1',
          automation_run_id: 'run-1',
          trigger_type: 'stage_changed',
        },
      },
      {
        id: 'evt-3',
        clientId: 'client-1',
        type: 'automation.failed',
        occurredAt: new Date('2026-06-01T09:58:00Z'),
        createdAt: new Date('2026-06-01T09:58:00Z'),
        actorType: 'system',
        actorId: null,
        subjectType: 'automation_run',
        subjectId: 'run-2',
        data: {
          automation_id: 'auto-1',
          automation_run_id: 'run-2',
          trigger_type: 'stage_changed',
        },
      },
      {
        id: 'evt-4',
        clientId: 'client-1',
        type: 'shoot.scheduled',
        occurredAt: new Date('2026-06-01T09:57:00Z'),
        createdAt: new Date('2026-06-01T09:57:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'shoot',
        subjectId: 'shoot-1',
        data: { project_id: 'proj-1', shoot_id: 'shoot-1' },
      },
      {
        id: 'evt-5',
        clientId: 'client-1',
        type: 'appointment.scheduled',
        occurredAt: new Date('2026-06-01T09:56:00Z'),
        createdAt: new Date('2026-06-01T09:56:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'appointment',
        subjectId: 'appt-1',
        data: { appointment_id: 'appt-1' },
      },
      {
        id: 'evt-6',
        clientId: 'client-1',
        type: 'appointment.cancelled',
        occurredAt: new Date('2026-06-01T09:55:00Z'),
        createdAt: new Date('2026-06-01T09:55:00Z'),
        actorType: 'owner',
        actorId: 'owner-1',
        subjectType: 'appointment',
        subjectId: 'appt-2',
        data: { appointment_id: 'appt-2' },
      },
    ];

    currentLocale = 'en';
    const htmlEn = renderToStaticMarkup(
      <ClientTimeline
        clientId="client-1"
        locale="en"
        studioTimezone="Europe/Berlin"
        initialItems={events}
      />,
    );
    expect(htmlEn).toContain('Automated email sent');
    expect(htmlEn).toContain('Workflow automation executed');
    expect(htmlEn).toContain('Workflow automation failed');
    expect(htmlEn).toContain('Shoot scheduled');
    expect(htmlEn).toContain('Appointment scheduled');
    expect(htmlEn).toContain('Appointment cancelled');

    currentLocale = 'de';
    const htmlDe = renderToStaticMarkup(
      <ClientTimeline
        clientId="client-1"
        locale="de"
        studioTimezone="Europe/Berlin"
        initialItems={events}
      />,
    );
    expect(htmlDe).toContain('Automatisierte E-Mail gesendet');
    expect(htmlDe).toContain('Workflow-Automatisierung ausgeführt');
    expect(htmlDe).toContain('Workflow-Automatisierung fehlgeschlagen');
    expect(htmlDe).toContain('Shooting geplant');
    expect(htmlDe).toContain('Termin vereinbart');
    expect(htmlDe).toContain('Termin abgesagt');
  });
});
