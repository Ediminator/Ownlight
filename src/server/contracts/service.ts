import 'server-only';
import { eq, desc, asc, and, isNotNull } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { contracts, type Contract } from '@/server/db/schema/contracts';
import { clients, clientContacts, clientAddresses } from '@/server/db/schema/clients';
import { projects, pipelineStages, shoots, shootLocations } from '@/server/db/schema/projects';
import { emailOutbox } from '@/server/db/schema/email-outbox';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import { recordTimelineEvent } from '@/server/timeline/service';
import { getStudioSettings } from '@/server/settings/repo';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';
import { formatCurrency, formatDate } from '@/lib/formatters';
import {
  resolveContractMergeFields,
  freezeContractSnapshot,
  type ContractMergeData,
} from './merge-engine';
import { anonymizeIpSubnet, truncateUserAgent } from './ses-engine';
import { generateSignedContractPdf, type ContractPricingSummaryInput } from './pdf-generator';
import { saveContractPdf, readContractPdf } from './storage';
import type { ContractServiceAuthInput } from './service-auth';
import { consumeContractRateLimit } from '@/server/auth/rate-limiter';
import {
  generateContractToken,
  hashContractToken,
  encryptContractOutboxToken,
  decryptContractOutboxToken,
} from './token';
import { enqueueContractEmail, enqueueContractSignedEmails } from './email-templates';
import { syncProjectOnContractSigned } from './project-sync';
import { handleDomainTriggerEvent } from '@/server/automations/engine';
import {
  getContractById,
  createContractDraft,
  updateContractDraft,
  voidContract,
  ContractNotFoundError,
  ContractForbiddenError,
  ContractImmutableError,
  ContractStateTransitionError,
} from './repo';
import {
  saveContractDraftSchema,
  sendContractSchema,
  sendContractReminderSchema,
  revokeContractTokenSchema,
  countersignContractSchema,
  voidContractActionSchema,
  signContractSchema,
  type SaveContractDraftInput,
  type SendContractInput,
  type SendContractReminderInput,
  type RevokeContractTokenInput,
  type CountersignContractInput,
  type VoidContractActionInput,
} from './schema';

export const CONTRACT_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_CONTRACT_VALIDITY_DAYS = 14;

export class ContractExpiredError extends Error {
  public readonly code = 'EXPIRED';
  public readonly statusCode = 400;

  constructor(message = 'Contract signing link has expired') {
    super(message);
    this.name = 'ContractExpiredError';
  }
}

export class ContractReminderRateLimitError extends Error {
  public readonly code = 'RATE_LIMITED';
  public readonly statusCode = 429;

  constructor(message = 'A reminder has already been sent within the last 24 hours') {
    super(message);
    this.name = 'ContractReminderRateLimitError';
  }
}

export interface ReminderRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Pure 24-hour rate-limit check for manual contract signing reminders (AC-5).
 */
export function checkContractReminderRateLimit(
  remindedAt: Date | null | undefined,
  now: Date = new Date(),
): ReminderRateLimitResult {
  if (!remindedAt) {
    return { allowed: true, retryAfterMs: 0 };
  }
  const elapsedMs = now.getTime() - remindedAt.getTime();
  if (elapsedMs >= CONTRACT_REMINDER_COOLDOWN_MS) {
    return { allowed: true, retryAfterMs: 0 };
  }
  return {
    allowed: false,
    retryAfterMs: CONTRACT_REMINDER_COOLDOWN_MS - elapsedMs,
  };
}

export interface SendContractResult {
  contractId: string;
  token: string;
  contractNumber: string;
}

export interface SendContractReminderResult {
  contractId: string;
  remindedAt: Date;
  reminderCount: number;
}

export interface RevokeContractTokenResult {
  contractId: string;
  newToken: string;
}

export interface CountersignContractResult {
  contractId: string;
  status: Contract['status'];
  pdfStorageKey: string;
  pdfSha256: string;
  projectStageAdvanced: boolean;
}

export interface SignContractResult {
  contractId: string;
  contractNumber: string;
  status: Contract['status'];
  clientSignedAt: string;
  studioSignedAt: string | null;
  pdfAvailable: boolean;
}

export type SignContractServiceOutcome =
  | { success: true; data: SignContractResult }
  | { success: false; code: string; error: string; fields?: string[] };

function mergeSnapshotRecords(
  base: ContractMergeData,
  stored?: Record<string, unknown> | null,
  explicit?: Record<string, unknown> | null,
): Record<string, unknown> {
  const map = new Map<string, unknown>(Object.entries(base));
  if (stored) {
    for (const [key, val] of Object.entries(stored)) {
      if (
        val !== undefined &&
        key !== '__proto__' &&
        key !== 'constructor' &&
        key !== 'prototype'
      ) {
        map.set(key, val);
      }
    }
  }
  if (explicit) {
    for (const [key, val] of Object.entries(explicit)) {
      if (
        val !== undefined &&
        key !== '__proto__' &&
        key !== 'constructor' &&
        key !== 'prototype'
      ) {
        map.set(key, val);
      }
    }
  }
  return Object.fromEntries(map);
}

