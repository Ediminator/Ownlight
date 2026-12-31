import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import middleware from '@/middleware';

vi.mock('server-only', () => ({}));

const mockRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mockRefresh }),
  usePathname: () => '/en/automations',
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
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

vi.mock('next-intl/server', () => ({
  getTranslations: vi
    .fn()
    .mockImplementation(({ locale, namespace }: { locale: 'en' | 'de'; namespace?: string }) =>
      Promise.resolve((key: string, values?: Record<string, unknown>) =>
        translateStrict(locale, namespace, key, values),
      ),
    ),
}));

const mockRequireOwner = vi.fn<() => Promise<unknown>>();
vi.mock('@/server/auth/guards', () => ({
  requireOwner: async (): Promise<unknown> => await mockRequireOwner(),
  ForbiddenError: class ForbiddenError extends Error {},
}));

const mockListAutomationsService = vi.fn<() => Promise<unknown[]>>();
const mockGetPendingCountsService = vi.fn<() => Promise<Record<string, number>>>();
const mockListAutomationRunsService = vi.fn<() => Promise<{ items: unknown[]; total: number }>>();
const mockListEmailMessagesService = vi.fn<() => Promise<{ items: unknown[]; total: number }>>();
const mockListAutomationProjectOptionsService = vi.fn<() => Promise<unknown[]>>();
const mockGetStudioSettings = vi.fn<() => Promise<{ timezone: string }>>();
const mockListEmailTemplates = vi.fn<() => Promise<unknown[]>>();
const mockGetPipelineStages = vi.fn<() => Promise<unknown[]>>();
const mockListContractTemplates = vi.fn<() => Promise<unknown[]>>();
const mockListQuestionnaireTemplates = vi.fn<() => Promise<unknown[]>>();

vi.mock('@/server/automations/service', () => ({
  listAutomationsService: async (): Promise<unknown[]> => await mockListAutomationsService(),
  getPendingAutomationRunCountsService: async (): Promise<Record<string, number>> =>
    await mockGetPendingCountsService(),
  listAutomationRunsService: async (): Promise<{ items: unknown[]; total: number }> =>
    await mockListAutomationRunsService(),
  listEmailMessagesService: async (): Promise<{ items: unknown[]; total: number }> =>
    await mockListEmailMessagesService(),
  listAutomationProjectOptionsService: async (): Promise<unknown[]> =>
    await mockListAutomationProjectOptionsService(),
}));

vi.mock('@/server/settings/repo', () => ({
  getStudioSettings: async (): Promise<{ timezone: string }> => await mockGetStudioSettings(),
}));

vi.mock('@/server/email/templates-repo', () => ({
  listEmailTemplates: async (): Promise<unknown[]> => await mockListEmailTemplates(),
}));

vi.mock('@/server/projects/stages', () => ({
  getPipelineStages: async (): Promise<unknown[]> => await mockGetPipelineStages(),
}));

vi.mock('@/server/contracts/template-repo', () => ({
  listContractTemplates: async (): Promise<unknown[]> => await mockListContractTemplates(),
}));

vi.mock('@/server/questionnaires/template-repo', () => ({
  listQuestionnaireTemplates: async (): Promise<unknown[]> =>
    await mockListQuestionnaireTemplates(),
}));

import type { WorkflowAutomation } from '@/server/db/schema/automations';
import { STARTER_WORKFLOW_AUTOMATIONS } from '@/server/db/seeds/automations';
import AutomationsPage from '@/app/[locale]/automations/page';
import { AutomationsList } from '@/components/automations/automations-list';
import { AutomationRuleModal } from '@/components/automations/automation-rule-modal';
import type {
  AutomationStageOption,
  AutomationEmailTemplateOption,
  AutomationTemplateOption,
} from '@/components/automations/automations-helpers';

const stages: AutomationStageOption[] = [
  { id: '01920000-0000-7000-8000-000000000101', key: 'inquiry', name: 'Inquiry' },
  { id: '01920000-0000-7000-8000-000000000102', key: 'booked', name: 'Booked' },
  { id: '01920000-0000-7000-8000-000000000103', key: 'delivered', name: 'Delivered' },
];

