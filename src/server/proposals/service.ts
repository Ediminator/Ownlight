import 'server-only';
import { randomBytes, createHash } from 'node:crypto';
import { eq, desc, asc, and } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { generateUuidV7 } from '@/lib/id';
import {
  proposals,
  proposalLineItems,
  type Proposal,
  type ProposalLineItem,
} from '@/server/db/schema/proposals';
import { projects, pipelineStages } from '@/server/db/schema/projects';
import { clientContacts } from '@/server/db/schema/clients';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { requireOwnerSession } from '@/server/auth/guards';
import { consumeProposalRateLimit, anonymizeIp } from '@/server/auth/rate-limiter';
import { audit } from '@/server/audit';
import { recordTimelineEvent } from '@/server/timeline/service';
import { logger } from '@/server/log';
import { calculateProposalTotals } from './calculator';
import {
  enqueueProposalEmail,
  enqueueProposalAcceptedEmails,
} from '@/server/email/templates/proposal';
import {
  ProposalImmutableError,
  assertProposalEditable,
  createAcceptedOptionsSnapshot,
} from './snapshot';
import {
  saveDraftProposalSchema,
  sendProposalSchema,
  revokeProposalTokenSchema,
  acceptProposalSchema,
  type SaveDraftProposalInput,
  type SendProposalInput,
  type RevokeProposalTokenInput,
  type AcceptProposalInput,
} from './schema';
import {
  createProposal,
  getProposalById,
  ProposalNotFoundError,
  ProposalForbiddenError,
  type ProposalWithLineItems,
} from './repo';

export { getAcceptedProposalForProject, type AcceptedProposalSummary } from './accepted-summary';

export interface SendProposalResult {
  proposalId: string;
  rawToken: string;
  tokenUrl: string;
}

export interface RevokeProposalTokenActionResult {
  proposalId: string;
  revokedAt: Date;
}

/**
 * Creates a new draft proposal or updates an existing draft proposal and line items transactionally (TASK-0060 / AC-8).
 */