async function buildContractMergeData(
  contract: Contract,
  tx: DbClient,
  now: Date,
  validUntil: Date,
): Promise<ContractMergeData> {
  const locale = contract.locale === 'de' ? 'de' : 'en';
  const intlLocale = locale === 'de' ? 'de-DE' : 'en-US';

  const [clientRow] = await tx
    .select()
    .from(clients)
    .where(eq(clients.id, contract.clientId))
    .limit(1);

  const [primaryContact] = await tx
    .select()
    .from(clientContacts)
    .where(eq(clientContacts.clientId, contract.clientId))
    .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
    .limit(1);

  const [primaryAddress] = await tx
    .select()
    .from(clientAddresses)
    .where(eq(clientAddresses.clientId, contract.clientId))
    .orderBy(asc(clientAddresses.createdAt))
    .limit(1);

  const [projectRow] = await tx
    .select({
      title: projects.title,
      projectTypeKey: projects.projectTypeKey,
      currency: projects.currency,
      priceMinor: projects.priceMinor,
      notes: projects.notes,
      stageName: pipelineStages.name,
    })
    .from(projects)
    .leftJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
    .where(eq(projects.id, contract.projectId))
    .limit(1);

  const [primaryShoot] = await tx
    .select()
    .from(shoots)
    .where(eq(shoots.projectId, contract.projectId))
    .orderBy(asc(shoots.startsAt))
    .limit(1);

  let shootLocationName: string | null = null;
  let shootLocationAddress: string | null = null;
  if (primaryShoot) {
    const [loc] = await tx
      .select()
      .from(shootLocations)
      .where(eq(shootLocations.shootId, primaryShoot.id))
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

  const acceptedProposal = await getAcceptedProposalForProject(contract.projectId, tx);
  const studio = await getStudioSettings(tx);
  const currency = acceptedProposal?.currency ?? projectRow?.currency ?? studio.currency;

  const studioAddress = [
    studio.studio_address_line1,
    studio.studio_address_line2,
    [studio.studio_postal_code, studio.studio_city].filter(Boolean).join(' '),
    studio.studio_country_code,
  ]
    .filter((p) => Boolean(p?.trim()))
    .join(', ');

  const formattedShootDate = primaryShoot
    ? formatDate(primaryShoot.startsAt, locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: primaryShoot.timezone,
      })
    : null;

  const formattedShootTime = primaryShoot
    ? `${new Intl.DateTimeFormat(intlLocale, {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: primaryShoot.timezone,
      }).format(primaryShoot.startsAt)} (${primaryShoot.timezone})`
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
      title: projectRow?.title ?? null,
      type: projectRow?.projectTypeKey ?? null,
      price:
        projectRow?.priceMinor !== null && projectRow?.priceMinor !== undefined
          ? formatCurrency(projectRow.priceMinor, currency, intlLocale)
          : null,
      currency,
      notes: projectRow?.notes ?? null,
    },
    shoot: {
      date: formattedShootDate,
      time: formattedShootTime,
      timezone: primaryShoot?.timezone ?? null,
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
    contract: {
      number: contract.contractNumber,
      issue_date: formatDate(now, locale),
      valid_until: formatDate(validUntil, locale),
    },
  };
}

async function resolveEncryptedOutboxTokenRecord(
  contractId: string,
  expectedTokenHash: string,
  tx: DbClient,
): Promise<{ encryptedToken: string; rawToken: string } | null> {
  const outboxRows = await tx
    .select({ payload: emailOutbox.payload })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.contractId, contractId), isNotNull(emailOutbox.payload)))
    .orderBy(desc(emailOutbox.createdAt))
    .limit(10);

  for (const row of outboxRows) {
    const payload = row.payload as { encryptedToken?: unknown } | null;
    if (typeof payload?.encryptedToken === 'string' && payload.encryptedToken.length > 0) {
      try {
        const plain = await decryptContractOutboxToken(payload.encryptedToken);
        if (hashContractToken(plain) === expectedTokenHash) {
          return { encryptedToken: payload.encryptedToken, rawToken: plain };
        }
      } catch {
        // Ignore stale or mismatched ciphertexts
      }
    }
  }

  return null;
}

async function resolveExistingEncryptedToken(
  contractId: string,
  expectedTokenHash: string,
  tx: DbClient,
): Promise<string | null> {
  const record = await resolveEncryptedOutboxTokenRecord(contractId, expectedTokenHash, tx);
  return record?.encryptedToken ?? null;
}

/**
 * Decrypts and verifies the active signing token from email_outbox against contract.tokenHash (TASK-0071 / AC-2).
 * Never reads or stores plaintext signing tokens on the contracts table.
 */
export async function resolveContractSigningToken(
  contractId: string,
  expectedTokenHash: string,
  tx: DbClient,
): Promise<string | null> {
  const record = await resolveEncryptedOutboxTokenRecord(contractId, expectedTokenHash, tx);
  return record?.rawToken ?? null;
}

/**
 * Creates a new draft contract or updates an existing draft contract without altering 'draft' status (AC-8).
 */
