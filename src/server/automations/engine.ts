import 'server-only';
import { createHash } from 'node:crypto';
import { eq, and, asc, desc, inArray, ne, gte } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  workflowAutomations,
  automationRuns,
  emailMessages,
  emailTemplates,
  type AutomationRun,
  type AutomationActionResult,
  type AutomationTriggerType,
  type AutomationTriggerConfig,
  type AutomationActionConfig,
  type EmailTemplateCategory,
  type EmailMessageRecipientRole,
} from '@/server/db/schema/automations';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { clients, clientContacts, clientAddresses } from '@/server/db/schema/clients';
import {
  projects,
  pipelineStages,
  shoots,
  shootLocations,
  projectTasks,
} from '@/server/db/schema/projects';
import { consentRecords } from '@/server/db/schema/consents';
import { contracts } from '@/server/db/schema/contracts';
import { questionnaires } from '@/server/db/schema/questionnaires';
import { user } from '@/server/db/schema/auth';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import { recordTimelineEvent } from '@/server/timeline/service';
import { getStudioSettings } from '@/server/settings/repo';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';
import { getPipelineStageById } from '@/server/projects/stages';
import { generateUuidV7 } from '@/lib/id';
import { formatCurrency, formatDate } from '@/lib/formatters';
import {
  addCalendarDaysToIsoDate,
  computeShootOffsetSendTimeUtc,
  formatShootDateInTimezone,
  resolveLocalDateTimeToUtc,
} from '@/lib/datetime/timezone';
import {
  renderEmailTemplate,
  renderEmailTextMerge,
  sanitizeEmailHeaderValue,
} from '@/lib/email/template-renderer';
import type { ContractMergeData } from '@/lib/contracts/merge-tokens';
import {
  detectStageAutomationCycle,
  evaluateRuntimeLoopGuard,
  type RuntimeLoopGuardResult,
} from './cycle-guard';
import {
  AutomationNotFoundError,
  AutomationReferenceNotFoundError,
  STALE_RUN_WINDOW_MS,
  getAutomationById,
  listAllAutomationsForCycleCheck,
} from './repo';
import {
  simulateAutomationRuleSchema,
  parseTriggerConfigForType,
  type SimulateAutomationRuleInput,
  type AutomationRecipientMode,
} from './schema';

export const MARKETING_OPTOUT_FOOTER = {
  en: 'To opt out of future studio updates, simply reply to this email.',
  de: 'Wenn Sie keine weiteren Studio-Informationen erhalten möchten, antworten Sie einfach auf diese E-Mail.',
} as const;

/**
 * Formats the localized EN/DE marketing opt-out footer, preserving the reply-to
 * sentence while appending the self-service `/u/[token]` link when provided (ADR-0022 §7).
 */
export function buildMarketingOptOutFooter(
  locale: 'en' | 'de',
  unsubscribeUrl?: string | null,
): string {
  const baseFooter = locale === 'de' ? MARKETING_OPTOUT_FOOTER.de : MARKETING_OPTOUT_FOOTER.en;
  const trimmedUrl = unsubscribeUrl?.trim();
  if (!trimmedUrl) {
    return baseFooter;
  }
  if (locale === 'de') {
    return `${baseFooter} Oder nutzen Sie diesen Abmeldelink: ${trimmedUrl}`;
  }
  return `${baseFooter} Or unsubscribe directly here: ${trimmedUrl}`;
}

export type DomainAutomationTriggerEvent =
  | {
      type: 'stage_changed';
      projectId: string;
      fromStageId: string;
      toStageId: string;
      transitionId?: string;
      entityId?: string;
      occurredAt?: Date;
      chainId?: string;
      chainDepth?: number;
      visitedAutomationIds?: readonly string[];
    }
  | {
      type: 'document_signed';
      projectId: string;
      contractId: string;
      contractStatus: string;
      contractTemplateId?: string | null;
      occurredAt?: Date;
      chainId?: string;
      chainDepth?: number;
      visitedAutomationIds?: readonly string[];
    }
  | {
      type: 'questionnaire_completed';
      projectId: string;
      questionnaireId: string;
      questionnaireStatus?: string;
      questionnaireTemplateId?: string | null;
      occurredAt?: Date;
      chainId?: string;
      chainDepth?: number;
      visitedAutomationIds?: readonly string[];
    };

export interface DomainTriggerHandleResult {
  matchedCount: number;
  createdRunIds: string[];
  skippedRunIds: string[];
}

export interface ShootScheduleResult {
  scheduledCount: number;
  skippedPastDueCount: number;
}

export interface ShootReconcileResult extends ShootScheduleResult {
  cancelledCount: number;
}

export interface MoveStageHandlerContext {
  tx: DbClient;
  projectId: string;
  targetStageId: string;
  chainId: string;
  chainDepth: number;
  visitedAutomationIds: string[];
}

export interface ExecuteAutomationRunDeps {
  now?: Date;
  onMoveStage?: (ctx: MoveStageHandlerContext) => Promise<void>;
}

export interface ExecuteAutomationRunResult {
  runId: string;
  status: 'succeeded' | 'skipped';
  skipReason: string | null;
  actionsResult: AutomationActionResult[];
}

export interface SimulationRecipientDiagnostic {
  contactId: string | null;
  recipientRole: EmailMessageRecipientRole;
  hasEmail: boolean;
  locale: 'en' | 'de';
  consentRequired: boolean;
  consentStatus: 'granted' | 'withdrawn' | 'missing' | 'not_applicable';
  wouldSend: boolean;
  suppressionReason: string | null;
}

export interface SimulationLocalizedEmailPreview {
  subject: string;
  text: string;
  html?: string;
  unmappedTokens: string[];
}

export type SimulationActionPreview =
  | {
      index: number;
      type: 'send_email';
      templateId: string;
      templateName: string | null;
      templateFound: boolean;
      templateActive: boolean;
      category: EmailTemplateCategory | null;
      recipientMode: AutomationRecipientMode;
      recipients: SimulationRecipientDiagnostic[];
      en: SimulationLocalizedEmailPreview | null;
      de: SimulationLocalizedEmailPreview | null;
    }
  | {
      index: number;
      type: 'create_task';
      title: string;
      stageId: string | null;
      dueOffsetDays: number | null;
      computedDueDateUtc: string | null;
    }
  | {
      index: number;
      type: 'move_stage';
      targetStageId: string;
      targetStageKey: string | null;
      targetStageName: string | null;
    };

export interface SimulateAutomationRuleResult {
  wouldExecute: boolean;
  skipReasons: string[];
  cycleDetected: boolean;
  cycleStagePath: string[];
  cycleAutomationIds: string[];
  loopGuardBlocked: boolean;
  loopGuardReason: RuntimeLoopGuardResult['reason'];
  scheduledForLocal: string | null;
  scheduledForUtc: string | null;
  shootTimezone: string | null;
  unmappedTokens: string[];
  actionsPreview: SimulationActionPreview[];
}

function buildDedupeKey(raw: string): string {
  if (raw.length <= 200) {
    return raw;
  }
  const digest = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
  return `${raw.slice(0, 167)}:${digest}`;
}

export function isRedactedEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length === 0 || trimmed.endsWith('@redacted.local');
}

function formatUtcTimestampInTimezone(date: Date, timeZone: string): string {
  const localDate = formatShootDateInTimezone(date, timeZone);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  let hour = '00';
  let minute = '00';
  for (const part of timeParts) {
    if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value;
    else if (part.type === 'minute') minute = part.value;
  }
  return `${localDate} ${hour}:${minute} (${timeZone})`;
}

export async function resolveLatestMarketingConsent(
  contactId: string,
  client: DbClient,
): Promise<'granted' | 'withdrawn' | 'missing'> {
  const [row] = await client
    .select({
      status: consentRecords.status,
    })
    .from(consentRecords)
    .where(and(eq(consentRecords.contactId, contactId), eq(consentRecords.purpose, 'marketing')))
    .orderBy(
      desc(consentRecords.effectiveOn),
      desc(consentRecords.createdAt),
      desc(consentRecords.id),
    )
    .limit(1);

  if (!row) {
    return 'missing';
  }
  return row.status === 'granted' ? 'granted' : 'withdrawn';
}