export async function saveDraftProposal(
  rawInput: SaveDraftProposalInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<ProposalWithLineItems> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = saveDraftProposalSchema.parse(rawInput);

  if (!validated.id) {
    // Creating a new proposal
    let clientId = validated.clientId;
    if (!clientId) {
      const [project] = await client
        .select({ clientId: projects.clientId })
        .from(projects)
        .where(eq(projects.id, validated.projectId))
        .limit(1);
      if (!project?.clientId) {
        throw new Error('Project not found or missing clientId');
      }
      clientId = project.clientId;
    }

    const result = await createProposal(
      {
        projectId: validated.projectId,
        clientId,
        title: validated.title,
        currency: validated.currency,
        pricesIncludeTax: validated.pricesIncludeTax,
        isKleinunternehmer: validated.isKleinunternehmer,
        taxNotice: validated.taxNotice,
        validUntil: validated.validUntil,
        internalNotes: validated.internalNotes,
        lineItems: validated.lineItems,
      },
      authOrOptions,
      client,
    );

    return {
      id: result.id,
      projectId: result.projectId,
      clientId: result.clientId,
      title: result.title,
      status: result.status,
      version: result.version,
      currency: result.currency,
      subtotalMinor: result.subtotalMinor,
      taxMinor: result.taxMinor,
      totalMinor: result.totalMinor,
      pricesIncludeTax: result.pricesIncludeTax,
      isKleinunternehmer: result.isKleinunternehmer,
      taxNotice: result.taxNotice,
      validUntil: result.validUntil,
      tokenHash: result.tokenHash,
      tokenRevokedAt: result.tokenRevokedAt,
      sentAt: result.sentAt,
      acceptedAt: result.acceptedAt,
      declinedAt: result.declinedAt,
      declineReason: result.declineReason,
      acceptedByName: result.acceptedByName,
      acceptedByEmail: result.acceptedByEmail,
      acceptanceIpAnonymized: result.acceptanceIpAnonymized,
      acceptanceUserAgent: result.acceptanceUserAgent,
      acceptedOptionsSnapshot: result.acceptedOptionsSnapshot,
      internalNotes: result.internalNotes,
      createdAt: result.createdAt,
      updatedAt: result.updatedAt,
      lineItems: result.lineItems,
    };
  }

  // Updating existing draft proposal
  const proposalId = validated.id;
  const existing = await getProposalById(proposalId, authOrOptions, client);
  if (!existing) {
    throw new ProposalNotFoundError();
  }

  assertProposalEditable(existing);

  // Validate project exists
  const [project] = await client
    .select()
    .from(projects)
    .where(eq(projects.id, validated.projectId))
    .limit(1);

  if (!project) {
    throw new ProposalForbiddenError('Project does not exist or access is forbidden');
  }

  const clientId = validated.clientId ?? existing.clientId;
  if (project.clientId !== clientId) {
    throw new ProposalForbiddenError('FORBIDDEN: Project does not belong to the specified client');
  }

  const now = new Date();
  const calcResult = calculateProposalTotals(
    validated.lineItems.map((item) => ({
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
      taxRateBasisPoints: item.taxRateBasisPoints,
      isSelected: item.isSelected,
    })),
    {
      pricesIncludeTax: validated.pricesIncludeTax,
      isKleinunternehmer: validated.isKleinunternehmer,
    },
  );

  return await client.transaction(async (tx) => {
    // 1. Delete existing line items
    await tx.delete(proposalLineItems).where(eq(proposalLineItems.proposalId, proposalId));

    // 2. Insert new line items
    let insertedItems: ProposalLineItem[] = [];
    if (validated.lineItems.length > 0) {
      insertedItems = await tx
        .insert(proposalLineItems)
        .values(
          validated.lineItems.map((item, index) => ({
            id: item.id ?? generateUuidV7(),
            proposalId,
            packageId: item.packageId ?? null,
            catalogueItemId: item.catalogueItemId ?? null,
            itemType: item.itemType,
            name: item.name,
            description: item.description ?? null,
            unitPriceMinor: item.unitPriceMinor,
            quantity: item.quantity,
            minQuantity: item.minQuantity,
            maxQuantity: item.maxQuantity,
            taxRateBasisPoints: item.taxRateBasisPoints,
            isOptional: item.isOptional,
            isSelected: item.isSelected,
            position: item.position ?? index,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .returning();
    }

    // 3. Update proposal row
    const [updated] = (await tx
      .update(proposals)
      .set({
        projectId: validated.projectId,
        clientId,
        title: validated.title,
        currency: validated.currency,
        pricesIncludeTax: validated.pricesIncludeTax,
        isKleinunternehmer: validated.isKleinunternehmer,
        taxNotice: validated.taxNotice ?? null,
        validUntil: validated.validUntil ?? null,
        internalNotes: validated.internalNotes ?? null,
        subtotalMinor: calcResult.subtotalMinor,
        taxMinor: calcResult.taxMinor,
        totalMinor: calcResult.totalMinor,
        updatedAt: now,
      })
      .where(eq(proposals.id, proposalId))
      .returning()) as [Proposal];

    // 4. Emit proposal.updated audit log
    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'proposal.updated',
        targetType: 'proposal',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          proposal_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          title: updated.title,
          total_minor: updated.totalMinor,
          currency: updated.currency,
          version: updated.version,
          status: updated.status,
          changed_fields: 'line_items,subtotal_minor,tax_minor,total_minor',
        },
      },
      tx,
    );

    return {
      ...updated,
      lineItems: insertedItems,
    };
  });
}

/**
 * Sends a proposal to the client: generates 32-byte secret token, updates status to 'sent',
 * queues 'proposal_sent' in email_outbox in the same transaction, and emits timeline and audit events (TASK-0060 / AC-1).
 */
export async function sendProposal(
  rawInput: SendProposalInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<SendProposalResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = sendProposalSchema.parse(rawInput);

  const existing = await getProposalById(validated.proposalId, authOrOptions, client);
  if (!existing) {
    throw new ProposalNotFoundError();
  }

  if (existing.status !== 'draft' && existing.status !== 'sent') {
    throw new ProposalImmutableError(
      `Cannot send proposal with status '${existing.status}'. Proposals can only be sent from 'draft' or 'sent' state.`,
    );
  }

  // Resolve recipient email: explicit parameter or client contact email
  let recipientEmail = validated.recipientEmail?.trim();
  if (!recipientEmail) {
    const [contactRow] = await client
      .select({ email: clientContacts.email })
      .from(clientContacts)
      .where(eq(clientContacts.clientId, existing.clientId))
      .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
      .limit(1);

    recipientEmail = contactRow?.email?.trim();
  }

  if (!recipientEmail) {
    throw new Error('Recipient email is required to send proposal');
  }

  // Generate 32-byte URL-safe base64 secret token
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const now = new Date();
  const validUntil = validated.validUntil ?? existing.validUntil;

  const result = await client.transaction(async (tx) => {
    // 1. Update proposal to 'sent'
    const [updated] = (await tx
      .update(proposals)
      .set({
        status: 'sent',
        tokenHash,
        tokenRevokedAt: null,
        sentAt: now,
        validUntil,
        updatedAt: now,
      })
      .where(eq(proposals.id, existing.id))
      .returning()) as [Proposal];

    // 2. Enqueue proposal_sent outbox row with token link in single transaction (AC-1)
    await enqueueProposalEmail({
      proposalId: updated.id,
      kind: 'proposal_sent',
      recipient: recipientEmail,
      payload: {
        token: rawToken,
        tokenUrl: `/p/${rawToken}`,
      },
      tx,
    });

    // 3. Emit client relationship timeline event (proposal.sent)
    await recordTimelineEvent(tx, {
      clientId: updated.clientId,
      type: 'proposal.sent',
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      subjectType: 'proposal',
      subjectId: updated.id,
      data: {
        proposal_id: updated.id,
        total_minor: updated.totalMinor,
        currency: updated.currency,
      },
    });

    // 4. Emit audit log event (proposal.sent)
    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'proposal.sent',
        targetType: 'proposal',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          proposal_id: updated.id,
          project_id: updated.projectId,
          client_id: updated.clientId,
          total_minor: updated.totalMinor,
          currency: updated.currency,
          valid_until: updated.validUntil ? updated.validUntil.toISOString() : null,
        },
      },
      tx,
    );

    return {
      proposalId: updated.id,
      rawToken,
      tokenUrl: `/p/${rawToken}`,
    };
  });

  return result;
}