export async function saveContractDraft(
  rawInput: SaveContractDraftInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Contract> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = saveContractDraftSchema.parse(rawInput);

  const renderedBody = validated.renderedBody ?? validated.clauses;
  const mergeValuesSnapshot = validated.mergeValuesSnapshot ?? validated.mergeOverrides;

  if (!validated.id) {
    let clientId = validated.clientId;
    if (!clientId) {
      const [project] = await client
        .select({ clientId: projects.clientId })
        .from(projects)
        .where(eq(projects.id, validated.projectId))
        .limit(1);

      if (!project?.clientId) {
        throw new ContractForbiddenError('Project does not exist or access is forbidden');
      }
      clientId = project.clientId;
    }

    const created = await createContractDraft(
      {
        projectId: validated.projectId,
        clientId,
        templateId: validated.templateId,
        proposalId: validated.proposalId,
        title: validated.title,
        locale: validated.locale,
        renderedBody,
        mergeValuesSnapshot,
        validUntil: validated.validUntil,
        internalNotes: validated.internalNotes,
      },
      { auth, client },
      client,
    );

    return created;
  }

  const existing = await getContractById(validated.id, { auth, client }, client);
  if (existing.status !== 'draft') {
    throw new ContractImmutableError(
      `Contract cannot be modified: current status is '${existing.status}'`,
    );
  }

  const [project] = await client
    .select({ clientId: projects.clientId })
    .from(projects)
    .where(eq(projects.id, validated.projectId))
    .limit(1);

  if (!project) {
    throw new ContractForbiddenError('Project does not exist or access is forbidden');
  }

  const expectedClientId = validated.clientId ?? existing.clientId;
  if (project.clientId !== expectedClientId) {
    throw new ContractForbiddenError('FORBIDDEN: Project does not belong to the specified client');
  }

  return await updateContractDraft(
    existing.id,
    {
      title: validated.title,
      locale: validated.locale,
      templateId: validated.templateId,
      proposalId: validated.proposalId,
      renderedBody,
      mergeValuesSnapshot,
      validUntil: validated.validUntil,
      internalNotes: validated.internalNotes,
    },
    { auth, client },
    client,
  );
}

/**
 * Issues a contract to the client: freezes snapshot, generates 32-byte URL-safe base64 token,
 * stores SHA-256 hash, transitions status to 'sent', queues contract_sent outbox email,
 * and emits timeline + audit events (AC-1).
 */
export async function sendContract(
  rawInput: SendContractInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SendContractResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = sendContractSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(contracts)
      .where(eq(contracts.id, validated.contractId))
      .limit(1);

    if (!existing) {
      throw new ContractNotFoundError(`Contract not found: ${validated.contractId}`);
    }

    if (existing.status !== 'draft' && existing.status !== 'sent') {
      throw new ContractStateTransitionError(`Cannot send contract in '${existing.status}' status`);
    }

    const now = new Date();
    let validUntil: Date;
    if (validated.validUntil) {
      validUntil = validated.validUntil;
    } else if (validated.validityDays !== undefined) {
      validUntil = new Date(now.getTime() + validated.validityDays * 24 * 60 * 60 * 1000);
    } else if (existing.validUntil) {
      if (existing.validUntil.getTime() <= now.getTime()) {
        throw new ContractExpiredError('Contract expiration date must be in the future');
      }
      validUntil = existing.validUntil;
    } else {
      validUntil = new Date(now.getTime() + DEFAULT_CONTRACT_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
    }

    let renderedBody = existing.renderedBody;
    let mergeValuesSnapshot = existing.mergeValuesSnapshot;
    let canonicalBodySha256 = existing.canonicalBodySha256;

    if (existing.status === 'draft') {
      const dbMergeData = await buildContractMergeData(existing, tx, now, validUntil);
      const combinedMergeData = mergeSnapshotRecords(
        dbMergeData,
        existing.mergeValuesSnapshot,
        validated.mergeData,
      );
      const resolved = resolveContractMergeFields(existing.renderedBody, combinedMergeData);
      const snapshot = freezeContractSnapshot(resolved.renderedText, {
        ...combinedMergeData,
        ...resolved.evaluatedValues,
      });
      renderedBody = snapshot.renderedBody;
      mergeValuesSnapshot = snapshot.mergeValuesSnapshot;
      canonicalBodySha256 = snapshot.canonicalBodySha256;
    }

    const rawToken = generateContractToken();
    const tokenHash = hashContractToken(rawToken);
    const encryptedToken = await encryptContractOutboxToken(rawToken);

    const [updated] = await tx
      .update(contracts)
      .set({
        status: 'sent',
        renderedBody,
        mergeValuesSnapshot,
        canonicalBodySha256,
        tokenHash,
        tokenRevokedAt: null,
        sentAt: now,
        validUntil,
        updatedAt: now,
      })
      .where(eq(contracts.id, existing.id))
      .returning();

    if (!updated) {
      throw new ContractNotFoundError(`Contract not found: ${existing.id}`);
    }

    await enqueueContractEmail({
      contractId: updated.id,
      kind: 'contract_sent',
      payload: { encryptedToken },
      tx,
    });

    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'contract.sent',
      occurredAt: now,
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      subjectType: 'contract',
      subjectId: updated.id,
      data: {
        contract_id: updated.id,
        contract_number: updated.contractNumber,
      },
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'contract.sent',
        targetType: 'contract',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          contract_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          contract_number: updated.contractNumber,
          valid_until: updated.validUntil ? updated.validUntil.toISOString() : null,
        },
      },
      tx,
    );

    return {
      contractId: updated.id,
      token: rawToken,
      contractNumber: updated.contractNumber,
    };
  });
}