async function loadOwnerRecipient(
  client: DbClient,
): Promise<{ id: string; email: string | null } | null> {
  const [ownerRow] = await client
    .select({
      id: user.id,
      email: user.email,
    })
    .from(user)
    .where(eq(user.role, 'owner'))
    .orderBy(asc(user.createdAt))
    .limit(1);

  return ownerRow ?? null;
}

interface ResolvedEmailRecipient {
  contactId: string | null;
  recipientRole: EmailMessageRecipientRole;
  email: string | null;
  locale: 'en' | 'de';
}

async function resolveRecipientsForProject(
  client: DbClient,
  projectClientId: string,
  clientPreferredLocale: string,
  recipientMode: AutomationRecipientMode,
  studioDefaultLocale: string,
): Promise<ResolvedEmailRecipient[]> {
  const clientLocale: 'en' | 'de' = clientPreferredLocale === 'de' ? 'de' : 'en';
  const ownerLocale: 'en' | 'de' = studioDefaultLocale === 'de' ? 'de' : 'en';

  if (recipientMode === 'owner') {
    const ownerRow = await loadOwnerRecipient(client);
    if (!ownerRow) {
      return [
        {
          contactId: null,
          recipientRole: 'owner',
          email: null,
          locale: ownerLocale,
        },
      ];
    }
    return [
      {
        contactId: null,
        recipientRole: 'owner',
        email: ownerRow.email,
        locale: ownerLocale,
      },
    ];
  }

  const contacts = await client
    .select({
      id: clientContacts.id,
      email: clientContacts.email,
      isPrimary: clientContacts.isPrimary,
    })
    .from(clientContacts)
    .where(eq(clientContacts.clientId, projectClientId))
    .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt));

  if (contacts.length === 0) {
    return [];
  }

  if (recipientMode === 'primary_contact') {
    const primary = contacts.find((c) => c.isPrimary) ?? contacts[0];
    if (!primary) return [];
    return [
      {
        contactId: primary.id,
        recipientRole: 'primary_contact',
        email: primary.email,
        locale: clientLocale,
      },
    ];
  }

  return contacts.map((c) => ({
    contactId: c.id,
    recipientRole: c.isPrimary ? 'primary_contact' : 'contact',
    email: c.email,
    locale: clientLocale,
  }));
}

export async function buildProjectMergeData(
  client: DbClient,
  projectId: string,
  locale: 'en' | 'de',
  now: Date,
  options?: {
    shootId?: string | null;
    triggerType?: AutomationTriggerType;
    triggerEntityId?: string | null;
  },
): Promise<ContractMergeData> {
  const intlLocale = locale === 'de' ? 'de-DE' : 'en-US';

  const [projectRow] = await client
    .select({
      id: projects.id,
      clientId: projects.clientId,
      title: projects.title,
      projectTypeKey: projects.projectTypeKey,
      currency: projects.currency,
      priceMinor: projects.priceMinor,
      notes: projects.notes,
      stageName: pipelineStages.name,
    })
    .from(projects)
    .leftJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!projectRow) {
    return {};
  }

  const [clientRow] = await client
    .select()
    .from(clients)
    .where(eq(clients.id, projectRow.clientId))
    .limit(1);

  const [primaryContact] = await client
    .select()
    .from(clientContacts)
    .where(eq(clientContacts.clientId, projectRow.clientId))
    .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
    .limit(1);

  const [primaryAddress] = await client
    .select()
    .from(clientAddresses)
    .where(eq(clientAddresses.clientId, projectRow.clientId))
    .orderBy(asc(clientAddresses.createdAt))
    .limit(1);

  let shootRow = null;
  if (options?.shootId) {
    const [byId] = await client
      .select()
      .from(shoots)
      .where(eq(shoots.id, options.shootId))
      .limit(1);
    shootRow = byId ?? null;
  }
  if (!shootRow) {
    const [primaryShoot] = await client
      .select()
      .from(shoots)
      .where(eq(shoots.projectId, projectId))
      .orderBy(asc(shoots.startsAt), asc(shoots.id))
      .limit(1);
    shootRow = primaryShoot ?? null;
  }

  let shootLocationName: string | null = null;
  let shootLocationAddress: string | null = null;
  if (shootRow) {
    const [loc] = await client
      .select()
      .from(shootLocations)
      .where(eq(shootLocations.shootId, shootRow.id))
      .orderBy(asc(shootLocations.order))
      .limit(1);
    if (loc) {
      shootLocationName = loc.name;
      shootLocationAddress = [
        loc.addressLine1,
        loc.addressLine2,
        [loc.postalCode, loc.city].filter(Boolean).join(' '),
        loc.countryCode,
      ]
        .filter((p) => Boolean(p?.trim()))
        .join(', ');
    }
  }

  const [contractRow] = await client
    .select({
      contractNumber: contracts.contractNumber,
      createdAt: contracts.createdAt,
      validUntil: contracts.validUntil,
    })
    .from(contracts)
    .where(
      options?.triggerType === 'document_signed' && options.triggerEntityId
        ? eq(contracts.id, options.triggerEntityId)
        : eq(contracts.projectId, projectId),
    )
    .orderBy(desc(contracts.createdAt))
    .limit(1);

  const [questionnaireRow] = await client
    .select({
      title: questionnaires.title,
      dueAt: questionnaires.dueAt,
    })
    .from(questionnaires)
    .where(
      options?.triggerType === 'questionnaire_completed' && options.triggerEntityId
        ? eq(questionnaires.id, options.triggerEntityId)
        : eq(questionnaires.projectId, projectId),
    )
    .orderBy(desc(questionnaires.createdAt))
    .limit(1);

  const acceptedProposal = await getAcceptedProposalForProject(projectId, client);
  const studio = await getStudioSettings(client);
  const currency = acceptedProposal?.currency ?? projectRow.currency;

  const studioAddress = [
    studio.studio_address_line1,
    studio.studio_address_line2,
    [studio.studio_postal_code, studio.studio_city].filter(Boolean).join(' '),
    studio.studio_country_code,
  ]
    .filter((p) => Boolean(p?.trim()))
    .join(', ');

  const formattedShootDate = shootRow
    ? formatDate(shootRow.startsAt, locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: shootRow.timezone,
      })
    : null;

  const formattedShootTime = shootRow
    ? `${new Intl.DateTimeFormat(intlLocale, {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: shootRow.timezone,
      }).format(shootRow.startsAt)} (${shootRow.timezone})`
    : null;

  return {
    client: {
      name: clientRow?.displayName ?? null,
      email: primaryContact?.email ?? null,
      phone: primaryContact?.phone ?? null,
      address: [primaryAddress?.line1, primaryAddress?.line2]
        .filter((p) => Boolean(p?.trim()))
        .join(', '),
      city: primaryAddress?.city ?? null,
      postal_code: primaryAddress?.postalCode ?? null,
      country: primaryAddress?.countryCode ?? null,
    },
    project: {
      title: projectRow.title,
      type: projectRow.projectTypeKey,
      stage: projectRow.stageName ?? null,
      price:
        projectRow.priceMinor !== null
          ? formatCurrency(projectRow.priceMinor, currency, intlLocale)
          : null,
      currency,
      notes: projectRow.notes ?? null,
    },
    shoot: {
      date: formattedShootDate,
      time: formattedShootTime,
      timezone: shootRow?.timezone ?? null,
      location: shootLocationName,
      address: shootLocationAddress,
    },
    package: acceptedProposal
      ? {
          name: acceptedProposal.packageName,
          deliverables: acceptedProposal.includedItems.map((i) => `• ${i}`).join('\n'),
          subtotal: formatCurrency(acceptedProposal.subtotalMinor, currency, intlLocale),
          tax: formatCurrency(acceptedProposal.taxMinor, currency, intlLocale),
          total: formatCurrency(acceptedProposal.totalMinor, currency, intlLocale),
          addons: acceptedProposal.selectedAddons
            .map(
              (a) =>
                `• ${a.name} (${String(a.quantity)}x): ${formatCurrency(
                  a.unitPriceMinor * a.quantity,
                  currency,
                  intlLocale,
                )}`,
            )
            .join('\n'),
        }
      : undefined,
    studio: {
      name: studio.studio_name,
      owner_name: studio.contract_signatory_name ?? null,
      email: studio.studio_email ?? null,
      phone: studio.studio_phone ?? null,
      address: studioAddress || null,
      tax_number: studio.tax_number ?? null,
      vat_id: studio.vat_id ?? null,
    },
    contract: contractRow
      ? {
          number: contractRow.contractNumber,
          issue_date: formatDate(contractRow.createdAt, locale),
          valid_until: contractRow.validUntil ? formatDate(contractRow.validUntil, locale) : null,
        }
      : undefined,
    questionnaire: questionnaireRow
      ? {
          title: questionnaireRow.title,
          due_date: questionnaireRow.dueAt ? formatDate(questionnaireRow.dueAt, locale) : null,
        }
      : undefined,
  };
}