const emailTemplates: AutomationEmailTemplateOption[] = [
  {
    id: '01920000-0000-7000-8000-000000000601',
    name: 'Booking Confirmation',
    slug: 'booking-confirmation',
    category: 'transactional',
    isActive: true,
  },
];

const contractTemplates: AutomationTemplateOption[] = [
  { id: '01920000-0000-7000-8000-000000000301', name: 'Standard Wedding Contract' },
];

const questionnaireTemplates: AutomationTemplateOption[] = [
  { id: '01920000-0000-7000-8000-000000000401', name: 'Wedding Day Timeline' },
];

const stg0 = mustAt(stages, 0);
const stg1 = mustAt(stages, 1);
const stg2 = mustAt(stages, 2);
const cTpl0 = mustAt(contractTemplates, 0);
const qTpl0 = mustAt(questionnaireTemplates, 0);

const seededRules: WorkflowAutomation[] = STARTER_WORKFLOW_AUTOMATIONS.map((seed, idx) => ({
  id: seed.id,
  name: seed.name,
  description: seed.description,
  isEnabled: idx === 0,
  triggerType: seed.triggerType,
  triggerConfig:
    seed.triggerType === 'stage_changed'
      ? {
          fromStageId: null,
          toStageId:
            seed.stageKey === 'delivered'
              ? '01920000-0000-7000-8000-000000000103'
              : '01920000-0000-7000-8000-000000000102',
        }
      : {
          offsetDays: seed.offsetDays,
          sendTimeLocal: seed.sendTimeLocal,
          primaryShootOnly: seed.primaryShootOnly,
        },
  projectTypeFilter: seed.projectTypeFilter,
  actionsJson: [
    {
      type: 'send_email',
      templateId: '01920000-0000-7000-8000-000000000601',
      recipientMode: seed.recipientMode,
    },
  ],
  isSystem: seed.isSystem,
  pausedAt: idx === 0 ? null : new Date('2026-01-01T00:00:00Z'),
  lastTriggeredAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
}));

const seededRule0 = mustAt(seededRules, 0);
const seededRule1 = mustAt(seededRules, 1);