/**
 * Revokes proposal secret token: sets token_revoked_at = now(), generates a fresh hash,
 * invalidating previous link and emitting proposal.revoked audit event (TASK-0060 / AC-3).
 */
export async function revokeProposalToken(
  rawInput: RevokeProposalTokenInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<RevokeProposalTokenActionResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const validated = revokeProposalTokenSchema.parse(rawInput);

  const existing = await getProposalById(validated.proposalId, authOrOptions, client);
  if (!existing) {
    throw new ProposalNotFoundError();
  }

  // Generate new secret token and hash
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const now = new Date();

  await client.transaction(async (tx) => {
    await tx
      .update(proposals)
      .set({
        tokenHash,
        tokenRevokedAt: now,
        updatedAt: now,
      })
      .where(eq(proposals.id, existing.id));

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'proposal.revoked',
        targetType: 'proposal',
        targetId: existing.id,
        outcome: 'success',
        metadata: {
          proposal_id: existing.id,
          project_id: existing.projectId,
          client_id: existing.clientId,
          reason: 'manual_revocation',
        },
      },
      tx,
    );
  });

  return {
    proposalId: existing.id,
    revokedAt: now,
  };
}

export interface ProposalPortalSessionScope {
  projectId: string;
  clientId: string;
  proposalId?: string;
}

export interface ProposalPortalSessionAuth {
  portalSession: ProposalPortalSessionScope & { client?: DbClient };
}

export type ProposalServiceAuthInput = RepoAuthInput | ProposalPortalSessionAuth;

export interface AcceptProposalResultData {
  proposalId: string;
  projectId: string;
  status: string;
  totalMinor: number;
  currency: string;
}

export type ProposalAcceptanceOutcome =
  | { success: true; data: AcceptProposalResultData }
  | { success: false; code: string; error: string; fields?: string[] };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verifies that a portalSession owns the requested project (and optional proposalId)
 * strictly scoped to `(projectId, clientId)` (ADR-0022 §3 / TASK-0109 AC-4).
 */