/**
 * Evaluates domain trigger events (`stage_changed`, `document_signed`, `questionnaire_completed`)
 * inside the caller's PostgreSQL transaction, enforcing:
 * - A3 strict `contractStatus === 'signed'` for `document_signed`
 * - Non-archived project filter & optional `projectTypeFilter`
 * - Runtime loop guard (`chainDepth <= 3` and `!visitedAutomationIds.includes(rule.id)`)
 * - Idempotent `dedupe_key` insertion (`onConflictDoNothing`)
 */
export async function handleDomainTriggerEvent(
  tx: DbClient,
  event: DomainAutomationTriggerEvent,
): Promise<DomainTriggerHandleResult> {
  if (event.type === 'stage_changed' && event.fromStageId === event.toStageId) {
    return { matchedCount: 0, createdRunIds: [], skippedRunIds: [] };
  }

  // A3: document_signed triggers strictly when contract reaches fully executed 'signed' status
  if (event.type === 'document_signed' && event.contractStatus !== 'signed') {
    return { matchedCount: 0, createdRunIds: [], skippedRunIds: [] };
  }

  if (
    event.type === 'questionnaire_completed' &&
    event.questionnaireStatus !== undefined &&
    event.questionnaireStatus !== 'completed'
  ) {
    return { matchedCount: 0, createdRunIds: [], skippedRunIds: [] };
  }

  const [projectRow] = await tx
    .select({
      id: projects.id,
      clientId: projects.clientId,
      projectTypeKey: projects.projectTypeKey,
      stageCategory: pipelineStages.category,
    })
    .from(projects)
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(eq(projects.id, event.projectId))
    .limit(1);

  if (!projectRow || projectRow.stageCategory === 'archived') {
    return { matchedCount: 0, createdRunIds: [], skippedRunIds: [] };
  }

  const enabledRules = await tx
    .select()
    .from(workflowAutomations)
    .where(
      and(eq(workflowAutomations.triggerType, event.type), eq(workflowAutomations.isEnabled, true)),
    )
    .orderBy(asc(workflowAutomations.createdAt), asc(workflowAutomations.id));

  const now = event.occurredAt ?? new Date();
  const chainId = event.chainId ?? generateUuidV7();
  const chainDepth = event.chainDepth ?? 0;
  const visitedIds = Array.from(event.visitedAutomationIds ?? []);

  const createdRunIds: string[] = [];
  const skippedRunIds: string[] = [];
  let matchedCount = 0;

  for (const rule of enabledRules) {
    if (rule.projectTypeFilter && rule.projectTypeFilter !== projectRow.projectTypeKey) {
      continue;
    }

    let triggerEntityId: string | null = null;
    let dedupeKey = '';

    if (event.type === 'stage_changed') {
      const cfg = rule.triggerConfig as { fromStageId?: string | null; toStageId?: string };
      if (cfg.toStageId !== event.toStageId) {
        continue;
      }
      if (cfg.fromStageId && cfg.fromStageId !== event.fromStageId) {
        continue;
      }
      triggerEntityId = event.toStageId;
      const transitionScoped = event.transitionId ?? event.entityId;
      dedupeKey = buildDedupeKey(
        transitionScoped
          ? `${rule.id}:stage:${projectRow.id}:${transitionScoped}`
          : `${rule.id}:stage:${projectRow.id}:${event.fromStageId}->${event.toStageId}`,
      );
    } else if (event.type === 'document_signed') {
      const cfg = rule.triggerConfig as { contractTemplateId?: string | null };
      if (cfg.contractTemplateId && cfg.contractTemplateId !== event.contractTemplateId) {
        continue;
      }
      triggerEntityId = event.contractId;
      dedupeKey = buildDedupeKey(`${rule.id}:document_signed:${projectRow.id}:${event.contractId}`);
    } else {
      const cfg = rule.triggerConfig as { questionnaireTemplateId?: string | null };
      if (
        cfg.questionnaireTemplateId &&
        cfg.questionnaireTemplateId !== event.questionnaireTemplateId
      ) {
        continue;
      }
      triggerEntityId = event.questionnaireId;
      dedupeKey = buildDedupeKey(
        `${rule.id}:questionnaire_completed:${projectRow.id}:${event.questionnaireId}`,
      );
    }

    matchedCount += 1;

    const loopGuard = evaluateRuntimeLoopGuard({
      automationId: rule.id,
      chainDepth,
      visitedAutomationIds: visitedIds,
    });

    const runId = generateUuidV7();
    const persistedChainDepth = Math.max(0, Math.min(chainDepth, 3));

    if (!loopGuard.allowed) {
      const [insertedSkip] = await tx
        .insert(automationRuns)
        .values({
          id: runId,
          automationId: rule.id,
          automationNameSnapshot: rule.name,
          projectId: projectRow.id,
          clientId: projectRow.clientId,
          shootId: null,
          triggerType: rule.triggerType,
          triggerEntityId,
          dedupeKey,
          status: 'skipped',
          scheduledFor: now,
          shootStartsAtSnapshot: null,
          chainId,
          chainDepth: persistedChainDepth,
          visitedAutomationIds: visitedIds,
          actionsResult: [],
          skipReason: 'loop_guard',
          attempts: 0,
          executedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: automationRuns.dedupeKey })
        .returning({ id: automationRuns.id });

      if (insertedSkip) {
        skippedRunIds.push(insertedSkip.id);
        await audit(
          {
            actorType: 'system',
            actorId: null,
            action: 'automation.skipped',
            targetType: 'automation_run',
            targetId: insertedSkip.id,
            outcome: 'success',
            metadata: {
              automation_id: rule.id,
              automation_run_id: insertedSkip.id,
              project_id: projectRow.id,
              client_id: projectRow.clientId,
              trigger_type: rule.triggerType,
              skip_reason: 'loop_guard',
              chain_depth: persistedChainDepth,
            },
          },
          tx,
        );
      }
      continue;
    }

    const [inserted] = await tx
      .insert(automationRuns)
      .values({
        id: runId,
        automationId: rule.id,
        automationNameSnapshot: rule.name,
        projectId: projectRow.id,
        clientId: projectRow.clientId,
        shootId: null,
        triggerType: rule.triggerType,
        triggerEntityId,
        dedupeKey,
        status: 'pending',
        scheduledFor: now,
        shootStartsAtSnapshot: null,
        chainId,
        chainDepth: persistedChainDepth,
        visitedAutomationIds: visitedIds,
        actionsResult: [],
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: automationRuns.dedupeKey })
      .returning({ id: automationRuns.id });

    if (inserted) {
      createdRunIds.push(inserted.id);
      await tx
        .update(workflowAutomations)
        .set({ lastTriggeredAt: now, updatedAt: now })
        .where(eq(workflowAutomations.id, rule.id));
    }
  }

  return {
    matchedCount,
    createdRunIds,
    skippedRunIds,
  };
}