/**
 * Sends a polite reminder email for an active sent contract, enforcing a 24-hour cooldown (AC-2, AC-5).
 */
export async function sendContractReminder(
  rawInput: SendContractReminderInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SendContractReminderResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = sendContractReminderSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(contracts)
      .where(eq(contracts.id, validated.contractId))
      .limit(1);

    if (!existing) {
      throw new ContractNotFoundError(`Contract not found: ${validated.contractId}`);
    }

    if (existing.status !== 'sent') {
      throw new ContractStateTransitionError(
        `Reminders can only be sent for contracts in 'sent' status (current: '${existing.status}')`,
      );
    }

    if (existing.tokenRevokedAt !== null) {
      throw new ContractStateTransitionError('Contract signing token has been revoked');
    }

    const now = new Date();
    if (existing.validUntil && existing.validUntil.getTime() <= now.getTime()) {
      throw new ContractExpiredError('Contract signing link has expired');
    }

    const rateCheck = checkContractReminderRateLimit(existing.remindedAt, now);
    if (!rateCheck.allowed) {
      throw new ContractReminderRateLimitError();
    }

    let encryptedToken: string | null = null;
    if (validated.token) {
      if (hashContractToken(validated.token) !== existing.tokenHash) {
        throw new ContractStateTransitionError(
          'Provided token does not match the active contract signing token',
        );
      }
      encryptedToken = await encryptContractOutboxToken(validated.token);
    } else {
      encryptedToken = await resolveExistingEncryptedToken(existing.id, existing.tokenHash, tx);
    }

    const [updated] = await tx
      .update(contracts)
      .set({
        remindedAt: now,
        reminderCount: existing.reminderCount + 1,
        updatedAt: now,
      })
      .where(eq(contracts.id, existing.id))
      .returning();

    if (!updated) {
      throw new ContractNotFoundError(`Contract not found: ${existing.id}`);
    }

    await enqueueContractEmail({
      contractId: updated.id,
      kind: 'contract_reminder',
      payload: encryptedToken ? { encryptedToken } : null,
      tx,
    });

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'contract.reminded',
        targetType: 'contract',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          contract_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          contract_number: updated.contractNumber,
          reminder_count: updated.reminderCount,
        },
      },
      tx,
    );

    return {
      contractId: updated.id,
      remindedAt: now,
      reminderCount: updated.reminderCount,
    };
  });
}

/**
 * Revokes a contract's active signing token by setting token_revoked_at and rotating tokenHash (AC-3).
 */
export async function revokeContractToken(
  rawInput: RevokeContractTokenInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<RevokeContractTokenResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = revokeContractTokenSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(contracts)
      .where(eq(contracts.id, validated.contractId))
      .limit(1);

    if (!existing) {
      throw new ContractNotFoundError(`Contract not found: ${validated.contractId}`);
    }

    const now = new Date();
    const newToken = generateContractToken();
    const newTokenHash = hashContractToken(newToken);

    await tx
      .update(contracts)
      .set({
        tokenHash: newTokenHash,
        tokenRevokedAt: now,
        updatedAt: now,
      })
      .where(eq(contracts.id, existing.id));

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'contract.revoked',
        targetType: 'contract',
        targetId: existing.id,
        outcome: 'success',
        metadata: {
          contract_id: existing.id,
          project_id: existing.projectId,
          client_id: existing.clientId,
          contract_number: existing.contractNumber,
          reason: 'manual_revocation',
        },
      },
      tx,
    );

    return {
      contractId: existing.id,
      newToken,
    };
  });
}

async function buildPricingSummaryForProject(
  projectId: string,
  studio: { is_kleinunternehmer: boolean; kleinunternehmer_notice: string | null },
  tx: DbClient,
): Promise<ContractPricingSummaryInput | null> {
  const acceptedProposal = await getAcceptedProposalForProject(projectId, tx);
  if (!acceptedProposal) {
    return null;
  }
  return {
    packageName: acceptedProposal.packageName,
    deliverables: acceptedProposal.includedItems,
    lineItems: acceptedProposal.selectedAddons.map((a) => ({
      description: a.name,
      quantity: a.quantity,
      unitPriceMinor: a.unitPriceMinor,
      totalMinor: a.unitPriceMinor * a.quantity,
    })),
    subtotalMinor: acceptedProposal.subtotalMinor,
    taxMinor: acceptedProposal.taxMinor,
    totalMinor: acceptedProposal.totalMinor,
    currency: acceptedProposal.currency,
    isKleinunternehmer: studio.is_kleinunternehmer,
    kleinunternehmerNotice: studio.kleinunternehmer_notice,
  };
}

/**
 * Applies studio owner countersignature to a 'signed_by_client' contract, compiles and seals the PDF,
 * advances project stage from 'inquiry' to 'booked', records timeline + audit events,
 * and queues client + owner confirmation emails (AC-9).
 */