export async function resolveProposalPortalServiceAuth(
  portalSession: ProposalPortalSessionScope,
  explicitClient: DbClient = defaultDb,
): Promise<{ projectId: string; clientId: string; proposal?: Proposal }> {
  if (!UUID_REGEX.test(portalSession.projectId) || !UUID_REGEX.test(portalSession.clientId)) {
    throw new ProposalForbiddenError('Invalid project or client scope in portal session');
  }
  if (portalSession.proposalId !== undefined && !UUID_REGEX.test(portalSession.proposalId)) {
    throw new ProposalForbiddenError('Invalid proposal ID in portal session');
  }

  const [projectRow] = await explicitClient
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(eq(projects.id, portalSession.projectId), eq(projects.clientId, portalSession.clientId)),
    )
    .limit(1);

  if (!projectRow) {
    throw new ProposalForbiddenError('Portal session does not own the requested project');
  }

  if (portalSession.proposalId !== undefined) {
    const [proposalRow] = await explicitClient
      .select()
      .from(proposals)
      .where(
        and(
          eq(proposals.id, portalSession.proposalId),
          eq(proposals.projectId, portalSession.projectId),
          eq(proposals.clientId, portalSession.clientId),
        ),
      )
      .limit(1);

    if (!proposalRow || proposalRow.status === 'draft' || proposalRow.status === 'superseded') {
      throw new ProposalForbiddenError('Proposal is not accessible via portal session');
    }

    return {
      projectId: portalSession.projectId,
      clientId: portalSession.clientId,
      proposal: proposalRow,
    };
  }

  return {
    projectId: portalSession.projectId,
    clientId: portalSession.clientId,
  };
}

interface ProposalAcceptancePayload {
  acceptedByName: string;
  acceptedByEmail: string;
  selectedOptions?: { id: string; quantity?: number }[];
  selectedOptionIds?: string[] | { id: string; quantity?: number }[];
}

type ProposalAcceptanceMode =
  | { kind: 'token'; token: string }
  | { kind: 'portalSession'; projectId: string; clientId: string; proposalId: string };