/**
 * Materializes `'scheduled'` runs for enabled `days_before_shoot` / `days_after_shoot`
 * automations using `computeShootOffsetSendTimeUtc()` in `shoot.timezone`.
 * Skips creating past-due runs older than 24h and prevents duplicates via `dedupe_key`.
 */
export async function scheduleShootDateAutomations(
  tx: DbClient,
  shootId: string,
  now: Date = new Date(),
): Promise<ShootScheduleResult> {
  const [shoot] = await tx
    .select({
      id: shoots.id,
      projectId: shoots.projectId,
      startsAt: shoots.startsAt,
      timezone: shoots.timezone,
    })
    .from(shoots)
    .where(eq(shoots.id, shootId))
    .limit(1);

  if (!shoot) {
    return { scheduledCount: 0, skippedPastDueCount: 0 };
  }

  const [projectRow] = await tx
    .select({
      id: projects.id,
      clientId: projects.clientId,
      projectTypeKey: projects.projectTypeKey,
      stageCategory: pipelineStages.category,
    })
    .from(projects)
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(eq(projects.id, shoot.projectId))
    .limit(1);

  if (!projectRow || projectRow.stageCategory === 'archived') {
    return { scheduledCount: 0, skippedPastDueCount: 0 };
  }

  const [primaryShoot] = await tx
    .select({ id: shoots.id })
    .from(shoots)
    .where(eq(shoots.projectId, shoot.projectId))
    .orderBy(asc(shoots.startsAt), asc(shoots.id))
    .limit(1);

  const isPrimaryShoot = primaryShoot?.id === shoot.id;

  const rules = await tx
    .select()
    .from(workflowAutomations)
    .where(
      and(
        inArray(workflowAutomations.triggerType, ['days_before_shoot', 'days_after_shoot']),
        eq(workflowAutomations.isEnabled, true),
      ),
    );

  const pastDueCutoff = new Date(now.getTime() - STALE_RUN_WINDOW_MS);
  let scheduledCount = 0;
  let skippedPastDueCount = 0;

  for (const rule of rules) {
    if (rule.projectTypeFilter && rule.projectTypeFilter !== projectRow.projectTypeKey) {
      continue;
    }

    const cfg = rule.triggerConfig as {
      offsetDays: number;
      sendTimeLocal?: string;
      primaryShootOnly?: boolean;
    };

    if (cfg.primaryShootOnly !== false && !isPrimaryShoot) {
      continue;
    }

    const signedOffset =
      rule.triggerType === 'days_before_shoot' ? -cfg.offsetDays : cfg.offsetDays;
    const sendTimeLocal = cfg.sendTimeLocal ?? '09:00';
    const scheduledFor = computeShootOffsetSendTimeUtc(
      shoot.startsAt,
      signedOffset,
      sendTimeLocal,
      shoot.timezone,
    );

    if (scheduledFor.getTime() < pastDueCutoff.getTime()) {
      skippedPastDueCount += 1;
      continue;
    }

    const dedupeKey = `${rule.id}:${rule.triggerType}:${shoot.id}:${String(cfg.offsetDays)}:${shoot.startsAt.toISOString()}`;

    const [inserted] = await tx
      .insert(automationRuns)
      .values({
        id: generateUuidV7(),
        automationId: rule.id,
        automationNameSnapshot: rule.name,
        projectId: projectRow.id,
        clientId: projectRow.clientId,
        shootId: shoot.id,
        triggerType: rule.triggerType,
        triggerEntityId: shoot.id,
        dedupeKey,
        status: 'scheduled',
        scheduledFor,
        shootStartsAtSnapshot: shoot.startsAt,
        chainId: generateUuidV7(),
        chainDepth: 0,
        visitedAutomationIds: [],
        actionsResult: [],
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: automationRuns.dedupeKey })
      .returning({ id: automationRuns.id });

    if (inserted) {
      scheduledCount += 1;
    }
  }

  return {
    scheduledCount,
    skippedPastDueCount,
  };
}

/**
 * Reconciles scheduled runs after a shoot is rescheduled or deleted:
 * cancels `'scheduled'` / `'held'` runs with obsolete `shoot_starts_at_snapshot`
 * and schedules new runs for the current `shoot.startsAt`.
 */
export async function reconcileShootDateAutomations(
  tx: DbClient,
  shootId: string,
  now: Date = new Date(),
): Promise<ShootReconcileResult> {
  const [shoot] = await tx
    .select({
      id: shoots.id,
      startsAt: shoots.startsAt,
    })
    .from(shoots)
    .where(eq(shoots.id, shootId))
    .limit(1);

  if (!shoot) {
    const cancelled = await tx
      .update(automationRuns)
      .set({ status: 'cancelled', updatedAt: now })
      .where(
        and(
          eq(automationRuns.shootId, shootId),
          inArray(automationRuns.status, ['scheduled', 'held']),
        ),
      )
      .returning({ id: automationRuns.id });
    return {
      cancelledCount: cancelled.length,
      scheduledCount: 0,
      skippedPastDueCount: 0,
    };
  }

  const obsolete = await tx
    .update(automationRuns)
    .set({ status: 'cancelled', updatedAt: now })
    .where(
      and(
        eq(automationRuns.shootId, shoot.id),
        inArray(automationRuns.status, ['scheduled', 'held']),
        ne(automationRuns.shootStartsAtSnapshot, shoot.startsAt),
      ),
    )
    .returning({ id: automationRuns.id });

  const scheduled = await scheduleShootDateAutomations(tx, shoot.id, now);
  return {
    cancelledCount: obsolete.length,
    ...scheduled,
  };
}

export interface ReconcileAllDateAutomationsResult {
  shootCount: number;
  scheduledCount: number;
  skippedPastDueCount: number;
  cancelledCount: number;
}

/**
 * Reconciles `days_before_shoot` / `days_after_shoot` runs across all non-archived shoots
 * whenever at least one date-based automation rule is enabled (safety net in worker tick).
 */
export async function reconcileAllEnabledDateAutomations(
  db: DbClient,
  now: Date = new Date(),
  options: { signal?: AbortSignal } = {},
): Promise<ReconcileAllDateAutomationsResult> {
  if (options.signal?.aborted) {
    return { shootCount: 0, scheduledCount: 0, skippedPastDueCount: 0, cancelledCount: 0 };
  }

  const enabledDateRules = await db
    .select({ id: workflowAutomations.id })
    .from(workflowAutomations)
    .where(
      and(
        inArray(workflowAutomations.triggerType, ['days_before_shoot', 'days_after_shoot']),
        eq(workflowAutomations.isEnabled, true),
      ),
    )
    .limit(1);

  if (enabledDateRules.length === 0) {
    return { shootCount: 0, scheduledCount: 0, skippedPastDueCount: 0, cancelledCount: 0 };
  }

  const lookbackCutoff = new Date(now.getTime() - 367 * 24 * 60 * 60 * 1000);
  const candidateShoots = await db
    .select({ id: shoots.id })
    .from(shoots)
    .innerJoin(projects, eq(shoots.projectId, projects.id))
    .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(and(ne(pipelineStages.category, 'archived'), gte(shoots.startsAt, lookbackCutoff)))
    .orderBy(asc(shoots.startsAt), asc(shoots.id));

  let shootCount = 0;
  let scheduledCount = 0;
  let skippedPastDueCount = 0;
  let cancelledCount = 0;

  for (const shoot of candidateShoots) {
    if (options.signal?.aborted) {
      break;
    }
    shootCount += 1;
    const res = await db.transaction((tx) => reconcileShootDateAutomations(tx, shoot.id, now));
    scheduledCount += res.scheduledCount;
    skippedPastDueCount += res.skippedPastDueCount;
    cancelledCount += res.cancelledCount;
  }

  return {
    shootCount,
    scheduledCount,
    skippedPastDueCount,
    cancelledCount,
  };
}

/**
 * Cancels all `'scheduled'` and `'held'` runs for a project (e.g. when archived or deleted).
 */