export async function countersignContract(
  rawInput: CountersignContractInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<CountersignContractResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = countersignContractSchema.parse(rawInput);

  return await client.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(contracts)
      .where(eq(contracts.id, validated.contractId))
      .limit(1);

    if (!existing) {
      throw new ContractNotFoundError(`Contract not found: ${validated.contractId}`);
    }

    if (existing.status !== 'signed_by_client') {
      throw new ContractStateTransitionError(
        `Contract can only be countersigned when status is 'signed_by_client' (current: '${existing.status}')`,
      );
    }

    const now = new Date();
    const studio = await getStudioSettings(tx);
    const studioSignerName =
      validated.studioSignerName ?? studio.contract_signatory_name?.trim() ?? auth.user.name;
    const studioSignerTitle =
      validated.studioSignerTitle ?? studio.contract_signatory_title ?? null;
    const studioSignatureData = validated.studioSignatureData ?? studioSignerName;

    const pricingSummary = await buildPricingSummaryForProject(existing.projectId, studio, tx);

    const pdfBuffer = await generateSignedContractPdf(
      {
        id: existing.id,
        contractNumber: existing.contractNumber,
        title: existing.title,
        locale: existing.locale,
        renderedBody: existing.renderedBody,
        canonicalBodySha256: existing.canonicalBodySha256,
        mergeValuesSnapshot: existing.mergeValuesSnapshot,
        pricingSummary,
        clientSignedAt: existing.clientSignedAt,
        clientSignerName: existing.clientSignerName,
        clientSignerEmail: existing.clientSignerEmail,
        clientSignatureType: existing.clientSignatureType,
        clientSignatureData: existing.clientSignatureData,
        clientIpAnonymized: existing.clientIpAnonymized,
        clientUserAgent: existing.clientUserAgent,
        studioSignedAt: now,
        studioSignerName,
        studioSignerTitle,
        studioSignatureData,
        createdAt: existing.createdAt,
      },
      {
        studio_name: studio.studio_name,
        contract_signatory_name: studioSignerName,
        contract_signatory_title: studioSignerTitle,
        studio_address_line1: studio.studio_address_line1,
        studio_address_line2: studio.studio_address_line2,
        studio_postal_code: studio.studio_postal_code,
        studio_city: studio.studio_city,
        studio_country_code: studio.studio_country_code,
        studio_phone: studio.studio_phone,
        studio_email: studio.studio_email,
        tax_number: studio.tax_number,
        vat_id: studio.vat_id,
        currency: studio.currency,
      },
      {
        auth,
        client: tx,
        generatedAt: now,
      },
    );

    const savedPdf = await saveContractPdf(existing.contractNumber, pdfBuffer, {
      auth,
      client: tx,
      now,
    });

    const [updated] = await tx
      .update(contracts)
      .set({
        status: 'signed',
        studioSignedAt: now,
        studioSignerName,
        studioSignerTitle,
        studioSignatureData,
        pdfStorageKey: savedPdf.storageKey,
        pdfSha256: savedPdf.sha256,
        pdfByteSize: savedPdf.byteSize,
        pdfGeneratedAt: now,
        updatedAt: now,
      })
      .where(eq(contracts.id, existing.id))
      .returning();

    if (!updated) {
      throw new ContractNotFoundError(`Contract not found: ${existing.id}`);
    }

    const actorType = auth.authType === 'apiKey' ? 'token' : 'owner';
    const syncResult = await syncProjectOnContractSigned(updated.projectId, tx, {
      actorType,
      actorId: auth.user.id,
    });

    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'contract.countersigned',
      occurredAt: now,
      actorType,
      actorId: auth.user.id,
      subjectType: 'contract',
      subjectId: updated.id,
      data: {
        contract_id: updated.id,
        contract_number: updated.contractNumber,
      },
    });

    await audit(
      {
        actorType,
        actorId: auth.user.id,
        action: 'contract.countersigned',
        targetType: 'contract',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          contract_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          contract_number: updated.contractNumber,
        },
      },
      tx,
    );

    const encryptedToken = await resolveExistingEncryptedToken(updated.id, updated.tokenHash, tx);
    await enqueueContractSignedEmails(updated.id, tx, { encryptedToken });

    await handleDomainTriggerEvent(tx, {
      type: 'document_signed',
      projectId: updated.projectId,
      contractId: updated.id,
      contractStatus: updated.status,
      contractTemplateId: updated.templateId,
      occurredAt: now,
    });

    return {
      contractId: updated.id,
      status: updated.status,
      pdfStorageKey: savedPdf.storageKey,
      pdfSha256: savedPdf.sha256,
      projectStageAdvanced: syncResult.advanced,
    };
  });
}

/**
 * Voids an unexecuted contract ('draft', 'sent', 'signed_by_client') and revokes its token (AC-8).
 */
export async function voidContractByAction(
  rawInput: VoidContractActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<Contract> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = voidContractActionSchema.parse(rawInput);

  const existing = await getContractById(validated.contractId, { auth, client }, client);
  if (
    existing.status !== 'draft' &&
    existing.status !== 'sent' &&
    existing.status !== 'signed_by_client'
  ) {
    throw new ContractStateTransitionError(`Cannot void contract in '${existing.status}' status`);
  }

  return await voidContract(existing.id, validated.reason, { auth, client }, client);
}