async function executeProposalAcceptance(
  mode: ProposalAcceptanceMode,
  data: ProposalAcceptancePayload,
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient,
): Promise<ProposalAcceptanceOutcome> {
  try {
    const rateCheck = await consumeProposalRateLimit(context.clientIp, explicitClient);
    if (!rateCheck.allowed) {
      return {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too Many Requests',
      };
    }
  } catch (rateErr) {
    logger.warn({ error: String(rateErr) }, 'Proposal rate limit check failed; failing closed');
    return {
      success: false,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Service temporarily unavailable',
    };
  }

  const now = new Date();
  const truncatedUa = context.userAgent ? context.userAgent.slice(0, 255) : null;

  try {
    return await explicitClient.transaction(
      async (tx) => {
        let proposal: Proposal | undefined;

        if (mode.kind === 'token') {
          const tokenHash = createHash('sha256').update(mode.token).digest('hex');
          const [row] = await tx
            .select()
            .from(proposals)
            .where(eq(proposals.tokenHash, tokenHash))
            .limit(1);

          if (!row) {
            return {
              success: false,
              code: 'NOT_FOUND',
              error: 'Proposal not found',
            };
          }

          if (row.tokenRevokedAt !== null) {
            return {
              success: false,
              code: 'REVOKED',
              error: 'Proposal link has been revoked',
            };
          }

          if (row.status === 'accepted') {
            return {
              success: false,
              code: 'ALREADY_ACCEPTED',
              error: 'Proposal has already been accepted',
            };
          }

          if (row.validUntil && row.validUntil < now) {
            return {
              success: false,
              code: 'EXPIRED',
              error: 'Proposal has expired',
            };
          }

          if (row.status !== 'sent') {
            let isOwner = false;
            try {
              const ownerAuth = await requireOwnerSession({ client: tx });
              isOwner = ownerAuth.user.role === 'owner';
            } catch {
              isOwner = false;
            }

            if (row.status !== 'draft' || !isOwner) {
              return {
                success: false,
                code: 'INVALID_STATUS',
                error: `Proposal cannot be accepted in '${row.status}' status`,
              };
            }
          }

          proposal = row;
        } else {
          const [row] = await tx
            .select()
            .from(proposals)
            .where(eq(proposals.id, mode.proposalId))
            .limit(1);

          if (!row) {
            return {
              success: false,
              code: 'NOT_FOUND',
              error: 'Proposal not found',
            };
          }

          if (row.projectId !== mode.projectId || row.clientId !== mode.clientId) {
            return {
              success: false,
              code: 'FORBIDDEN',
              error: 'FORBIDDEN',
            };
          }

          if (row.status === 'accepted') {
            return {
              success: false,
              code: 'ALREADY_ACCEPTED',
              error: 'Proposal has already been accepted',
            };
          }

          if (row.validUntil && row.validUntil < now) {
            return {
              success: false,
              code: 'EXPIRED',
              error: 'Proposal has expired',
            };
          }

          if (row.status !== 'sent') {
            return {
              success: false,
              code: 'INVALID_STATUS',
              error: `Proposal cannot be accepted in '${row.status}' status`,
            };
          }

          proposal = row;
        }

        const lineItems = await tx
          .select()
          .from(proposalLineItems)
          .where(eq(proposalLineItems.proposalId, proposal.id))
          .orderBy(asc(proposalLineItems.position), asc(proposalLineItems.createdAt));

        const selectedQtyMap = new Map<string, number>();

        if (data.selectedOptions && data.selectedOptions.length > 0) {
          for (const opt of data.selectedOptions) {
            selectedQtyMap.set(opt.id, opt.quantity ?? 1);
          }
        }

        if (data.selectedOptionIds && data.selectedOptionIds.length > 0) {
          for (const opt of data.selectedOptionIds) {
            if (typeof opt === 'string') {
              if (!selectedQtyMap.has(opt)) {
                selectedQtyMap.set(opt, 1);
              }
            } else if (typeof opt === 'object' && 'id' in opt) {
              selectedQtyMap.set(opt.id, opt.quantity ?? 1);
            }
          }
        }

        const updatedItems: ProposalLineItem[] = [];
        for (const item of lineItems) {
          let isSelected = item.isSelected;
          let quantity = item.quantity;

          if (item.itemType === 'base_package') {
            isSelected = true;
            quantity = Math.max(1, item.quantity);
          } else if (item.isOptional) {
            if (selectedQtyMap.has(item.id)) {
              isSelected = true;
              const requestedQty = selectedQtyMap.get(item.id) ?? 1;
              quantity = Math.max(item.minQuantity, Math.min(item.maxQuantity, requestedQty));
            } else {
              isSelected = false;
            }
          } else {
            isSelected = true;
          }

          updatedItems.push({
            ...item,
            isSelected,
            quantity,
            updatedAt: now,
          });

          await tx
            .update(proposalLineItems)
            .set({
              isSelected,
              quantity,
              updatedAt: now,
            })
            .where(eq(proposalLineItems.id, item.id));
        }

        const calcResult = calculateProposalTotals(
          updatedItems.map((item) => ({
            unitPriceMinor: item.unitPriceMinor,
            quantity: item.quantity,
            taxRateBasisPoints: item.taxRateBasisPoints,
            isSelected: item.isSelected,
          })),
          {
            pricesIncludeTax: proposal.pricesIncludeTax,
            isKleinunternehmer: proposal.isKleinunternehmer,
          },
        );

        const snapshot = createAcceptedOptionsSnapshot(proposal, updatedItems, {
          acceptedByName: data.acceptedByName,
          acceptedByEmail: data.acceptedByEmail,
        });

        const anonymizedIp = anonymizeIp(context.clientIp);

        const [acceptedProposal] = (await tx
          .update(proposals)
          .set({
            status: 'accepted',
            acceptedAt: now,
            acceptedByName: data.acceptedByName,
            acceptedByEmail: data.acceptedByEmail,
            acceptanceIpAnonymized: anonymizedIp,
            acceptanceUserAgent: truncatedUa,
            acceptedOptionsSnapshot: snapshot,
            subtotalMinor: calcResult.subtotalMinor,
            taxMinor: calcResult.taxMinor,
            totalMinor: calcResult.totalMinor,
            updatedAt: now,
          })
          .where(eq(proposals.id, proposal.id))
          .returning()) as [Proposal];

        const [project] = await tx
          .select({
            id: projects.id,
            stageId: projects.stageId,
            stageCategory: pipelineStages.category,
          })
          .from(projects)
          .innerJoin(pipelineStages, eq(projects.stageId, pipelineStages.id))
          .where(eq(projects.id, proposal.projectId))
          .limit(1);

        let targetStageId = project?.stageId;
        if (project?.stageCategory === 'inquiry') {
          const [bookedStage] = await tx
            .select({ id: pipelineStages.id })
            .from(pipelineStages)
            .where(eq(pipelineStages.category, 'booked'))
            .orderBy(asc(pipelineStages.position))
            .limit(1);
          if (bookedStage) {
            targetStageId = bookedStage.id;
          }
        }

        await tx
          .update(projects)
          .set({
            priceMinor: acceptedProposal.totalMinor,
            currency: acceptedProposal.currency,
            stageId: targetStageId,
            updatedAt: now,
          })
          .where(eq(projects.id, proposal.projectId));

        await recordTimelineEvent(tx, {
          clientId: acceptedProposal.clientId,
          type: 'proposal.accepted',
          actorType: 'client',
          actorId: null,
          subjectType: 'proposal',
          subjectId: acceptedProposal.id,
          data: {
            proposal_id: acceptedProposal.id,
            total_minor: acceptedProposal.totalMinor,
            currency: acceptedProposal.currency,
          },
        });

        await audit(
          {
            actorType: 'client',
            actorId: mode.kind === 'portalSession' ? 'portal_client' : 'anonymous_client',
            action: 'proposal.accepted',
            targetType: 'proposal',
            targetId: acceptedProposal.id,
            outcome: 'success',
            metadata: {
              proposal_id: acceptedProposal.id,
              project_id: acceptedProposal.projectId,
              client_id: acceptedProposal.clientId,
              total_minor: acceptedProposal.totalMinor,
              currency: acceptedProposal.currency,
            },
          },
          tx,
        );

        await enqueueProposalAcceptedEmails(acceptedProposal.id, tx);

        return {
          success: true,
          data: {
            proposalId: acceptedProposal.id,
            projectId: acceptedProposal.projectId,
            status: acceptedProposal.status,
            totalMinor: acceptedProposal.totalMinor,
            currency: acceptedProposal.currency,
          },
        };
      },
      { isolationLevel: 'serializable' },
    );
  } catch (err) {
    logger.error(
      {
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      },
      'Unexpected error in executeProposalAcceptance',
    );
    return {
      success: false,
      code: 'INTERNAL_ERROR',
      error:
        mode.kind === 'token' && err instanceof Error
          ? err.message
          : 'Internal error processing acceptance',
    };
  }
}