export async function cancelProjectScheduledRuns(
  tx: DbClient,
  projectId: string,
  now: Date = new Date(),
): Promise<{ cancelledCount: number }> {
  const cancelled = await tx
    .update(automationRuns)
    .set({ status: 'cancelled', updatedAt: now })
    .where(
      and(
        eq(automationRuns.projectId, projectId),
        inArray(automationRuns.status, ['scheduled', 'held']),
      ),
    )
    .returning({ id: automationRuns.id });

  return { cancelledCount: cancelled.length };
}

async function markRunSkipped(
  tx: DbClient,
  run: AutomationRun,
  skipReason: string,
  now: Date,
  actionsResult: AutomationActionResult[] = [],
): Promise<ExecuteAutomationRunResult> {
  await tx
    .update(automationRuns)
    .set({
      status: 'skipped',
      skipReason,
      actionsResult,
      executedAt: now,
      updatedAt: now,
    })
    .where(eq(automationRuns.id, run.id));

  await audit(
    {
      actorType: 'system',
      actorId: null,
      action: 'automation.skipped',
      targetType: 'automation_run',
      targetId: run.id,
      outcome: 'success',
      metadata: {
        automation_id: run.automationId,
        automation_run_id: run.id,
        project_id: run.projectId,
        client_id: run.clientId,
        trigger_type: run.triggerType,
        skip_reason: skipReason,
        chain_depth: Math.max(0, Math.min(run.chainDepth, 3)),
      },
    },
    tx,
  );

  logger.info(
    {
      automationId: run.automationId,
      runId: run.id,
      projectId: run.projectId,
      status: 'skipped',
      skipReason,
    },
    'Automation run skipped',
  );

  return {
    runId: run.id,
    status: 'skipped',
    skipReason,
    actionsResult,
  };
}

async function defaultMoveStageTransition(ctx: MoveStageHandlerContext): Promise<void> {
  const [project] = await ctx.tx
    .select({
      id: projects.id,
      clientId: projects.clientId,
      stageId: projects.stageId,
    })
    .from(projects)
    .where(eq(projects.id, ctx.projectId))
    .limit(1);

  if (!project || project.stageId === ctx.targetStageId) {
    return;
  }

  const [fromStage, toStage] = await Promise.all([
    getPipelineStageById(project.stageId, ctx.tx),
    getPipelineStageById(ctx.targetStageId, ctx.tx),
  ]);

  if (!toStage) {
    throw new AutomationReferenceNotFoundError(
      `Pipeline stage not found: ${ctx.targetStageId}`,
      'targetStageId',
    );
  }

  const now = new Date();
  await ctx.tx
    .update(projects)
    .set({
      stageId: toStage.id,
      lastActivityAt: now,
      updatedAt: now,
    })
    .where(eq(projects.id, project.id));

  await ctx.tx
    .update(clients)
    .set({ lastActivityAt: now, updatedAt: now })
    .where(eq(clients.id, project.clientId));

  await recordTimelineEvent(ctx.tx, {
    clientId: project.clientId,
    type: 'project.stage_changed',
    occurredAt: now,
    actorType: 'system',
    actorId: null,
    subjectType: 'project',
    subjectId: project.id,
    data: {
      project_id: project.id,
      from_stage: fromStage?.key ?? 'unknown',
      to_stage: toStage.key,
    },
  });

  await audit(
    {
      action: 'project.stage_changed',
      actorType: 'system',
      actorId: null,
      targetType: 'project',
      targetId: project.id,
      outcome: 'success',
      metadata: {
        project_id: project.id,
        from_stage_id: fromStage?.id ?? project.stageId,
        to_stage_id: toStage.id,
        from_stage: fromStage?.key ?? 'unknown',
        to_stage: toStage.key,
      },
    },
    ctx.tx,
  );

  await handleDomainTriggerEvent(ctx.tx, {
    type: 'stage_changed',
    projectId: project.id,
    fromStageId: project.stageId,
    toStageId: toStage.id,
    transitionId: generateUuidV7(),
    occurredAt: now,
    chainId: ctx.chainId,
    chainDepth: ctx.chainDepth,
    visitedAutomationIds: ctx.visitedAutomationIds,
  });
}

/**
 * Executes a claimed `automation_runs` row atomically:
 * 1. Enforces runtime loop guard (`chainDepth <= 3` and `!visitedAutomationIds.includes(automationId)`).
 * 2. Performs JIT checks (rule enabled, project not archived, shoot snapshot match).
 * 3. Runs `send_email`, `create_task`, and `move_stage` actions sequentially.
 */