interface ExecuteContractSigningPayload {
  signerName: string;
  signerEmail: string;
  signatureType: Contract['clientSignatureType'] & string;
  signatureData: string;
}

type ContractSigningMode =
  | { kind: 'token'; rawToken: string; tokenHash: string }
  | { kind: 'portalSession'; projectId: string; clientId: string; contractId: string };

const CONTRACT_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function executeContractSigning(
  mode: ContractSigningMode,
  data: ExecuteContractSigningPayload,
  context: {
    clientIp: string;
    userAgent?: string | null;
  },
  explicitClient: DbClient,
): Promise<SignContractServiceOutcome> {
  // Fail-closed atomic rate limit (30 requests/min per IP subnet)
  try {
    const rateCheck = await consumeContractRateLimit(context.clientIp, explicitClient);
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too Many Requests',
      };
    }
  } catch (err) {
    logger.warn(
      {
        code: 'CONTRACT_RATE_LIMIT_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'unknown',
      },
      'Contract rate limit check failed; failing closed',
    );
    return {
      success: false,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Service temporarily unavailable',
    };
  }

  const now = new Date();
  const anonymizedIp = anonymizeIpSubnet(context.clientIp);
  const truncatedUa = truncateUserAgent(context.userAgent, 255);
  const normalizedSignatureData =
    data.signatureType === 'typed' ? data.signatureData.trim() : data.signatureData;

  return await explicitClient.transaction(
    async (tx) => {
      let existing: Contract | undefined;

      if (mode.kind === 'token') {
        const [row] = await tx
          .select()
          .from(contracts)
          .where(eq(contracts.tokenHash, mode.tokenHash))
          .limit(1);

        if (!row) {
          return {
            success: false,
            code: 'NOT_FOUND',
            error: 'Contract not found',
          };
        }

        if (row.tokenRevokedAt !== null) {
          return {
            success: false,
            code: 'REVOKED',
            error: 'Contract signing link has been revoked',
          };
        }

        existing = row;
      } else {
        const [row] = await tx
          .select()
          .from(contracts)
          .where(eq(contracts.id, mode.contractId))
          .limit(1);

        if (!row) {
          return {
            success: false,
            code: 'NOT_FOUND',
            error: 'Contract not found',
          };
        }

        if (row.projectId !== mode.projectId || row.clientId !== mode.clientId) {
          return {
            success: false,
            code: 'FORBIDDEN',
            error: 'FORBIDDEN',
          };
        }

        existing = row;
      }

      if (existing.status === 'signed' || existing.status === 'signed_by_client') {
        return {
          success: false,
          code: 'ALREADY_SIGNED',
          error: 'Contract has already been signed',
        };
      }

      if (existing.status !== 'sent') {
        return {
          success: false,
          code: 'INVALID_STATUS',
          error: `Contract cannot be signed in '${existing.status}' status`,
        };
      }

      if (existing.validUntil && existing.validUntil.getTime() <= now.getTime()) {
        return {
          success: false,
          code: 'EXPIRED',
          error: 'Contract signing link has expired',
        };
      }

      const studio = await getStudioSettings(tx);
      const isPreSigned = studio.contract_countersignature_mode === 'pre_signed';

      if (isPreSigned) {
        const trimmedSignatory = studio.contract_signatory_name?.trim();
        const studioSignerName =
          trimmedSignatory && trimmedSignatory.length > 0 ? trimmedSignatory : studio.studio_name;
        const studioSignerTitle = studio.contract_signatory_title ?? null;
        const studioSignatureData = studioSignerName;
        const pricingSummary = await buildPricingSummaryForProject(existing.projectId, studio, tx);

        const scopedAuth: ContractServiceAuthInput =
          mode.kind === 'token'
            ? {
                tokenSession: {
                  contractId: existing.id,
                  tokenHash: mode.tokenHash,
                  client: tx,
                },
              }
            : {
                portalSession: {
                  projectId: mode.projectId,
                  clientId: mode.clientId,
                  contractId: existing.id,
                  client: tx,
                },
              };

        const pdfBuffer = await generateSignedContractPdf(
          {
            id: existing.id,
            contractNumber: existing.contractNumber,
            title: existing.title,
            locale: existing.locale,
            renderedBody: existing.renderedBody,
            canonicalBodySha256: existing.canonicalBodySha256,
            mergeValuesSnapshot: existing.mergeValuesSnapshot,
            pricingSummary,
            clientSignedAt: now,
            clientSignerName: data.signerName,
            clientSignerEmail: data.signerEmail,
            clientSignatureType: data.signatureType,
            clientSignatureData: normalizedSignatureData,
            clientIpAnonymized: anonymizedIp,
            clientUserAgent: truncatedUa,
            studioSignedAt: now,
            studioSignerName,
            studioSignerTitle,
            studioSignatureData,
            createdAt: existing.createdAt,
          },
          {
            studio_name: studio.studio_name,
            contract_signatory_name: studioSignerName,
            contract_signatory_title: studioSignerTitle,
            studio_address_line1: studio.studio_address_line1,
            studio_address_line2: studio.studio_address_line2,
            studio_postal_code: studio.studio_postal_code,
            studio_city: studio.studio_city,
            studio_country_code: studio.studio_country_code,
            studio_phone: studio.studio_phone,
            studio_email: studio.studio_email,
            tax_number: studio.tax_number,
            vat_id: studio.vat_id,
            currency: studio.currency,
          },
          {
            auth: scopedAuth,
            client: tx,
            generatedAt: now,
          },
        );

        const savedPdf = await saveContractPdf(existing.contractNumber, pdfBuffer, {
          auth: scopedAuth,
          client: tx,
          now,
        });

        const [updated] = await tx
          .update(contracts)
          .set({
            status: 'signed',
            clientSignedAt: now,
            clientSignerName: data.signerName,
            clientSignerEmail: data.signerEmail,
            clientSignatureType: data.signatureType,
            clientSignatureData: normalizedSignatureData,
            clientIpAnonymized: anonymizedIp,
            clientUserAgent: truncatedUa,
            studioSignedAt: now,
            studioSignerName,
            studioSignerTitle,
            studioSignatureData,
            pdfStorageKey: savedPdf.storageKey,
            pdfSha256: savedPdf.sha256,
            pdfByteSize: savedPdf.byteSize,
            pdfGeneratedAt: now,
            updatedAt: now,
          })
          .where(eq(contracts.id, existing.id))
          .returning();

        if (!updated) {
          throw new ContractNotFoundError(`Contract not found: ${existing.id}`);
        }

        await syncProjectOnContractSigned(updated.projectId, tx, {
          actorType: 'client',
          actorId: null,
        });

        await recordTimelineEvent(tx, {
          clientId: updated.clientId,
          type: 'contract.signed_by_client',
          occurredAt: now,
          actorType: 'client',
          actorId: null,
          subjectType: 'contract',
          subjectId: updated.id,
          data: {
            contract_id: updated.id,
            contract_number: updated.contractNumber,
            signer_name: data.signerName,
          },
        });

        await recordTimelineEvent(tx, {
          clientId: updated.clientId,
          type: 'contract.countersigned',
          occurredAt: now,
          actorType: 'system',
          actorId: null,
          subjectType: 'contract',
          subjectId: updated.id,
          data: {
            contract_id: updated.id,
            contract_number: updated.contractNumber,
          },
        });

        await audit(
          {
            actorType: 'client',
            actorId: mode.kind === 'portalSession' ? 'portal_client' : 'anonymous_client',
            action: 'contract.signed_by_client',
            targetType: 'contract',
            targetId: updated.id,
            outcome: 'success',
            metadata: {
              contract_id: updated.id,
              project_id: updated.projectId,
              client_id: updated.clientId,
              contract_number: updated.contractNumber,
              signature_type: data.signatureType,
            },
          },
          tx,
        );

        await audit(
          {
            actorType: 'system',
            actorId: 'pre-signed-countersignature',
            action: 'contract.countersigned',
            targetType: 'contract',
            targetId: updated.id,
            outcome: 'success',
            metadata: {
              contract_id: updated.id,
              project_id: updated.projectId,
              client_id: updated.clientId,
              contract_number: updated.contractNumber,
            },
          },
          tx,
        );

        const encryptedToken =
          mode.kind === 'token' ? await encryptContractOutboxToken(mode.rawToken) : null;
        await enqueueContractSignedEmails(updated.id, tx, { encryptedToken });

        await handleDomainTriggerEvent(tx, {
          type: 'document_signed',
          projectId: updated.projectId,
          contractId: updated.id,
          contractStatus: updated.status,
          contractTemplateId: updated.templateId,
          occurredAt: now,
        });

        return {
          success: true,
          data: {
            contractId: updated.id,
            contractNumber: updated.contractNumber,
            status: updated.status,
            clientSignedAt: now.toISOString(),
            studioSignedAt: now.toISOString(),
            pdfAvailable: true,
          },
        };
      }

      // Explicit countersignature mode
      const [updated] = await tx
        .update(contracts)
        .set({
          status: 'signed_by_client',
          clientSignedAt: now,
          clientSignerName: data.signerName,
          clientSignerEmail: data.signerEmail,
          clientSignatureType: data.signatureType,
          clientSignatureData: normalizedSignatureData,
          clientIpAnonymized: anonymizedIp,
          clientUserAgent: truncatedUa,
          updatedAt: now,
        })
        .where(eq(contracts.id, existing.id))
        .returning();

      if (!updated) {
        throw new ContractNotFoundError(`Contract not found: ${existing.id}`);
      }

      await recordTimelineEvent(tx, {
        clientId: updated.clientId,
        type: 'contract.signed_by_client',
        occurredAt: now,
        actorType: 'client',
        actorId: null,
        subjectType: 'contract',
        subjectId: updated.id,
        data: {
          contract_id: updated.id,
          contract_number: updated.contractNumber,
          signer_name: data.signerName,
        },
      });

      await audit(
        {
          actorType: 'client',
          actorId: mode.kind === 'portalSession' ? 'portal_client' : 'anonymous_client',
          action: 'contract.signed_by_client',
          targetType: 'contract',
          targetId: updated.id,
          outcome: 'success',
          metadata: {
            contract_id: updated.id,
            project_id: updated.projectId,
            client_id: updated.clientId,
            contract_number: updated.contractNumber,
            signature_type: data.signatureType,
          },
        },
        tx,
      );

      await enqueueContractEmail({
        contractId: updated.id,
        kind: 'contract_signed_owner',
        payload: { countersignaturePending: true },
        tx,
      });

      return {
        success: true,
        data: {
          contractId: updated.id,
          contractNumber: updated.contractNumber,
          status: updated.status,
          clientSignedAt: now.toISOString(),
          studioSignedAt: null,
          pdfAvailable: false,
        },
      };
    },
    { isolationLevel: 'serializable' },
  );
}