/**
 * Accepts a proposal via raw public `/p/[token]` URL token (TASK-0062 / ADR-0018 §3.3).
 */
export async function acceptProposalByToken(
  rawInput: unknown,
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient = defaultDb,
): Promise<ProposalAcceptanceOutcome> {
  const parsed = acceptProposalSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: parsed.error.issues[0]?.message ?? 'Validation failed',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    };
  }

  const data: AcceptProposalInput = parsed.data;
  return await executeProposalAcceptance(
    { kind: 'token', token: data.token },
    {
      acceptedByName: data.acceptedByName,
      acceptedByEmail: data.acceptedByEmail,
      selectedOptions: data.selectedOptions,
      selectedOptionIds: data.selectedOptionIds,
    },
    context,
    explicitClient,
  );
}

/**
 * Accepts a proposal inside a verified project-scoped client portal session (TASK-0109 / ADR-0022 §3).
 * Strictly enforces `proposal.projectId === portalSession.projectId && proposal.clientId === portalSession.clientId`.
 */
export async function acceptProposalByPortalSession(
  portalSession: { projectId: string; clientId: string },
  input: {
    proposalId: string;
    acceptedByName: string;
    acceptedByEmail: string;
    selectedOptions?: { id: string; quantity?: number }[];
    selectedOptionIds?: string[] | { id: string; quantity?: number }[];
  },
  context: { clientIp: string; userAgent?: string | null },
  explicitClient: DbClient = defaultDb,
): Promise<ProposalAcceptanceOutcome> {
  if (!UUID_REGEX.test(portalSession.projectId) || !UUID_REGEX.test(portalSession.clientId)) {
    return {
      success: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN',
    };
  }
  if (!UUID_REGEX.test(input.proposalId)) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'Proposal ID must be a valid UUID',
      fields: ['proposalId'],
    };
  }

  return await executeProposalAcceptance(
    {
      kind: 'portalSession',
      projectId: portalSession.projectId,
      clientId: portalSession.clientId,
      proposalId: input.proposalId,
    },
    {
      acceptedByName: input.acceptedByName,
      acceptedByEmail: input.acceptedByEmail,
      selectedOptions: input.selectedOptions,
      selectedOptionIds: input.selectedOptionIds,
    },
    context,
    explicitClient,
  );
}