export async function executeClaimedAutomationRun(
  db: DbClient,
  run: AutomationRun,
  deps: ExecuteAutomationRunDeps = {},
): Promise<ExecuteAutomationRunResult> {
  const now = deps.now ?? new Date();

  return db.transaction(async (tx) => {
    // 1. Runtime loop guard
    const loopGuard = evaluateRuntimeLoopGuard({
      automationId: run.automationId,
      chainDepth: run.chainDepth,
      visitedAutomationIds: run.visitedAutomationIds,
    });
    if (!loopGuard.allowed) {
      return markRunSkipped(tx, run, 'loop_guard', now);
    }

    // 2. JIT check: automation still exists & enabled
    const [automation] = await tx
      .select()
      .from(workflowAutomations)
      .where(eq(workflowAutomations.id, run.automationId))
      .limit(1);

    if (!automation?.isEnabled) {
      return markRunSkipped(tx, run, 'automation_paused', now);
    }

    // 3. JIT check: project exists & not archived
    const [projectRow] = await tx
      .select({
        id: projects.id,
        clientId: projects.clientId,
        primaryShootStartsAt: projects.primaryShootStartsAt,
        primaryShootTimezone: projects.primaryShootTimezone,
        stageCategory: pipelineStages.category,
        clientPreferredLocale: clients.preferredLocale,
      })
      .from(projects)
      .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
      .innerJoin(clients, eq(projects.clientId, clients.id))
      .where(eq(projects.id, run.projectId))
      .limit(1);

    if (!projectRow || projectRow.stageCategory === 'archived') {
      return markRunSkipped(tx, run, 'project_archived', now);
    }

    // 4. JIT check: date-based shoot snapshot still matches
    let activeShootStartsAt: Date | null = projectRow.primaryShootStartsAt;
    let activeShootTimezone: string = projectRow.primaryShootTimezone ?? 'Europe/Berlin';

    if (run.triggerType === 'days_before_shoot' || run.triggerType === 'days_after_shoot') {
      if (!run.shootId || !run.shootStartsAtSnapshot) {
        return markRunSkipped(tx, run, 'shoot_rescheduled', now);
      }
      const [shoot] = await tx
        .select({
          id: shoots.id,
          startsAt: shoots.startsAt,
          timezone: shoots.timezone,
        })
        .from(shoots)
        .where(eq(shoots.id, run.shootId))
        .limit(1);

      if (shoot?.startsAt.getTime() !== run.shootStartsAtSnapshot.getTime()) {
        return markRunSkipped(tx, run, 'shoot_rescheduled', now);
      }
      activeShootStartsAt = shoot.startsAt;
      activeShootTimezone = shoot.timezone;
    }

    const studio = await getStudioSettings(tx);
    const mergeDataCache = new Map<'en' | 'de', ContractMergeData>();
    const getMergeData = async (locale: 'en' | 'de'): Promise<ContractMergeData> => {
      const cached = mergeDataCache.get(locale);
      if (cached) return cached;
      const built = await buildProjectMergeData(tx, projectRow.id, locale, now, {
        shootId: run.shootId,
        triggerType: run.triggerType,
        triggerEntityId: run.triggerEntityId,
      });
      mergeDataCache.set(locale, built);
      return built;
    };

    const actionsResult: AutomationActionResult[] = [];
    let succeededCount = 0;
    let firstSkipReason: string | null = null;

    for (const [idx, action] of automation.actionsJson.entries()) {
      if (action.type === 'send_email') {
        const [template] = await tx
          .select()
          .from(emailTemplates)
          .where(eq(emailTemplates.id, action.templateId))
          .limit(1);

        if (!template?.isActive) {
          firstSkipReason ??= 'template_inactive';
          actionsResult.push({
            index: idx,
            type: 'send_email',
            status: 'skipped',
            reasonCode: 'template_inactive',
          });
          continue;
        }

        const recipients = await resolveRecipientsForProject(
          tx,
          projectRow.clientId,
          projectRow.clientPreferredLocale,
          action.recipientMode,
          studio.default_locale,
        );

        if (recipients.length === 0) {
          firstSkipReason ??= 'no_recipient_email';
          actionsResult.push({
            index: idx,
            type: 'send_email',
            status: 'skipped',
            reasonCode: 'no_recipient_email',
          });
          continue;
        }

        for (const recipient of recipients) {
          const mergeData = await getMergeData(recipient.locale);
          const subjectTemplate =
            recipient.locale === 'de' ? template.subjectDe : template.subjectEn;
          const subjectPreview =
            sanitizeEmailHeaderValue(
              renderEmailTextMerge(subjectTemplate, mergeData).renderedText,
              200,
            ) || null;

          if (isRedactedEmail(recipient.email)) {
            firstSkipReason ??= 'no_recipient_email';
            let emailMessageId: string | undefined;

            if (recipient.recipientRole !== 'owner' || recipient.contactId !== null) {
              const [msgRow] = await tx
                .insert(emailMessages)
                .values({
                  id: generateUuidV7(),
                  clientId: projectRow.clientId,
                  contactId: recipient.contactId,
                  projectId: projectRow.id,
                  emailTemplateId: template.id,
                  templateVersion: template.version,
                  automationRunId: run.id,
                  recipientRole: recipient.recipientRole,
                  category: template.category,
                  locale: recipient.locale,
                  subjectPreview,
                  status: 'suppressed',
                  suppressionReason: 'no_recipient_email',
                  createdAt: now,
                })
                .returning({ id: emailMessages.id });
              emailMessageId = msgRow?.id;
            }

            actionsResult.push({
              index: idx,
              type: 'send_email',
              status: 'skipped',
              reasonCode: 'no_recipient_email',
              ...(emailMessageId ? { emailMessageId } : {}),
            });
            continue;
          }

          if (template.category === 'marketing' && recipient.recipientRole !== 'owner') {
            const consentStatus = recipient.contactId
              ? await resolveLatestMarketingConsent(recipient.contactId, tx)
              : 'missing';

            if (consentStatus !== 'granted') {
              firstSkipReason ??= 'missing_marketing_consent';
              const [suppressedMsg] = await tx
                .insert(emailMessages)
                .values({
                  id: generateUuidV7(),
                  clientId: projectRow.clientId,
                  contactId: recipient.contactId,
                  projectId: projectRow.id,
                  emailTemplateId: template.id,
                  templateVersion: template.version,
                  automationRunId: run.id,
                  recipientRole: recipient.recipientRole,
                  category: template.category,
                  locale: recipient.locale,
                  subjectPreview,
                  status: 'suppressed',
                  suppressionReason: 'missing_marketing_consent',
                  createdAt: now,
                })
                .returning({ id: emailMessages.id });

              if (suppressedMsg) {
                await audit(
                  {
                    actorType: 'system',
                    actorId: null,
                    action: 'email.suppressed',
                    targetType: 'email_message',
                    targetId: suppressedMsg.id,
                    outcome: 'success',
                    metadata: {
                      email_message_id: suppressedMsg.id,
                      email_template_id: template.id,
                      automation_run_id: run.id,
                      project_id: projectRow.id,
                      client_id: projectRow.clientId,
                      recipient_role: recipient.recipientRole,
                      category: template.category,
                      suppression_reason: 'missing_marketing_consent',
                    },
                  },
                  tx,
                );
              }

              actionsResult.push({
                index: idx,
                type: 'send_email',
                status: 'skipped',
                reasonCode: 'missing_marketing_consent',
                ...(suppressedMsg ? { emailMessageId: suppressedMsg.id } : {}),
              });
              continue;
            }
          }

          const [queuedMsg] = await tx
            .insert(emailMessages)
            .values({
              id: generateUuidV7(),
              clientId: projectRow.clientId,
              contactId: recipient.contactId,
              projectId: projectRow.id,
              emailTemplateId: template.id,
              templateVersion: template.version,
              automationRunId: run.id,
              recipientRole: recipient.recipientRole,
              category: template.category,
              locale: recipient.locale,
              subjectPreview,
              status: 'queued',
              createdAt: now,
            })
            .returning({ id: emailMessages.id });

          if (!queuedMsg) {
            throw new Error('Failed to insert email_messages record');
          }

          const [outboxRow] = await tx
            .insert(emailOutbox)
            .values({
              id: generateUuidV7(),
              kind: 'automation_email',
              automationRunId: run.id,
              emailTemplateId: template.id,
              recipient: null,
              payload: {
                actionIndex: idx,
                recipientMode: action.recipientMode,
                contactId: recipient.contactId,
                emailMessageId: queuedMsg.id,
              },
              status: 'PENDING',
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: emailOutbox.id });

          if (!outboxRow) {
            throw new Error('Failed to insert email_outbox record');
          }

          succeededCount += 1;
          actionsResult.push({
            index: idx,
            type: 'send_email',
            status: 'succeeded',
            outboxId: outboxRow.id,
            emailMessageId: queuedMsg.id,
          });
        }
      } else if (action.type === 'create_task') {
        const existingTasks = await tx
          .select({ order: projectTasks.order })
          .from(projectTasks)
          .where(eq(projectTasks.projectId, projectRow.id))
          .orderBy(desc(projectTasks.order))
          .limit(1);

        const nextOrder = (existingTasks[0]?.order ?? 0) + 1;
        let dueDate: Date | null = null;
        if (action.dueOffsetDays !== null && action.dueOffsetDays !== undefined) {
          const baseDate = activeShootStartsAt ?? now;
          const tz = activeShootTimezone || studio.timezone || 'Europe/Berlin';
          const baseIso = formatShootDateInTimezone(baseDate, tz);
          const targetIso = addCalendarDaysToIsoDate(baseIso, action.dueOffsetDays);
          dueDate = resolveLocalDateTimeToUtc(targetIso, '12:00', tz);
        }

        const [task] = await tx
          .insert(projectTasks)
          .values({
            id: generateUuidV7(),
            projectId: projectRow.id,
            stageId: action.stageId ?? null,
            title: action.title,
            isCompleted: false,
            dueDate,
            order: nextOrder,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: projectTasks.id });

        if (!task) {
          throw new Error('Failed to create project task from automation');
        }

        succeededCount += 1;
        actionsResult.push({
          index: idx,
          type: 'create_task',
          status: 'succeeded',
          taskId: task.id,
        });
      } else {
        const moveCtx: MoveStageHandlerContext = {
          tx,
          projectId: projectRow.id,
          targetStageId: action.targetStageId,
          chainId: run.chainId,
          chainDepth: run.chainDepth + 1,
          visitedAutomationIds: [...run.visitedAutomationIds, run.automationId],
        };

        if (deps.onMoveStage) {
          await deps.onMoveStage(moveCtx);
        } else {
          await defaultMoveStageTransition(moveCtx);
        }

        succeededCount += 1;
        actionsResult.push({
          index: idx,
          type: 'move_stage',
          status: 'succeeded',
        });
      }
    }

    if (succeededCount === 0 && firstSkipReason !== null) {
      return markRunSkipped(tx, run, firstSkipReason, now, actionsResult);
    }

    await tx
      .update(automationRuns)
      .set({
        status: 'succeeded',
        skipReason: null,
        actionsResult,
        executedAt: now,
        updatedAt: now,
      })
      .where(eq(automationRuns.id, run.id));

    await recordTimelineEvent(tx, {
      clientId: run.clientId,
      type: 'automation.executed',
      occurredAt: now,
      actorType: 'system',
      actorId: null,
      subjectType: 'automation_run',
      subjectId: run.id,
      data: {
        automation_id: run.automationId,
        automation_run_id: run.id,
        trigger_type: run.triggerType,
      },
    });

    await audit(
      {
        actorType: 'system',
        actorId: null,
        action: 'automation.executed',
        targetType: 'automation_run',
        targetId: run.id,
        outcome: 'success',
        metadata: {
          automation_id: run.automationId,
          automation_run_id: run.id,
          project_id: run.projectId,
          client_id: run.clientId,
          trigger_type: run.triggerType,
          chain_depth: run.chainDepth,
          action_count: automation.actionsJson.length,
        },
      },
      tx,
    );

    logger.info(
      {
        automationId: run.automationId,
        runId: run.id,
        projectId: run.projectId,
        status: 'succeeded',
      },
      'Automation run executed',
    );

    return {
      runId: run.id,
      status: 'succeeded',
      skipReason: null,
      actionsResult,
    };
  });
}