/**
 * Executes a client Simple Electronic Signature (SES) ceremony via a public revocable token (TASK-0070 / AC-3, AC-4, AC-5, AC-6).
 * Enforces fail-closed IP rate limiting (30 req/min), token hash verification, status/expiration checks,
 * IP subnet anonymization (/24 or /48), and either immediate pre-signed PDF sealing or explicit countersignature queueing.
 */
export async function signContractByToken(
  rawInput: unknown,
  context: {
    clientIp: string;
    userAgent?: string | null;
  },
  explicitClient: DbClient,
): Promise<SignContractServiceOutcome> {
  const parsed = signContractSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }
  const data = parsed.data;
  const tokenHash = hashContractToken(data.token);

  return await executeContractSigning(
    { kind: 'token', rawToken: data.token, tokenHash },
    {
      signerName: data.signerName,
      signerEmail: data.signerEmail,
      signatureType: data.signatureType,
      signatureData: data.signatureData,
    },
    context,
    explicitClient,
  );
}

/**
 * Executes a client SES contract signing ceremony inside a verified project-scoped portal session
 * (TASK-0109 / ADR-0022 §3 / AC-4). Strictly enforces `contract.projectId === portalSession.projectId && contract.clientId === portalSession.clientId`.
 */
export async function signContractByPortalSession(
  portalSession: { projectId: string; clientId: string },
  input: {
    contractId: string;
    signerName: string;
    signerEmail: string;
    signatureType: Contract['clientSignatureType'] & string;
    signatureData: string;
  },
  context: {
    clientIp: string;
    userAgent?: string | null;
  },
  explicitClient: DbClient = defaultDb,
): Promise<SignContractServiceOutcome> {
  if (
    !CONTRACT_UUID_REGEX.test(portalSession.projectId) ||
    !CONTRACT_UUID_REGEX.test(portalSession.clientId)
  ) {
    return {
      success: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN',
    };
  }
  if (!CONTRACT_UUID_REGEX.test(input.contractId)) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'Contract ID must be a valid UUID',
      fields: ['contractId'],
    };
  }

  return await executeContractSigning(
    {
      kind: 'portalSession',
      projectId: portalSession.projectId,
      clientId: portalSession.clientId,
      contractId: input.contractId,
    },
    {
      signerName: input.signerName,
      signerEmail: input.signerEmail,
      signatureType: input.signatureType,
      signatureData: input.signatureData,
    },
    context,
    explicitClient,
  );
}

