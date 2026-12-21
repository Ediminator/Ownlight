import 'server-only';
import { eq, and, ne, inArray, asc, count } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import { automationRuns, emailMessages, emailTemplates } from '@/server/db/schema/automations';
import { projects } from '@/server/db/schema/projects';
import type { ExportProvider, ExportSubject } from '@/server/privacy/export/types';
import type { ErasureProvider, ErasureSubject } from '@/server/privacy/erasure/types';

export interface FormattedEmailMessageExport {
  record_type: 'email_message';
  id: string;
  project_id: string | null;
  project_title: string | null;
  template_name: string | null;
  template_version: number | null;
  recipient_role: string;
  category: string;
  locale: string;
  subject_preview: string | null;
  status: string;
  suppression_reason: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface FormattedAutomationRunExport {
  record_type: 'automation_run';
  id: string;
  project_id: string;
  project_title: string | null;
  automation_name: string;
  trigger_type: string;
  status: string;
  scheduled_for: string;
  executed_at: string | null;
  skip_reason: string | null;
  created_at: string;
}

export type FormattedAutomationExportItem =
  FormattedEmailMessageExport | FormattedAutomationRunExport;

/**
 * Zero-exemption DSAR Export Provider for workflow automation execution history
 * and metadata-only email delivery logs (TASK-0098 / GDPR Art. 15 / ADR-0021 §8.2).
 *
 * Strictly omits `dedupe_key`, `error_summary`, `error_code`, `error_class`,
 * `provider_message_id`, internal execution traces, and `smtp_settings`.
 */
export const automationsExportProvider: ExportProvider = {
  id: 'automations',
  category: 'emails_automations',
  coveredTables: ['automation_runs', 'email_messages'] as const,
  subjectKinds: ['client', 'contact'] as const,

  collect: async (
    subject: ExportSubject,
    tx: DbClient,
  ): Promise<FormattedAutomationExportItem[]> => {
    if (subject.kind === 'lead') {
      return [];
    }

    const messageFilter =
      subject.kind === 'contact'
        ? and(
            eq(emailMessages.clientId, subject.clientId),
            eq(emailMessages.contactId, subject.contactId),
            ne(emailMessages.recipientRole, 'owner'),
          )
        : and(
            eq(emailMessages.clientId, subject.clientId),
            ne(emailMessages.recipientRole, 'owner'),
          );

    const messageRows = await tx
      .select({
        id: emailMessages.id,
        projectId: emailMessages.projectId,
        emailTemplateId: emailMessages.emailTemplateId,
        templateVersion: emailMessages.templateVersion,
        recipientRole: emailMessages.recipientRole,
        category: emailMessages.category,
        locale: emailMessages.locale,
        subjectPreview: emailMessages.subjectPreview,
        status: emailMessages.status,
        suppressionReason: emailMessages.suppressionReason,
        sentAt: emailMessages.sentAt,
        createdAt: emailMessages.createdAt,
      })
      .from(emailMessages)
      .where(messageFilter)
      .orderBy(asc(emailMessages.createdAt));

    const runRows = await tx
      .select({
        id: automationRuns.id,
        projectId: automationRuns.projectId,
        automationNameSnapshot: automationRuns.automationNameSnapshot,
        triggerType: automationRuns.triggerType,
        status: automationRuns.status,
        scheduledFor: automationRuns.scheduledFor,
        executedAt: automationRuns.executedAt,
        skipReason: automationRuns.skipReason,
        createdAt: automationRuns.createdAt,
      })
      .from(automationRuns)
      .where(eq(automationRuns.clientId, subject.clientId))
      .orderBy(asc(automationRuns.createdAt));

    if (messageRows.length === 0 && runRows.length === 0) {
      return [];
    }

    const projectIds = Array.from(
      new Set([
        ...messageRows.map((m) => m.projectId).filter((id): id is string => Boolean(id)),
        ...runRows.map((r) => r.projectId),
      ]),
    );

    const projectMap = new Map<string, string>();
    if (projectIds.length > 0) {
      const projectRows = await tx
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(inArray(projects.id, projectIds));
      for (const p of projectRows) {
        projectMap.set(p.id, p.title);
      }
    }

    const templateIds = Array.from(
      new Set(messageRows.map((m) => m.emailTemplateId).filter((id): id is string => Boolean(id))),
    );
    const templateMap = new Map<string, string>();
    if (templateIds.length > 0) {
      const templateRows = await tx
        .select({ id: emailTemplates.id, name: emailTemplates.name })
        .from(emailTemplates)
        .where(inArray(emailTemplates.id, templateIds));
      for (const tpl of templateRows) {
        templateMap.set(tpl.id, tpl.name);
      }
    }

    const formattedMessages: FormattedEmailMessageExport[] = messageRows.map((m) => ({
      record_type: 'email_message',
      id: m.id,
      project_id: m.projectId ?? null,
      project_title: projectMap.get(m.projectId ?? '') ?? null,
      template_name: templateMap.get(m.emailTemplateId ?? '') ?? null,
      template_version: m.templateVersion ?? null,
      recipient_role: m.recipientRole,
      category: m.category,
      locale: m.locale,
      subject_preview: m.subjectPreview ?? null,
      status: m.status,
      suppression_reason: m.suppressionReason ?? null,
      sent_at: m.sentAt ? m.sentAt.toISOString() : null,
      created_at: m.createdAt.toISOString(),
    }));

    const formattedRuns: FormattedAutomationRunExport[] = runRows.map((r) => ({
      record_type: 'automation_run',
      id: r.id,
      project_id: r.projectId,
      project_title: projectMap.get(r.projectId) ?? null,
      automation_name: r.automationNameSnapshot,
      trigger_type: r.triggerType,
      status: r.status,
      scheduled_for: r.scheduledFor.toISOString(),
      executed_at: r.executedAt ? r.executedAt.toISOString() : null,
      skip_reason: r.skipReason ?? null,
      created_at: r.createdAt.toISOString(),
    }));

    return [...formattedMessages, ...formattedRuns];
  },
};

/**
 * Zero-exemption GDPR Art. 17 Erasure Provider for `email_messages` and `automation_runs`
 * (TASK-0098 / ADR-0021 §8.2).
 *
 * Registered BEFORE `projectsErasureProvider` so client automation runs (and cascaded
 * `email_outbox` items) and email delivery logs are explicitly hard-deleted before project
 * deletion. Imposes zero 10-year tax hold (operational communication metadata only).
 */
export const automationsErasureProvider: ErasureProvider = {
  id: 'automations',
  category: 'emails_automations',
  coveredTables: ['automation_runs', 'email_messages'] as const,
  subjectKinds: ['client', 'contact'] as const,

  plan: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
    if (subject.kind === 'lead') {
      return 0;
    }

    if (subject.kind === 'contact') {
      const [msgRes] = await tx
        .select({ count: count() })
        .from(emailMessages)
        .where(
          and(
            eq(emailMessages.clientId, subject.clientId),
            eq(emailMessages.contactId, subject.contactId),
          ),
        );
      return msgRes?.count ?? 0;
    }

    const [msgRes] = await tx
      .select({ count: count() })
      .from(emailMessages)
      .where(eq(emailMessages.clientId, subject.clientId));

    const [runRes] = await tx
      .select({ count: count() })
      .from(automationRuns)
      .where(eq(automationRuns.clientId, subject.clientId));

    return (msgRes?.count ?? 0) + (runRes?.count ?? 0);
  },

  erase: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
    if (subject.kind === 'lead') {
      return 0;
    }

    if (subject.kind === 'contact') {
      const deletedMessages = await tx
        .delete(emailMessages)
        .where(
          and(
            eq(emailMessages.clientId, subject.clientId),
            eq(emailMessages.contactId, subject.contactId),
          ),
        )
        .returning({ id: emailMessages.id });
      return deletedMessages.length;
    }

    const deletedMessages = await tx
      .delete(emailMessages)
      .where(eq(emailMessages.clientId, subject.clientId))
      .returning({ id: emailMessages.id });

    // Deleting automation_runs cascades to queued email_outbox rows via FK onDelete: 'cascade'
    const deletedRuns = await tx
      .delete(automationRuns)
      .where(eq(automationRuns.clientId, subject.clientId))
      .returning({ id: automationRuns.id });

    return deletedMessages.length + deletedRuns.length;
  },
};
