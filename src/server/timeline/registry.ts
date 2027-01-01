import type { DbClient } from '@/server/db/client';

export interface TimelineEventTypeDefinition {
  type: string;
  dataKeys: readonly string[];
  messageKey: string;
  resolve?: (
    event: {
      id: string;
      subjectType: string | null;
      subjectId: string | null;
      data: Record<string, unknown>;
    },
    ctx: { db: DbClient },
  ) => Promise<Record<string, unknown> | null>;
}

const INITIAL_EVENT_TYPES: TimelineEventTypeDefinition[] = [
  {
    type: 'client.created',
    dataKeys: [],
    messageKey: 'clients.timeline.events.client_created',
  },
  {
    type: 'client.contact.added',
    dataKeys: [],
    messageKey: 'clients.timeline.events.client_contact_added',
  },
  {
    type: 'client.contact.removed',
    dataKeys: [],
    messageKey: 'clients.timeline.events.client_contact_removed',
  },
  {
    type: 'note.created',
    dataKeys: [],
    messageKey: 'clients.timeline.events.note_created',
  },
  {
    type: 'consent.granted',
    dataKeys: ['purpose'],
    messageKey: 'clients.timeline.events.consent_granted',
  },
  {
    type: 'consent.withdrawn',
    dataKeys: ['purpose'],
    messageKey: 'clients.timeline.events.consent_withdrawn',
  },
  {
    type: 'inquiry.received',
    dataKeys: [],
    messageKey: 'clients.timeline.events.inquiry_received',
  },
  {
    type: 'lead.converted',
    dataKeys: ['mode'],
    messageKey: 'clients.timeline.events.lead_converted',
  },
  {
    type: 'project.created',
    dataKeys: ['project_id', 'project_type'],
    messageKey: 'clients.timeline.events.project_created',
  },
  {
    type: 'project.stage_changed',
    dataKeys: ['project_id', 'from_stage', 'to_stage'],
    messageKey: 'clients.timeline.events.project_stage_changed',
  },
  {
    type: 'shoot.scheduled',
    dataKeys: ['project_id', 'shoot_id', 'starts_at'],
    messageKey: 'clients.timeline.events.shoot_scheduled',
  },
  {
    type: 'appointment.scheduled',
    dataKeys: ['appointment_id', 'starts_at', 'location_type'],
    messageKey: 'clients.timeline.events.appointment_scheduled',
  },
  {
    type: 'appointment.cancelled',
    dataKeys: ['appointment_id', 'reason'],
    messageKey: 'clients.timeline.events.appointment_cancelled',
  },
  {
    type: 'proposal.sent',
    dataKeys: ['proposal_id', 'total_minor', 'currency'],
    messageKey: 'clients.timeline.events.proposal_sent',
  },
  {
    type: 'proposal.accepted',
    dataKeys: ['proposal_id', 'total_minor', 'currency'],
    messageKey: 'clients.timeline.events.proposal_accepted',
  },
  {
    type: 'proposal.declined',
    dataKeys: ['proposal_id', 'total_minor', 'currency'],
    messageKey: 'clients.timeline.events.proposal_declined',
  },
  {
    type: 'proposal.revoked',
    dataKeys: ['proposal_id'],
    messageKey: 'clients.timeline.events.proposal_revoked',
  },
  {
    type: 'contract.sent',
    dataKeys: ['contract_id', 'contract_number'],
    messageKey: 'clients.timeline.events.contract_sent',
  },
  {
    type: 'contract.signed_by_client',
    dataKeys: ['contract_id', 'contract_number', 'signer_name'],
    messageKey: 'clients.timeline.events.contract_signed_by_client',
  },
  {
    type: 'contract.countersigned',
    dataKeys: ['contract_id', 'contract_number'],
    messageKey: 'clients.timeline.events.contract_countersigned',
  },
  {
    type: 'contract.voided',
    dataKeys: ['contract_id', 'contract_number'],
    messageKey: 'clients.timeline.events.contract_voided',
  },
  {
    type: 'questionnaire.sent',
    dataKeys: ['questionnaire_id'],
    messageKey: 'clients.timeline.events.questionnaire_sent',
  },
  {
    type: 'questionnaire.submitted',
    dataKeys: ['questionnaire_id'],
    messageKey: 'clients.timeline.events.questionnaire_submitted',
  },
  {
    type: 'questionnaire.reopened',
    dataKeys: ['questionnaire_id'],
    messageKey: 'clients.timeline.events.questionnaire_reopened',
  },
  {
    type: 'email.sent',
    dataKeys: ['email_message_id', 'template_id', 'category'],
    messageKey: 'clients.timeline.events.email_sent',
  },
  {
    type: 'automation.executed',
    dataKeys: ['automation_id', 'automation_run_id', 'trigger_type'],
    messageKey: 'clients.timeline.events.automation_executed',
  },
  {
    type: 'automation.failed',
    dataKeys: ['automation_id', 'automation_run_id', 'trigger_type'],
    messageKey: 'clients.timeline.events.automation_failed',
  },
  {
    type: 'portal.access_sent',
    dataKeys: ['portal_link_id'],
    messageKey: 'clients.timeline.events.portal_access_sent',
  },
  {
    type: 'portal.link_revoked',
    dataKeys: ['portal_link_id'],
    messageKey: 'clients.timeline.events.portal_link_revoked',
  },
  {
    type: 'portal.message_received',
    dataKeys: ['portal_message_id', 'project_id'],
    messageKey: 'clients.timeline.events.portal_message_received',
  },
  {
    type: 'portal.message_sent',
    dataKeys: ['portal_message_id', 'project_id'],
    messageKey: 'clients.timeline.events.portal_message_sent',
  },
];

const registry = new Map<string, TimelineEventTypeDefinition>();

function initDefaultTypes(): void {
  for (const def of INITIAL_EVENT_TYPES) {
    registry.set(def.type, def);
  }
}

// Initialise defaults on module load
initDefaultTypes();

/**
 * Registers a new timeline event type definition.
 * Later epics call this to declare allowed types, data keys, and message keys.
 */
export function registerTimelineEventType(def: TimelineEventTypeDefinition): void {
  registry.set(def.type, def);
}

/**
 * Looks up a registered timeline event type.
 */
export function getTimelineEventType(type: string): TimelineEventTypeDefinition | undefined {
  return registry.get(type);
}

/**
 * Returns all registered timeline event definitions.
 */
export function getAllTimelineEventTypes(): TimelineEventTypeDefinition[] {
  return Array.from(registry.values());
}

/**
 * Resets the registry back to the default initial types (for testing isolation).
 */
export function resetTimelineRegistry(): void {
  registry.clear();
  initDefaultTypes();
}