describe('TASK-0103: AutomationsPage, AutomationsList & AutomationRuleModal UI tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentLocale = 'en';
    mockRequireOwner.mockResolvedValue({
      user: { id: 'owner-1', role: 'owner', email: 'owner@example.com' },
    });
    mockListAutomationsService.mockResolvedValue(seededRules);
    mockGetPendingCountsService.mockResolvedValue({
      [seededRule0.id]: 3,
      [seededRule1.id]: 1,
    });
    mockListAutomationRunsService.mockResolvedValue({ items: [], total: 0 });
    mockListEmailMessagesService.mockResolvedValue({ items: [], total: 0 });
    mockListAutomationProjectOptionsService.mockResolvedValue([]);
    mockGetStudioSettings.mockResolvedValue({ timezone: 'Europe/Berlin' });
    mockListEmailTemplates.mockResolvedValue(emailTemplates);
    mockGetPipelineStages.mockResolvedValue(stages);
    mockListContractTemplates.mockResolvedValue(contractTemplates);
    mockListQuestionnaireTemplates.mockResolvedValue(questionnaireTemplates);
  });

  it('AC-1, AC-2, AC-6: AutomationsPage renders seeded rules with pending counts in EN & DE and redirects unauthenticated', async () => {
    currentLocale = 'en';
    const elEn = await AutomationsPage({ params: Promise.resolve({ locale: 'en' }) });
    const htmlEn = renderToStaticMarkup(elEn);
    expect(htmlEn).toContain('data-testid="automations-page"');
    expect(htmlEn).toContain('data-testid="automations-list-section"');
    expect(htmlEn).toContain('Booking confirmation');
    expect(htmlEn).toContain('3 pending');

    currentLocale = 'de';
    const elDe = await AutomationsPage({ params: Promise.resolve({ locale: 'de' }) });
    const htmlDe = renderToStaticMarkup(elDe);
    expect(htmlDe).toContain('Automatisierungen');
    expect(htmlDe).toContain('Neue Automatisierung');
    expect(htmlDe).toContain('3 ausstehend');

    mockRequireOwner.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    await expect(AutomationsPage({ params: Promise.resolve({ locale: 'en' }) })).rejects.toThrow(
      'REDIRECT:/en/sign-in?callbackUrl=/en/automations',
    );

    const mwEnRes = middleware(new NextRequest('http://localhost:3000/en/automations'));
    expect(mwEnRes.status).toBe(307);
    expect(mwEnRes.headers.get('location')).toContain(
      '/en/sign-in?callbackUrl=%2Fen%2Fautomations',
    );

    const mwDeRes = middleware(new NextRequest('http://localhost:3000/de/automations'));
    expect(mwDeRes.status).toBe(307);
    expect(mwDeRes.headers.get('location')).toContain(
      '/de/sign-in?callbackUrl=%2Fde%2Fautomations',
    );
  });

  it('AC-2, AC-5: AutomationsList renders active/paused badges, empty state, A5 pause/resume & cancel-pending & delete dialogs in EN and DE', () => {
    const activeRule = seededRule0;
    const pausedRule = seededRule1;

    currentLocale = 'en';
    const htmlPause = renderToStaticMarkup(
      <AutomationsList
        initialAutomations={seededRules}
        initialPendingCounts={{ [activeRule.id]: 2 }}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        initialToggleTarget={activeRule}
        initialCancelPendingTarget={activeRule}
        initialDeleteTarget={pausedRule}
        onDryRun={vi.fn()}
      />,
    );

    expect(htmlPause).toContain(`data-testid="automation-card-${activeRule.id}"`);
    expect(htmlPause).toContain(`data-testid="automation-status-${activeRule.id}"`);
    expect(htmlPause).toContain('data-testid="automation-toggle-dialog"');
    expect(htmlPause).toContain('held');
    expect(htmlPause).toContain('data-testid="automation-cancel-pending-dialog"');
    expect(htmlPause).toContain('data-testid="automation-delete-dialog"');
    expect(htmlPause).toContain(`data-testid="dry-run-automation-${activeRule.id}"`);
    // I1-U01 / I2-U01: All 3 confirmation dialogs reserve pr-10 text-left, max-w-lg min-w-0, and wrapping footers
    expect(htmlPause.match(/pr-10 text-left min-w-0/g)?.length).toBeGreaterThanOrEqual(3);
    expect(htmlPause.match(/max-w-lg min-w-0/g)?.length).toBeGreaterThanOrEqual(3);
    expect(htmlPause.match(/sm:flex-wrap sm:space-x-0/g)?.length).toBeGreaterThanOrEqual(3);
    // I1-U03: Trigger and actions summary pills wrap cleanly inside single inline text containers
    expect(htmlPause).toContain('inline-block rounded-md border border-border bg-muted/40');

    const htmlEmpty = renderToStaticMarkup(
      <AutomationsList
        initialAutomations={[]}
        initialPendingCounts={{}}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
      />,
    );
    expect(htmlEmpty).toContain('data-testid="automations-empty-state"');

    currentLocale = 'de';
    const htmlResumeDe = renderToStaticMarkup(
      <AutomationsList
        initialAutomations={[pausedRule]}
        initialPendingCounts={{ [pausedRule.id]: 1 }}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        initialToggleTarget={pausedRule}
      />,
    );
    expect(htmlResumeDe).toContain('Stale-Fenster');
    expect(htmlResumeDe).toContain('Pausiert');
  });

  it('AC-3, AC-4: AutomationRuleModal renders all 5 triggers, A3 document_signed note, 3 action types, validation errors, and CYCLE_DETECTED alert in EN & DE', () => {
    const activeRule = seededRule0;
    const shootRule = seededRule1;

    currentLocale = 'en';
    const htmlStageAndCycle = renderToStaticMarkup(
      <AutomationRuleModal
        rule={activeRule}
        isOpen={true}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        initialErrors={{
          name: 'Rule name is required.',
          form: 'Cycle detected (Booked → Booked): loop not allowed.',
        }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlStageAndCycle).toContain('data-testid="automation-rule-modal"');
    expect(htmlStageAndCycle).toContain('data-testid="automation-modal-error-banner"');
    expect(htmlStageAndCycle).toContain('Cycle detected (Booked → Booked)');
    expect(htmlStageAndCycle).toContain('aria-invalid="true"');

    const htmlShoot = renderToStaticMarkup(
      <AutomationRuleModal
        rule={shootRule}
        isOpen={true}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlShoot).toContain('shoot.timezone');
    expect(htmlShoot).toContain('data-testid="automation-offset-days-input"');
    expect(htmlShoot).toContain('data-testid="automation-send-time-input"');
    expect(htmlShoot).toContain('data-testid="automation-primary-shoot-only-checkbox"');

    const docSignedRule: WorkflowAutomation = {
      ...activeRule,
      triggerType: 'document_signed',
      triggerConfig: { contractTemplateId: cTpl0.id },
      actionsJson: [
        { type: 'create_task', title: 'Archive signed contract', stageId: null, dueOffsetDays: 1 },
        { type: 'move_stage', targetStageId: stg2.id },
      ],
    };

    currentLocale = 'de';
    const htmlDocSignedDe = renderToStaticMarkup(
      <AutomationRuleModal
        rule={docSignedRule}
        isOpen={true}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlDocSignedDe).toContain('data-testid="automation-document-signed-note"');
    expect(htmlDocSignedDe).toContain('status === &#x27;signed&#x27;');
    expect(htmlDocSignedDe).toContain('data-testid="automation-action-task-title-0"');
    expect(htmlDocSignedDe).toContain('data-testid="automation-action-target-stage-1"');

    const questRule: WorkflowAutomation = {
      ...activeRule,
      triggerType: 'questionnaire_completed',
      triggerConfig: { questionnaireTemplateId: qTpl0.id },
    };
    const htmlQuestDe = renderToStaticMarkup(
      <AutomationRuleModal
        rule={questRule}
        isOpen={true}
        stages={stages}
        emailTemplates={[
          ...emailTemplates,
          {
            id: '01920000-0000-7000-8000-000000000699',
            name: 'Archived Template',
            slug: 'archived-tpl',
            category: 'transactional',
            isActive: false,
          },
        ]}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        initialErrors={{
          description: 'Too long',
          toStageId: 'Stage required',
          offsetDays: 'Offset invalid',
          sendTimeLocal: 'Time invalid',
          actions: 'Actions required',
        }}
        initialActionErrors={{ 0: 'Template required' }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlQuestDe).toContain('data-testid="automation-questionnaire-template-select"');
    expect(htmlQuestDe).toContain('data-testid="automation-modal-validation-summary"');
    expect(htmlQuestDe).toContain('Template required');

    const htmlCreateClosed = renderToStaticMarkup(
      <AutomationRuleModal
        rule={null}
        isOpen={false}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlCreateClosed).toBe('');

    const htmlShootErrors = renderToStaticMarkup(
      <AutomationRuleModal
        rule={{
          ...shootRule,
          actionsJson: [
            {
              type: 'send_email',
              templateId: '01920000-0000-7000-8000-000000000699',
              recipientMode: 'owner',
            },
            { type: 'create_task', title: 'Task', stageId: stg0.id, dueOffsetDays: -2 },
            { type: 'move_stage', targetStageId: stg1.id },
          ],
        }}
        isOpen={true}
        stages={stages}
        emailTemplates={[
          ...emailTemplates,
          {
            id: '01920000-0000-7000-8000-000000000699',
            name: 'Archived Template',
            slug: 'archived-tpl',
            category: 'transactional',
            isActive: false,
          },
        ]}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        initialErrors={{ offsetDays: 'Bad offset', sendTimeLocal: 'Bad time' }}
        initialActionErrors={{ 0: 'Bad email', 1: 'Bad task', 2: 'Bad stage' }}
        onClose={vi.fn()}
        onSave={vi.fn(() => Promise.resolve({ ok: true }))}
      />,
    );
    expect(htmlShootErrors).toContain('Archived Template (Archiviert)');
    expect(htmlShootErrors).toContain('Bad offset');
    expect(htmlShootErrors).toContain('Bad time');
    expect(htmlShootErrors).toContain('Bad task');
    expect(htmlShootErrors).toContain('Bad stage');
  });
});
