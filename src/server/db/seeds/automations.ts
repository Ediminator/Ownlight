import { count } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  emailTemplates,
  workflowAutomations,
  type AutomationActionConfig,
  type AutomationTriggerConfig,
} from '@/server/db/schema/automations';
import { pipelineStages } from '@/server/db/schema/projects';
import { seedDefaultPipelineStages } from './pipeline-stages';
import { seedEmailTemplates } from './email-templates';

export type StarterWorkflowAutomationSeed = (
  | {
      triggerType: 'stage_changed';
      stageKey: string;
    }
  | {
      triggerType: 'days_before_shoot' | 'days_after_shoot';
      offsetDays: number;
      sendTimeLocal: string;
      primaryShootOnly: boolean;
    }
) & {
  id: string;
  name: string;
  description: string;
  templateSlug: string;
  recipientMode: 'primary_contact' | 'all_contacts' | 'owner';
  projectTypeFilter: string | null;
  isSystem: boolean;
  isEnabled: boolean;
};

export interface SeedWorkflowAutomationsResult {
  seededAutomations: number;
  totalAutomations: number;
}

export const STARTER_WORKFLOW_AUTOMATIONS: readonly StarterWorkflowAutomationSeed[] = [
  {
    id: '01920000-0000-7000-8000-000000000701',
    name: 'Booking confirmation',
    description:
      'Sends the bilingual booking confirmation email when a project enters the Booked stage.',
    triggerType: 'stage_changed',
    stageKey: 'booked',
    templateSlug: 'booking-confirmation',
    recipientMode: 'primary_contact',
    projectTypeFilter: null,
    isSystem: true,
    isEnabled: false,
  },
  {
    id: '01920000-0000-7000-8000-000000000702',
    name: '3 days before shoot reminder',
    description:
      'Sends a pre-shoot reminder 3 days before the primary shoot date in the shoot timezone.',
    triggerType: 'days_before_shoot',
    offsetDays: 3,
    sendTimeLocal: '09:00',
    primaryShootOnly: true,
    templateSlug: 'shoot-reminder-3-days',
    recipientMode: 'primary_contact',
    projectTypeFilter: null,
    isSystem: true,
    isEnabled: false,
  },
  {
    id: '01920000-0000-7000-8000-000000000703',
    name: 'Post-shoot thank-you',
    description:
      'Sends a thank-you note 1 day after the shoot sharing editing next steps with the client.',
    triggerType: 'days_after_shoot',
    offsetDays: 1,
    sendTimeLocal: '10:00',
    primaryShootOnly: true,
    templateSlug: 'post-shoot-thank-you',
    recipientMode: 'primary_contact',
    projectTypeFilter: null,
    isSystem: true,
    isEnabled: false,
  },
  {
    id: '01920000-0000-7000-8000-000000000704',
    name: 'Questionnaire follow-up',
    description:
      'Reminds the primary contact 7 days before the shoot to finalize shoot-planning questionnaire responses.',
    triggerType: 'days_before_shoot',
    offsetDays: 7,
    sendTimeLocal: '10:00',
    primaryShootOnly: true,
    templateSlug: 'questionnaire-follow-up',
    recipientMode: 'primary_contact',
    projectTypeFilter: null,
    isSystem: true,
    isEnabled: false,
  },
  {
    id: '01920000-0000-7000-8000-000000000705',
    name: 'Gallery delivery notification',
    description: 'Notifies the client when a project transitions into the Delivered stage.',
    triggerType: 'stage_changed',
    stageKey: 'delivered',
    templateSlug: 'gallery-delivery-ready',
    recipientMode: 'primary_contact',
    projectTypeFilter: null,
    isSystem: true,
    isEnabled: false,
  },
] as const;

/**
 * Idempotently seeds starter workflow automation rules paused/disabled by default
 * (`is_enabled = false`, GDPR Art. 25 Privacy by Default).
 */
export async function seedWorkflowAutomations(
  tx: DbClient,
): Promise<SeedWorkflowAutomationsResult> {
  await seedDefaultPipelineStages(tx);
  await seedEmailTemplates(tx);

  const stages = await tx
    .select({ id: pipelineStages.id, key: pipelineStages.key })
    .from(pipelineStages);
  const stageByKey = new Map(stages.map((s) => [s.key, s.id]));

  const templates = await tx
    .select({ id: emailTemplates.id, slug: emailTemplates.slug })
    .from(emailTemplates);
  const templateBySlug = new Map(templates.map((t) => [t.slug, t.id]));

  let seededAutomations = 0;

  for (const rule of STARTER_WORKFLOW_AUTOMATIONS) {
    const templateId = templateBySlug.get(rule.templateSlug);
    if (!templateId) {
      throw new Error(`Missing seeded email template: ${rule.templateSlug}`);
    }

    let triggerConfig: AutomationTriggerConfig;
    if (rule.triggerType === 'stage_changed') {
      const toStageId = stageByKey.get(rule.stageKey);
      if (!toStageId) {
        throw new Error(`Missing seeded pipeline stage: ${rule.stageKey}`);
      }
      triggerConfig = { fromStageId: null, toStageId };
    } else {
      triggerConfig = {
        offsetDays: rule.offsetDays,
        sendTimeLocal: rule.sendTimeLocal,
        primaryShootOnly: rule.primaryShootOnly,
      };
    }

    const actionsJson: AutomationActionConfig[] = [
      {
        type: 'send_email',
        templateId,
        recipientMode: rule.recipientMode,
      },
    ];

    const inserted = await tx
      .insert(workflowAutomations)
      .values({
        id: rule.id,
        name: rule.name,
        description: rule.description,
        isEnabled: false,
        triggerType: rule.triggerType,
        triggerConfig,
        projectTypeFilter: rule.projectTypeFilter,
        actionsJson,
        isSystem: rule.isSystem,
      })
      .onConflictDoNothing({ target: workflowAutomations.id })
      .returning({ id: workflowAutomations.id });

    if (inserted.length > 0) {
      seededAutomations += 1;
    }
  }

  const [countRow] = await tx.select({ total: count() }).from(workflowAutomations);

  return {
    seededAutomations,
    totalAutomations: countRow?.total ?? 0,
  };
}