const SYNTHETIC_CLIENT_NAME = 'Emma & Liam';
const SYNTHETIC_CONTACT_ID = '01920000-0000-7000-8000-000000000901';
const SYNTHETIC_SHOOT_DATE = new Date('2027-06-15T12:00:00.000Z');
const SYNTHETIC_SHOOT_TZ = 'Europe/Berlin';

function buildSyntheticMergeData(
  locale: 'en' | 'de',
  studioName: string,
  studioEmail: string | null,
): ContractMergeData {
  return {
    client: {
      name: SYNTHETIC_CLIENT_NAME,
      email: 'emma@example.com',
      phone: '+49 30 000000',
      address: 'Sample Street 12',
      city: 'Berlin',
      postal_code: '10115',
      country: 'DE',
    },
    project: {
      title: 'Summer Garden Wedding',
      type: 'wedding',
      stage: locale === 'de' ? 'Gebucht' : 'Booked',
      price: locale === 'de' ? '3.500,00 €' : '€3,500.00',
      currency: 'EUR',
    },
    shoot: {
      date: formatDate(SYNTHETIC_SHOOT_DATE, locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: SYNTHETIC_SHOOT_TZ,
      }),
      time: `14:00 (${SYNTHETIC_SHOOT_TZ})`,
      timezone: SYNTHETIC_SHOOT_TZ,
      location: 'Botanical Conservatory',
      address: 'Park Avenue 1, 10115 Berlin, DE',
    },
    package: {
      name: 'Full Day Wedding Coverage',
      total: locale === 'de' ? '3.500,00 €' : '€3,500.00',
    },
    studio: {
      name: studioName,
      email: studioEmail ?? 'studio@example.org',
    },
    contract: {
      number: 'CTR-2027-0001',
      issue_date: formatDate(new Date('2027-05-01T10:00:00.000Z'), locale),
      valid_until: formatDate(new Date('2027-05-15T10:00:00.000Z'), locale),
    },
    questionnaire: {
      title: locale === 'de' ? 'Tagesablauf Hochzeit' : 'Wedding Day Timeline',
      due_date: formatDate(new Date('2027-06-01T10:00:00.000Z'), locale),
    },
  };
}

/**
 * Strictly read-only dry-run simulator (`AC-4`):
 * Performs ZERO database writes across all tables and ZERO SMTP calls.
 * Evaluates cycle detection, runtime loop guard, shoot-timezone schedule calculation,
 * per-recipient marketing consent diagnostics, and EN/DE dual-mode email previews.
 */
