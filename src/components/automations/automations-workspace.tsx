'use client';

import * as React from 'react';
import type { WorkflowAutomation } from '@/server/db/schema/automations';
import type {
  AutomationStageOption,
  AutomationEmailTemplateOption,
  AutomationTemplateOption,
} from './automations-helpers';
import {
  createAutomationsWorkspaceHandlers,
  type AutomationProjectOption,
  type AutomationRunListItem,
  type EmailMessageListItem,
} from './automation-log-helpers';
import { AutomationsList } from './automations-list';
import { AutomationDryRunModal } from './automation-dry-run-modal';
import { AutomationRunLogSection } from './automation-run-log-section';

export interface AutomationsWorkspaceProps {
  initialAutomations: WorkflowAutomation[];
  initialPendingCounts: Record<string, number>;
  initialRuns: readonly AutomationRunListItem[];
  initialEmailMessages: readonly EmailMessageListItem[];
  projects: readonly AutomationProjectOption[];
  stages: readonly AutomationStageOption[];
  emailTemplates: readonly AutomationEmailTemplateOption[];
  contractTemplates: readonly AutomationTemplateOption[];
  questionnaireTemplates: readonly AutomationTemplateOption[];
  locale: 'en' | 'de';
  studioTimezone: string;
}

export function AutomationsWorkspace({
  initialAutomations,
  initialPendingCounts,
  initialRuns,
  initialEmailMessages,
  projects,
  stages,
  emailTemplates,
  contractTemplates,
  questionnaireTemplates,
  locale,
  studioTimezone,
}: AutomationsWorkspaceProps) {
  const [dryRunTarget, setDryRunTarget] = React.useState<WorkflowAutomation | null>(null);
  const [dryRunTriggerTestId, setDryRunTriggerTestId] = React.useState<string | null>(null);

  const handlers = createAutomationsWorkspaceHandlers({
    setDryRunTarget,
    setDryRunTriggerTestId,
  });

  return (
    <div className="space-y-6 min-w-0">
      <AutomationsList
        initialAutomations={initialAutomations}
        initialPendingCounts={initialPendingCounts}
        stages={stages}
        emailTemplates={emailTemplates}
        contractTemplates={contractTemplates}
        questionnaireTemplates={questionnaireTemplates}
        onDryRun={handlers.handleDryRun}
      />

      <AutomationRunLogSection
        initialRuns={initialRuns}
        initialEmailMessages={initialEmailMessages}
        automations={initialAutomations}
        projects={projects}
        locale={locale}
        studioTimezone={studioTimezone}
      />

      <AutomationDryRunModal
        automation={dryRunTarget}
        isOpen={Boolean(dryRunTarget)}
        triggerTestId={dryRunTriggerTestId}
        projects={projects}
        initialPreviewLocale={locale}
        onClose={handlers.handleCloseDryRun}
      />
    </div>
  );
}