/**
 * Reads a sealed contract PDF strictly scoped to a verified portal session (ADR-0022 §3).
 */
export async function readContractPdfByPortalSession(
  portalSession: { projectId: string; clientId: string },
  contractId: string,
  explicitClient: DbClient = defaultDb,
): Promise<{ contractNumber: string; buffer: Buffer }> {
  if (
    !CONTRACT_UUID_REGEX.test(portalSession.projectId) ||
    !CONTRACT_UUID_REGEX.test(portalSession.clientId) ||
    !CONTRACT_UUID_REGEX.test(contractId)
  ) {
    throw new ContractForbiddenError('Invalid portal session or contract ID');
  }

  const [contract] = await explicitClient
    .select({
      id: contracts.id,
      projectId: contracts.projectId,
      clientId: contracts.clientId,
      contractNumber: contracts.contractNumber,
      status: contracts.status,
      pdfStorageKey: contracts.pdfStorageKey,
      pdfSha256: contracts.pdfSha256,
    })
    .from(contracts)
    .where(eq(contracts.id, contractId))
    .limit(1);

  if (!contract) {
    throw new ContractNotFoundError(`Contract not found: ${contractId}`);
  }

  if (
    contract.projectId !== portalSession.projectId ||
    contract.clientId !== portalSession.clientId
  ) {
    throw new ContractForbiddenError('Portal session does not own this contract');
  }

  if (contract.status !== 'signed' || !contract.pdfStorageKey || !contract.pdfSha256) {
    throw new ContractStateTransitionError('Signed contract PDF is not available');
  }

  const buffer = await readContractPdf(
    contract.pdfStorageKey,
    contract.pdfSha256,
    {
      auth: {
        portalSession: {
          projectId: portalSession.projectId,
          clientId: portalSession.clientId,
          contractId: contract.id,
          client: explicitClient,
        },
      },
      client: explicitClient,
    },
    explicitClient,
  );

  return {
    contractNumber: contract.contractNumber,
    buffer,
  };
}