export async function simulateAutomationRule(
  db: DbClient,
  rawInput: SimulateAutomationRuleInput,
): Promise<SimulateAutomationRuleResult> {
  const parsed = simulateAutomationRuleSchema.parse(rawInput);

  let automationId = parsed.automationId ?? generateUuidV7();
  let ruleName = parsed.name ?? 'Draft Automation';
  let isEnabled = parsed.isEnabled ?? true;
  let triggerType: AutomationTriggerType;
  let triggerConfig: AutomationTriggerConfig;
  let projectTypeFilter: string | null = parsed.projectTypeFilter ?? null;
  let actionsJson: AutomationActionConfig[];

  if (parsed.automationId) {
    const saved = await getAutomationById(parsed.automationId, db);
    automationId = saved.id;
    ruleName = parsed.name ?? saved.name;
    isEnabled = parsed.isEnabled ?? saved.isEnabled;
    triggerType = parsed.triggerType ?? saved.triggerType;
    triggerConfig =
      parsed.triggerConfig !== undefined
        ? parseTriggerConfigForType(triggerType, parsed.triggerConfig)
        : saved.triggerConfig;
    projectTypeFilter =
      parsed.projectTypeFilter !== undefined ? parsed.projectTypeFilter : saved.projectTypeFilter;
    actionsJson = parsed.actionsJson ?? saved.actionsJson;
  } else {
    if (!parsed.triggerType || !parsed.triggerConfig || !parsed.actionsJson) {
      throw new AutomationNotFoundError('Candidate rule fields are required');
    }
    triggerType = parsed.triggerType;
    triggerConfig = parseTriggerConfigForType(triggerType, parsed.triggerConfig);
    actionsJson = parsed.actionsJson;
  }

  const now = new Date();
  const skipReasons: string[] = [];

  // 1. Static cycle check & runtime loop guard
  const existingRules = await listAllAutomationsForCycleCheck(db);
  const cycleCheck = detectStageAutomationCycle(existingRules, {
    id: automationId,
    name: ruleName,
    isEnabled: true,
    triggerType,
    triggerConfig,
    actionsJson,
  });

  if (cycleCheck.hasCycle) {
    skipReasons.push('cycle_detected');
  }

  const loopGuard = evaluateRuntimeLoopGuard({
    automationId,
    chainDepth: parsed.chainDepth,
    visitedAutomationIds: parsed.visitedAutomationIds,
  });
  if (!loopGuard.allowed) {
    skipReasons.push('loop_guard');
  }

  // 2. Load real project context OR synthetic sample
  const studio = await getStudioSettings(db);
  const studioName = studio.studio_name || 'Photo Studio';
  let shootStartsAt: Date | null = null;
  let shootTimezone: string | null = null;
  let projectTypeKey = 'wedding';
  let clientPreferredLocale: 'en' | 'de' = 'en';
  let realProjectId: string | null = null;
  let realClientId: string | null = null;
  let realShootId: string | null = null;

  if (parsed.projectId) {
    const [projectRow] = await db
      .select({
        id: projects.id,
        clientId: projects.clientId,
        projectTypeKey: projects.projectTypeKey,
        stageCategory: pipelineStages.category,
        clientPreferredLocale: clients.preferredLocale,
      })
      .from(projects)
      .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
      .innerJoin(clients, eq(projects.clientId, clients.id))
      .where(eq(projects.id, parsed.projectId))
      .limit(1);

    if (!projectRow) {
      throw new AutomationReferenceNotFoundError(
        `Project not found: ${parsed.projectId}`,
        'projectId',
      );
    }

    realProjectId = projectRow.id;
    realClientId = projectRow.clientId;
    projectTypeKey = projectRow.projectTypeKey;
    clientPreferredLocale = projectRow.clientPreferredLocale === 'de' ? 'de' : 'en';

    if (projectRow.stageCategory === 'archived') {
      skipReasons.push('project_archived');
    }

    const [primaryShoot] = await db
      .select({
        id: shoots.id,
        startsAt: shoots.startsAt,
        timezone: shoots.timezone,
      })
      .from(shoots)
      .where(eq(shoots.projectId, projectRow.id))
      .orderBy(asc(shoots.startsAt), asc(shoots.id))
      .limit(1);

    if (primaryShoot) {
      realShootId = primaryShoot.id;
      shootStartsAt = primaryShoot.startsAt;
      shootTimezone = primaryShoot.timezone;
    }
  } else {
    shootStartsAt = SYNTHETIC_SHOOT_DATE;
    shootTimezone = SYNTHETIC_SHOOT_TZ;
  }

  if (projectTypeFilter && projectTypeFilter !== projectTypeKey) {
    skipReasons.push('project_type_mismatch');
  }

  if (!isEnabled) {
    skipReasons.push('automation_disabled');
  }

  // 3. Schedule calculation for date-based triggers
  let scheduledForUtc: string | null = null;
  let scheduledForLocal: string | null = null;

  if (triggerType === 'days_before_shoot' || triggerType === 'days_after_shoot') {
    if (!shootStartsAt || !shootTimezone) {
      skipReasons.push('no_shoot_scheduled');
    } else {
      const cfg = triggerConfig as { offsetDays: number; sendTimeLocal?: string };
      const signedOffset = triggerType === 'days_before_shoot' ? -cfg.offsetDays : cfg.offsetDays;
      const sendTimeLocal = cfg.sendTimeLocal ?? '09:00';
      const utcDate = computeShootOffsetSendTimeUtc(
        shootStartsAt,
        signedOffset,
        sendTimeLocal,
        shootTimezone,
      );
      scheduledForUtc = utcDate.toISOString();
      scheduledForLocal = formatUtcTimestampInTimezone(utcDate, shootTimezone);
    }
  }

  // 4. Build localized merge data (read-only)
  const enMergeData = realProjectId
    ? await buildProjectMergeData(db, realProjectId, 'en', now, { shootId: realShootId })
    : buildSyntheticMergeData('en', studioName, studio.studio_email);
  const deMergeData = realProjectId
    ? await buildProjectMergeData(db, realProjectId, 'de', now, { shootId: realShootId })
    : buildSyntheticMergeData('de', studioName, studio.studio_email);

  // 5. Evaluate actions preview
  const unmappedSet = new Set<string>();
  const actionsPreview: SimulationActionPreview[] = [];

  for (const [idx, action] of actionsJson.entries()) {
    if (action.type === 'send_email') {
      const [template] = await db
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.id, action.templateId))
        .limit(1);

      if (!template) {
        skipReasons.push('template_not_found');
        actionsPreview.push({
          index: idx,
          type: 'send_email',
          templateId: action.templateId,
          templateName: null,
          templateFound: false,
          templateActive: false,
          category: null,
          recipientMode: action.recipientMode,
          recipients: [],
          en: null,
          de: null,
        });
        continue;
      }

      if (!template.isActive) {
        skipReasons.push('template_inactive');
      }

      const recipientDiagnostics: SimulationRecipientDiagnostic[] = [];

      if (realClientId) {
        const recipients = await resolveRecipientsForProject(
          db,
          realClientId,
          clientPreferredLocale,
          action.recipientMode,
          studio.default_locale,
        );

        if (recipients.length === 0) {
          skipReasons.push('no_recipient_email');
        }

        for (const r of recipients) {
          const hasEmail = !isRedactedEmail(r.email);
          const consentRequired = template.category === 'marketing' && r.recipientRole !== 'owner';
          let consentStatus: SimulationRecipientDiagnostic['consentStatus'] = 'not_applicable';
          let suppressionReason: string | null = null;

          if (!hasEmail) {
            suppressionReason = 'no_recipient_email';
          } else if (consentRequired) {
            consentStatus = r.contactId
              ? await resolveLatestMarketingConsent(r.contactId, db)
              : 'missing';
            if (consentStatus !== 'granted') {
              suppressionReason = 'missing_marketing_consent';
            }
          }

          const wouldSend = hasEmail && (!consentRequired || consentStatus === 'granted');
          if (!wouldSend && suppressionReason && !skipReasons.includes(suppressionReason)) {
            skipReasons.push(suppressionReason);
          }

          recipientDiagnostics.push({
            contactId: r.contactId,
            recipientRole: r.recipientRole,
            hasEmail,
            locale: r.locale,
            consentRequired,
            consentStatus,
            wouldSend,
            suppressionReason,
          });
        }
      } else {
        const consentRequired =
          template.category === 'marketing' && action.recipientMode !== 'owner';
        recipientDiagnostics.push({
          contactId: action.recipientMode === 'owner' ? null : SYNTHETIC_CONTACT_ID,
          recipientRole: action.recipientMode === 'owner' ? 'owner' : 'primary_contact',
          hasEmail: true,
          locale: 'en',
          consentRequired,
          consentStatus: consentRequired ? 'granted' : 'not_applicable',
          wouldSend: true,
          suppressionReason: null,
        });
      }

      const enRendered = renderEmailTemplate({
        subjectTemplate: template.subjectEn,
        bodyTemplate: template.bodyEn,
        data: enMergeData,
        includeHtmlPart: template.includeHtmlPart,
        locale: 'en',
        studioName,
        footer: template.category === 'marketing' ? MARKETING_OPTOUT_FOOTER.en : undefined,
        keepUnmappedTokens: true,
      });

      const deRendered = renderEmailTemplate({
        subjectTemplate: template.subjectDe,
        bodyTemplate: template.bodyDe,
        data: deMergeData,
        includeHtmlPart: template.includeHtmlPart,
        locale: 'de',
        studioName,
        footer: template.category === 'marketing' ? MARKETING_OPTOUT_FOOTER.de : undefined,
        keepUnmappedTokens: true,
      });

      for (const token of enRendered.unmappedTokens) unmappedSet.add(token);
      for (const token of deRendered.unmappedTokens) unmappedSet.add(token);

      const enText =
        template.category === 'marketing'
          ? `${enRendered.text}\n\n---\n${MARKETING_OPTOUT_FOOTER.en}`
          : enRendered.text;
      const deText =
        template.category === 'marketing'
          ? `${deRendered.text}\n\n---\n${MARKETING_OPTOUT_FOOTER.de}`
          : deRendered.text;

      actionsPreview.push({
        index: idx,
        type: 'send_email',
        templateId: template.id,
        templateName: template.name,
        templateFound: true,
        templateActive: template.isActive,
        category: template.category,
        recipientMode: action.recipientMode,
        recipients: recipientDiagnostics,
        en: {
          subject: enRendered.subject,
          text: enText,
          ...(enRendered.html !== undefined ? { html: enRendered.html } : {}),
          unmappedTokens: enRendered.unmappedTokens,
        },
        de: {
          subject: deRendered.subject,
          text: deText,
          ...(deRendered.html !== undefined ? { html: deRendered.html } : {}),
          unmappedTokens: deRendered.unmappedTokens,
        },
      });
    } else if (action.type === 'create_task') {
      let computedDueDateUtc: string | null = null;
      if (action.dueOffsetDays !== null && action.dueOffsetDays !== undefined) {
        const baseDate = shootStartsAt ?? now;
        const tz = shootTimezone ?? studio.timezone;
        const baseIso = formatShootDateInTimezone(baseDate, tz);
        const targetIso = addCalendarDaysToIsoDate(baseIso, action.dueOffsetDays);
        computedDueDateUtc = resolveLocalDateTimeToUtc(targetIso, '12:00', tz).toISOString();
      }

      actionsPreview.push({
        index: idx,
        type: 'create_task',
        title: action.title,
        stageId: action.stageId ?? null,
        dueOffsetDays: action.dueOffsetDays ?? null,
        computedDueDateUtc,
      });
    } else {
      const targetStage = await getPipelineStageById(action.targetStageId, db);
      actionsPreview.push({
        index: idx,
        type: 'move_stage',
        targetStageId: action.targetStageId,
        targetStageKey: targetStage?.key ?? null,
        targetStageName: targetStage?.name ?? null,
      });
    }
  }

  return {
    wouldExecute: skipReasons.length === 0,
    skipReasons,
    cycleDetected: cycleCheck.hasCycle,
    cycleStagePath: cycleCheck.cycleStagePath,
    cycleAutomationIds: cycleCheck.cycleAutomationIds,
    loopGuardBlocked: !loopGuard.allowed,
    loopGuardReason: loopGuard.reason,
    scheduledForLocal,
    scheduledForUtc,
    shootTimezone,
    unmappedTokens: Array.from(unmappedSet),
    actionsPreview,
  };
}
